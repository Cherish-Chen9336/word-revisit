import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { BASE_PATH } from './preview-address'

const expected = JSON.parse(readFileSync('tests/fixtures/expected.json', 'utf8')) as {
  decks: { name: string; directCards: number }[]
  noteTypes: { name: string }[]
}
// Decks with no cards are not listed.
const decks = expected.decks.filter((deck) => deck.directCards > 0)
const deckNames = decks.map((deck) => `${deck.name} (${deck.directCards} cards)`)
const noteTypeNames = expected.noteTypes.map((type) => type.name)

const list = (page: Page, title: string) => page.getByRole('region', { name: title }).getByRole('listitem')

async function chooseDeck(page: Page) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import deck' }).click()
  await (await chooser).setFiles('tests/fixtures/wr-modern.apkg')
}

test('a worker in the built app reads the names from a current Anki deck', { tag: '@published' }, async ({ page, context, baseURL }) => {
  const violations: string[] = []
  const requests: string[] = []
  const errors: string[] = []
  const workers: string[] = []
  const messages: unknown[] = []
  await page.exposeFunction('reportViolation', (text: string) => violations.push(text))
  await page.exposeFunction('reportMessage', (data: unknown) => messages.push(data))
  await page.addInitScript(() => {
    const report = window as unknown as {
      reportViolation: (text: string) => void
      reportMessage: (data: unknown) => void
    }
    document.addEventListener('securitypolicyviolation', (event) => {
      report.reportViolation(`${event.violatedDirective} ${event.blockedURI}`)
    })
    // Notes down what each worker sends to the page.
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        this.addEventListener('message', (event) => report.reportMessage(event.data))
      }
    }
  })
  // On the context, which also sees what a worker asks for.
  context.on('request', (request) => requests.push(request.url()))
  page.on('worker', (worker) => workers.push(new URL(worker.url()).pathname))
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' || /content.security.policy/i.test(message.text())) errors.push(message.text())
  })

  await page.goto('./')
  await chooseDeck(page)

  await expect(list(page, 'Decks')).toHaveText(deckNames)
  await page.getByRole('region', { name: 'Note types' }).locator('summary').click()
  await expect(list(page, 'Note types')).toHaveText(noteTypeNames)
  await page.waitForLoadState('networkidle')

  expect(workers).toHaveLength(1)
  expect(workers[0]).toMatch(new RegExp(`^${BASE_PATH}assets/deck\\.worker-.*\\.js$`))
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatchObject({
    ok: true,
    deck: { decks: decks.map((deck) => ({ name: deck.name, cards: deck.directCards })), noteTypes: noteTypeNames },
  })
  // What the preview shows; the names of the media, and none of their contents.
  const { deck } = messages[0] as { deck: { media: object[] } }
  expect(Object.keys(deck)).toEqual(['counts', 'decks', 'noteTypes', 'cardTypes', 'notes', 'media', 'report'])
  expect(deck.media.map((item) => Object.keys(item))).toEqual([['name', 'claimedBytes'], ['name', 'claimedBytes']])
  expect(requests.filter((url) => /\/assets\/sqlite3-[^/]*\.wasm$/.test(url))).toHaveLength(1)
  expect(errors).toEqual([])
  expect(violations).toEqual([])
  expect(requests.filter((url) => new URL(url).origin !== new URL(baseURL!).origin)).toEqual([])
  // WebKit lists the worker's reading of the chosen file as a request for a
  // "blob:" address: data already on the device, with no server or folder.
  const served = requests.filter((url) => !url.startsWith(`blob:${new URL(baseURL!).origin}/`))
  expect(served.filter((url) => !new URL(url).pathname.startsWith(BASE_PATH))).toEqual([])
})

// The policy written into the page does not reach a worker loaded from a file:
// a worker takes its policy from the headers its own script is served with.
// These two serve it with one, to show the engine runs under the app's policy
// there too, and (with the permission for WebAssembly removed) that it is the
// policy that stops it.

// Put in front of the worker's own code: sends the test a note of every
// violation and of every failure to compile WebAssembly.
const REPORT_FROM_WORKER = `
  const notes = new BroadcastChannel('wr-test')
  self.addEventListener('securitypolicyviolation', (event) => notes.postMessage('violation: ' + event.effectiveDirective))
  for (const name of ['compile', 'compileStreaming', 'instantiate', 'instantiateStreaming']) {
    const original = WebAssembly[name]
    WebAssembly[name] = (...args) =>
      original.apply(WebAssembly, args).catch((error) => {
        notes.postMessage(name + ': ' + error.name + ': ' + error.message)
        throw error
      })
  }
`

for (const allowsWebAssembly of [true, false]) {
  const name = allowsWebAssembly ? 'also reads it' : 'is stopped without permission for WebAssembly'
  test(`a worker held to the security policy ${name}`, async ({ page, context }) => {
    await page.goto('./')
    const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
    const header = allowsWebAssembly ? policy! : policy!.replace(" 'wasm-unsafe-eval'", '')
    await page.evaluate(() => {
      const notes: string[] = []
      const channel = new BroadcastChannel('wr-test')
      channel.onmessage = (event: MessageEvent<string>) => notes.push(event.data)
      Object.assign(window, { notes, channel })
    })
    const notes = () => page.evaluate(() => (window as unknown as { notes: string[] }).notes)
    let served = 0
    await context.route('**/assets/deck.worker-*.js', async (route) => {
      const response = await route.fetch()
      served++
      await route.fulfill({
        response,
        headers: { ...response.headers(), 'content-security-policy': header },
        body: REPORT_FROM_WORKER + (await response.text()),
      })
    })

    await chooseDeck(page)

    if (allowsWebAssembly) {
      await expect(list(page, 'Decks')).toHaveText(deckNames)
      expect(await notes()).toEqual([])
    } else {
      await expect(page.getByRole('alert')).toHaveText('The deck reader could not start.')
      // The engine's own words for refusing WebAssembly because of the policy.
      const refusal = /CompileError: .*(unsafe-eval|Content Security Policy)/i
      await expect.poll(async () => (await notes()).filter((note) => refusal.test(note))).not.toEqual([])
    }
    expect(served).toBe(1)
  })
}

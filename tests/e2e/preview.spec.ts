// The preview of a chosen deck: honest, plain text only, and nothing saved.
import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { zipSync } from 'fflate'
import { hugeListOfContents, twentyOneNotes } from '../helpers/make-deck'
import { back, choose as chooseFile, openNote, section, unfold } from './app'

// As the app's file chooser gets it: a path, or a made-up file.
const choose = (page: Page, file: string | { buffer: Buffer; name: string }) =>
  typeof file === 'string' ? chooseFile(page, file) : chooseFile(page, file.buffer, file.name)
const upload = (bytes: Uint8Array | string) => ({
  name: 'chosen.apkg',
  mimeType: 'application/octet-stream',
  buffer: Buffer.from(bytes),
})
const preview = (page: Page) => page.getByRole('region', { name: 'Preview' })
/** Everything the page could have kept on the device. */
const saved = (page: Page) =>
  page.evaluate(async () => ({
    databases: (await indexedDB.databases()).length,
    local: localStorage.length,
    session: sessionStorage.length,
    caches: (await caches.keys()).length,
  }))
const NOTHING = { databases: 0, local: 0, session: 0, caches: 0 }

test('the preview counts the deck and shows it as plain text', { tag: '@published' }, async ({ page }) => {
  await page.goto('./')
  await choose(page, 'tests/fixtures/wr-modern.apkg')

  const counts = preview(page).getByRole('list', { name: 'Counts' }).getByRole('listitem')
  await expect(counts).toHaveText(['9 notes', '13 cards', '2 media files'])
  await expect(section(page, 'Decks').getByRole('listitem')).toHaveText([
    'WR Test::English (6 cards)',
    'WR Test::日本語 (7 cards)',
  ])
  // Neither the chosen file nor a media file is named anywhere.
  await expect(section(page, 'Media')).toHaveCount(0)
  await expect(preview(page)).not.toContainText(/\.apkg|\.wav|\.png|\[sound:/)
  await unfold(page, 'Notes')
  // A row is the word alone: no markup, and no other field.
  await expect(section(page, 'Notes').getByRole('listitem').filter({ hasText: '食べる' })).toHaveText('食べる')
  await expect(preview(page)).not.toContainText('onerror')
  await expect(preview(page).locator('img, script')).toHaveCount(0)
  expect(await page.evaluate(() => '__wr_pwned' in window)).toBe(false)
  expect(await saved(page)).toEqual(NOTHING)
})

for (const name of ['wr-legacy.apkg', 'wr-old.apkg']) {
  test(`${name} is previewed, and its card has its picture and sound`, async ({ page }) => {
    await page.goto('./')
    await choose(page, `tests/fixtures/${name}`)
    await expect(preview(page).getByText('13 cards')).toBeVisible()
    await openNote(page, '食べる')
    await page.getByRole('button', { name: 'Show answer' }).click()
    const picture = page.getByTestId('card').locator('img')
    await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
    await expect(page.getByRole('button', { name: 'Play audio' })).toBeVisible()
  })
}

test('the preview shows 20 notes and reports on all of them', async ({ page, context }) => {
  const requests: string[] = []
  context.on('request', (request) => requests.push(request.url()))
  await page.goto('./')
  await choose(page, upload(await twentyOneNotes()))

  await expect(preview(page).getByText('21 notes', { exact: true })).toBeVisible()
  await unfold(page, 'Notes')
  await expect(section(page, 'Notes').getByRole('button')).toHaveCount(20)
  await expect(section(page, 'Notes').getByRole('button', { name: 'word 21' })).toHaveCount(0)
  await expect(section(page, 'Will not work').getByRole('listitem')).toHaveText([
    'Scripts (small programs inside cards) will not run.',
    'Not supported yet: the "type" filter.',
    'Pictures, styles and links from other websites will not load or open.',
  ])
  await expect(preview(page).locator('img, script')).toHaveCount(0)
  expect(await page.evaluate(() => '__wr_pwned' in window)).toBe(false)
  expect(requests.filter((url) => url.includes('example.invalid'))).toEqual([])
  expect(await saved(page)).toEqual(NOTHING)
})

test('each file that is not a deck gets its own message', { tag: '@published' }, async ({ page }) => {
  const emptyZip = zipSync({ 'readme.txt': new Uint8Array(1) })
  const cases = [
    [upload('just some text, renamed to .apkg'), 'This file is not an Anki deck (.apkg), or it was cut short.'],
    [upload(emptyZip), 'This zip file holds no Anki deck.'],
    [upload(''), 'This file is empty.'],
  ] as const
  await page.goto('./')
  for (const [file, message] of cases) {
    await choose(page, file)
    await expect(page.getByRole('alert')).toHaveText(message)
    await expect(preview(page)).toHaveCount(0)
  }
})

test('a small file that would fill memory is refused, and the next one works', async ({ page }) => {
  const hostile = upload(await hugeListOfContents())
  await page.goto('./')
  await choose(page, hostile)
  await expect(page.getByRole('alert')).toHaveText(
    'This deck is too large to read: its database needs more than 64 MB of working memory.',
    { timeout: 30_000 },
  )
  await choose(page, 'tests/fixtures/wr-modern.apkg')
  await expect(preview(page).getByText('9 notes', { exact: true })).toBeVisible()
})

// A checkpoint: the worker does its whole read, then holds its answer until the
// test lets it go. Put in front of the worker's own code. Only a file named
// "hold.apkg" is held: a browser may reuse the changed script for the next read.
const HOLD = `
  const gate = new BroadcastChannel('wr-hold')
  const send = self.postMessage.bind(self)
  let name
  self.addEventListener('message', (event) => { name = event.data.file.name })
  self.postMessage = (...args) => {
    if (name !== 'hold.apkg') return send(...args)
    gate.onmessage = () => { send(...args); gate.postMessage('sent') }
    gate.postMessage('held')
  }
`

for (const stop of ['Cancel', 'the time limit'] as const) {
  test(`a read stopped by ${stop} delivers nothing later, and the next one works`, async ({ page, context }) => {
    await page.clock.install()
    await page.goto('./')
    await page.evaluate(() => {
      const heard: string[] = []
      const gate = new BroadcastChannel('wr-hold')
      gate.onmessage = (event: MessageEvent<string>) => heard.push(event.data)
      Object.assign(window, { heard, gate })
    })
    const heard = () => page.evaluate(() => (window as unknown as { heard: string[] }).heard)
    const release = () => page.evaluate(() => (window as unknown as { gate: BroadcastChannel }).gate.postMessage('go'))
    const pattern = '**/assets/deck.worker-*.js'
    await context.route(pattern, async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, body: HOLD + (await response.text()) })
    })

    await choose(page, { ...upload(''), name: 'hold.apkg', buffer: readFileSync('tests/fixtures/wr-modern.apkg') })
    await expect.poll(heard).toEqual(['held'])
    if (stop === 'Cancel') {
      await page.getByRole('button', { name: 'Cancel' }).click()
    } else {
      await page.clock.fastForward(119_000)
      await expect(page.getByRole('status')).toBeVisible()
      await page.clock.fastForward(1_000)
      await expect(page.getByRole('alert')).toHaveText('Reading this file took too long and was stopped.')
    }
    await expect(page.getByRole('status')).toHaveCount(0)

    await release()
    // An ended worker hears nothing; a live one would have answered by now.
    await page.waitForTimeout(500)
    expect(await heard()).toEqual(['held'])
    await expect(preview(page)).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(stop === 'Cancel' ? 0 : 1)

    await context.unroute(pattern)
    await choose(page, 'tests/fixtures/wr-modern.apkg')
    await expect(preview(page).getByText('9 notes', { exact: true })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
}

test.describe('on a phone-size screen', () => {
  test.use({ viewport: { width: 390, height: 664 } })

  test('tapping a note low in the list brings its card on screen', { tag: '@published' }, async ({ page }) => {
    await page.goto('./')
    await choose(page, upload(await twentyOneNotes()))
    // Loading the preview leaves the page at the top, on the counts.
    await expect(preview(page).getByText('21 notes', { exact: true })).toBeInViewport()
    expect(await page.locator('.screen:not([hidden]) .body').evaluate((middle) => middle.scrollTop)).toBe(0)
    await unfold(page, 'Notes')
    const note = section(page, 'Notes').getByRole('button', { name: 'word 12', exact: true })
    const card = page.getByTestId('card')
    const showAnswer = page.getByRole('button', { name: 'Show answer' })
    const onScreen = async () => {
      await expect(card.locator('.card')).toContainText('word 12')
      await expect(card).toBeInViewport()
      // One CSS pixel of room: a scroll can stop on a fraction of a pixel.
      expect((await card.boundingBox())!.y).toBeGreaterThanOrEqual(-1)
      await expect(showAnswer).toBeInViewport({ ratio: 1 })
    }

    await note.click()
    await onScreen()
    // Back to the list where it was left, and the same note again.
    await back(page).click()
    await expect(note).toBeInViewport({ ratio: 1 })
    await expect(card).toHaveCount(0)
    await note.click()
    await onScreen()

    await expect(showAnswer).toBeEnabled()
    const before = await showAnswer.boundingBox()
    await showAnswer.click()
    await expect(showAnswer).toBeDisabled()
    expect(await showAnswer.boundingBox()).toEqual(before)
  })
})

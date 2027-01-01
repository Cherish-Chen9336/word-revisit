import { readFileSync } from 'node:fs'
import { type BrowserContext, expect, type Page, test } from '@playwright/test'
import { deckWithPicture, flatPng, hostileDeck } from './hostile-deck'

const expected = JSON.parse(readFileSync('tests/fixtures/expected.json', 'utf8')) as {
  media: { name: string; sha256: string }[]
}
const fingerprint = (name: string) => expected.media.find((item) => item.name === name)!.sha256

/** Records, from the first moment, everything that must not happen. */
async function watch(page: Page, context: BrowserContext) {
  const seen = { violations: [] as string[], requests: [] as string[], errors: [] as string[] }
  await page.exposeFunction('reportViolation', (text: string) => seen.violations.push(text))
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const report = (window as unknown as { reportViolation: (text: string) => void }).reportViolation
      report(`${event.violatedDirective} ${event.blockedURI}`)
    })
    // Keeps each file the app hands to a picture or a player, to fingerprint it.
    const blobs = new Map<string, Blob>()
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (object) => {
      const url = create(object)
      blobs.set(url, object as Blob)
      return url
    }
    Object.assign(window, { blobs })
  })
  context.on('request', (request) => seen.requests.push(request.url()))
  page.on('pageerror', (error) => seen.errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' || /content.security.policy/i.test(message.text())) seen.errors.push(message.text())
  })
  await page.goto('./')
  return seen
}

/** Addresses that leave the device: "blob:" is a file the app holds itself. */
const outside = (requests: string[], baseURL: string) =>
  requests.filter((url) => !url.startsWith('blob:') && new URL(url).origin !== new URL(baseURL).origin)

async function open(page: Page, note: string, file: string | Buffer = 'tests/fixtures/wr-modern.apkg') {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Choose a deck file' }).click()
  await (await chooser).setFiles(
    typeof file === 'string' ? file : { name: 'hostile.apkg', mimeType: 'application/octet-stream', buffer: file },
  )
  await page.getByRole('region', { name: 'Notes' }).getByRole('button', { name: note, exact: true }).click()
}

const card = (page: Page) => page.getByTestId('card').locator('.card')
const showAnswer = (page: Page) => page.getByRole('button', { name: 'Show answer' })

/** SHA-256 of the file behind a "blob:" address. */
const sha256 = (page: Page, url: string) =>
  page.evaluate(async (address) => {
    const blob = (window as unknown as { blobs: Map<string, Blob> }).blobs.get(address)!
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  }, url)

test('the reading is hidden on the question and shown on the answer', { tag: '@published' }, async ({ page, context, baseURL }) => {
  const seen = await watch(page, context)
  await open(page, '食べる')

  await expect(card(page)).toHaveText('食べる')
  await expect(card(page)).toHaveAttribute('lang', 'ja')
  await expect(card(page).locator('ruby, img')).toHaveCount(0)
  await expect(page.locator('audio')).toHaveCount(0)
  // Bring the button on screen first. A window can be too short to show it (it
  // depends on the fonts), and the tap would then scroll the page by itself. What
  // is compared is where it is on the screen just before the tap and after it.
  await showAnswer(page).scrollIntoViewIfNeeded()
  await expect(showAnswer(page)).toBeInViewport({ ratio: 1 })
  const before = await showAnswer(page).boundingBox()

  await showAnswer(page).click()

  await expect(card(page).locator('ruby')).toHaveCount(1)
  await expect(card(page).locator('ruby rb')).toHaveText('食')
  await expect(card(page).locator('ruby rt')).toHaveText('た')
  expect(await card(page).locator('.reading').innerHTML()).toBe('<ruby><rb>食</rb><rt>た</rt></ruby>べる')
  await expect(card(page).getByText('to eat')).toBeVisible()
  const picture = card(page).locator('img')
  await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  expect(await sha256(page, (await picture.getAttribute('src'))!)).toBe(fingerprint('wr-taberu.png'))
  expect(await showAnswer(page).boundingBox()).toEqual(before)

  expect(seen.errors).toEqual([])
  expect(seen.violations).toEqual([])
  expect(outside(seen.requests, baseURL!)).toEqual([])
})

test('the audio plays, and starts again from the beginning', { tag: '@published' }, async ({ page, context }) => {
  const seen = await watch(page, context)
  await open(page, '食べる')
  await showAnswer(page).click()
  const replay = page.getByRole('button', { name: 'Replay audio' })
  const player = page.locator('audio')
  const time = () => player.evaluate((audio: HTMLAudioElement) => audio.currentTime)
  await expect(replay).toBeVisible()
  expect(await sha256(page, (await player.getAttribute('src'))!)).toBe(fingerprint('wr-taberu.wav'))
  await page.waitForLoadState('networkidle')
  const requestsBefore = seen.requests.length

  expect(await time()).toBe(0)
  await replay.click()
  // Well into the one-second tone, and not at its end.
  await page.waitForFunction(() => document.querySelector('audio')!.currentTime > 0.4)
  expect(await time()).toBeLessThan(0.9)
  await replay.click()
  const again = await time()
  expect(again).toBeLessThan(0.35)
  await expect.poll(time, { intervals: [20] }).toBeGreaterThan(again)

  expect(seen.requests.slice(requestsBefore).filter((url) => !url.startsWith('blob:'))).toEqual([])
  expect(seen.errors).toEqual([])
  expect(seen.violations).toEqual([])
})

/** What is inside the sealed area: elements, attributes and the styling in use. */
const inside = (page: Page) =>
  page.getByTestId('card').evaluate((host) => {
    const root = host.shadowRoot!
    const elements = [...root.querySelectorAll('*')]
    const text = (rules: CSSRuleList) => Array.from(rules, (rule) => rule.cssText).join('\n')
    return {
      elements: [...new Set(elements.map((element) => element.localName))],
      attributes: [...new Set(elements.flatMap((element) => element.getAttributeNames()))],
      styleAttributes: elements.map((element) => element.getAttribute('style') ?? '').join(''),
      sheets: root.adoptedStyleSheets.map((sheet) => text(sheet.cssRules)).join('\n'),
      backgroundImage: getComputedStyle(root.querySelector('.card')!).backgroundImage,
    }
  })

const FORBIDDEN_CSS = /@import|example\.invalid|url\(|image-set|var\(|:host|(?<![-\w])position:|z-index|@font-face/i

/** Whether a tap in the middle of the element would reach it. */
const onTop = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((element) => {
    element.scrollIntoView({ block: 'center' })
    const box = element.getBoundingClientRect()
    return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === element
  })

test("the deck's hostile note does nothing", { tag: '@published' }, async ({ page, context, baseURL }) => {
  const seen = await watch(page, context)
  await open(page, 'hostile test card')
  await showAnswer(page).click()
  await expect(card(page).locator('img')).toHaveCount(1)
  await page.waitForLoadState('networkidle')

  expect(await page.evaluate(() => '__wr_pwned' in window)).toBe(false)
  const found = await inside(page)
  expect(found.elements).not.toContain('script')
  expect(found.attributes).not.toContain('onerror')
  expect(found.sheets).toContain('font-size: 24px')
  expect(found.sheets).not.toMatch(FORBIDDEN_CSS)
  expect(found.backgroundImage).toBe('none')
  expect(seen.requests.filter((url) => url.includes('example.invalid'))).toEqual([])
  expect(outside(seen.requests, baseURL!)).toEqual([])
  expect(seen.violations).toEqual([])
  expect(seen.errors).toEqual([])
})

test('a deck built to get out of the card stays inside it', async ({ page, context, baseURL }) => {
  const seen = await watch(page, context)
  await open(page, 'hostile test card', await hostileDeck())
  await showAnswer(page).click()
  await expect(card(page).getByText('over')).toHaveCount(1)
  await page.waitForLoadState('networkidle')

  expect(await page.evaluate(() => '__wr_pwned' in window)).toBe(false)
  const found = await inside(page)
  expect(found.elements.sort()).toEqual(['div', 'hr', 'img', 'table', 'tbody', 'td', 'tr'])
  expect(found.attributes.sort()).toEqual(['class', 'id', 'style'])
  expect(found.styleAttributes).toContain('color: rgb(9, 9, 9)')
  expect(found.styleAttributes).not.toMatch(FORBIDDEN_CSS)
  expect(found.sheets).not.toMatch(FORBIDDEN_CSS)
  expect(found.backgroundImage).toBe('none')
  // The app's own title and button are still the things a tap would reach.
  expect(await onTop(page, 'h1')).toBe(true)
  await expect(showAnswer(page)).toBeVisible()
  expect(await onTop(page, 'section[aria-label="Card"] > button')).toBe(true)
  expect(seen.requests.filter((url) => url.includes('example.invalid'))).toEqual([])
  expect(outside(seen.requests, baseURL!)).toEqual([])
  // One refusal is expected: Chromium applies the policy's "base-uri" rule to a
  // "<base>" tag while the cleaner is still reading the text, before removing it.
  expect(seen.violations.filter((text) => !text.startsWith('base-uri '))).toEqual([])
  expect(seen.errors.filter((text) => !/base URI|base-uri/.test(text))).toEqual([])
})

test('deck styling works inside the card and changes nothing outside it', { tag: '@published' }, async ({ page, context }) => {
  const seen = await watch(page, context)
  const look = () =>
    page.evaluate(() => {
      const style = (element: Element) => {
        const { backgroundColor, color, fontSize } = getComputedStyle(element)
        return { backgroundColor, color, fontSize }
      }
      return [style(document.documentElement), style(document.body), style(document.querySelector('h1')!)]
    })
  const before = await look()
  await open(page, '食べる')

  await expect(card(page)).toHaveCSS('background-color', 'rgb(1, 2, 3)')
  await expect(card(page)).toHaveCSS('font-size', '28px')
  await expect(showAnswer(page)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Choose a deck file' })).toBeVisible()
  expect(await look()).toEqual(before)
  expect(seen.violations).toEqual([])
})

test('a card whose media cannot be read says so and still shows its text', async ({ page }) => {
  await page.addInitScript(() => {
    const Real = window.Worker
    let made = 0
    // The first worker reads the deck; the second, asked for the media, breaks.
    window.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(made++ === 0 ? url : 'data:text/javascript,', options)
      }
    }
  })
  await page.goto('./')
  await open(page, '食べる')

  await expect(page.getByRole('alert')).toHaveText('The deck reader stopped unexpectedly.')
  await expect(card(page)).toHaveText('食べる')
  await showAnswer(page).click()
  await expect(card(page).getByText('to eat')).toBeVisible()
})

const UNSHOWN = [
  ['too large', flatPng(6000, 6000), 'Picture too large to show: wr-taberu.png'],
  ['of no known format', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'Picture format not recognised: wr-taberu.png'],
] as const

for (const [what, picture, note] of UNSHOWN) {
  test(`a picture that is ${what} is not handed to the browser, and the card says so`, async ({ page }) => {
    await page.goto('./')
    await open(page, '食べる', deckWithPicture(picture))
    await showAnswer(page).click()

    await expect(card(page).getByText('to eat')).toBeVisible()
    await expect(page.getByRole('list', { name: 'Card notes' })).toContainText(note)
    await expect(card(page).locator('img')).toHaveCount(1)
    await expect(card(page).locator('img[src]')).toHaveCount(0)
  })
}

const LEAVING = [
  ['another card', (page: Page) => page.getByRole('button', { name: '日本語', exact: true }).click()],
  ['another file', (page: Page) => open(page, '日本語')],
] as const

for (const [where, leave] of LEAVING) {
  test(`the player stops and lets go of its sound on going to ${where}`, async ({ page }) => {
    await page.goto('./')
    await open(page, '食べる')
    await showAnswer(page).click()
    await page.getByRole('button', { name: 'Replay audio' }).click()
    await page.waitForFunction(() => document.querySelector('audio')!.currentTime > 0.1)
    // Held on to, to look at after the page has taken it away.
    const player = await page.locator('audio').elementHandle()

    await leave(page)

    await expect(page.locator('audio')).toHaveCount(0)
    const state = await player!.evaluate((node) => {
      const audio = node as HTMLAudioElement
      return { paused: audio.paused, source: audio.getAttribute('src'), ready: audio.readyState }
    })
    expect(state).toEqual({ paused: true, source: null, ready: 0 })
  })
}

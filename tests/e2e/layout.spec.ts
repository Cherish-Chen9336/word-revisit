// The screens at the sizes they have to work at. Every test sets its own window
// size, and none depends on which fonts the computer has.
import { readdirSync, readFileSync } from 'node:fs'
import { expect, type Locator, type Page, test } from '@playwright/test'
import { cardDeck, twentyOneNotes } from '../helpers/make-deck'
import { back, card, choose, frame, openNote, section, showAnswer, unfold } from './app'
import { deckWithPicture, flatPng, hostileDeck } from './hostile-deck'
import { cardSounds, listen } from './sounds'

const SMALL = { width: 320, height: 568 }
const PHONE = { width: 390, height: 844 }
const SIDEWAYS = { width: 568, height: 320 }
const COMPUTER = { width: 1280, height: 800 }
const SIZES = [SMALL, PHONE, SIDEWAYS, COMPUTER]
const DECK = 'tests/fixtures/wr-modern.apkg'
test.use({ viewport: PHONE })

const starting = '.card { font-family: arial; font-size: 20px; text-align: center; color: black; background-color: white }'
const lines = Array.from({ length: 200 }, (_, index) => `line ${index + 1}`).join('<br>')

async function openTaberu(page: Page) {
  await page.goto('./')
  await choose(page, DECK)
  await openNote(page, '食べる')
  await expect(card(page)).toHaveText('食べる')
}

/** The page, and the part of it that scrolls, are no wider than the window. */
async function expectNoSidewaysScroll(page: Page) {
  const wider = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('.screen:not([hidden]) .body')]
      .map((element) => element.scrollWidth - element.clientWidth)
      .filter((extra) => extra > 0),
  )
  expect(wider).toEqual([])
}

async function expectInside(page: Page, locator: Locator) {
  const box = (await locator.boundingBox())!
  const window = page.viewportSize()!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(window.width)
}

test('long names do not widen the page or hide what is beside them', async ({ page }) => {
  const long = 'n'.repeat(80)
  await page.goto('./')
  await choose(page, await cardDeck({ deckName: long, front: long, back: long }), `${'f'.repeat(75)}.apkg`)
  await unfold(page, 'Notes')
  await unfold(page, 'Media')
  const row = section(page, 'Decks').getByRole('listitem').first()
  for (const size of SIZES) {
    await page.setViewportSize(size)
    await expectNoSidewaysScroll(page)
    await expectInside(page, row.getByText(long))
    await expectInside(page, row.getByText(/cards?\)/))
  }
  await openNote(page)
  for (const size of SIZES) {
    await page.setViewportSize(size)
    await expectNoSidewaysScroll(page)
    await expectInside(page, showAnswer(page))
  }
})

for (const size of SIZES) {
  test(`at ${size.width}x${size.height} each screen has its main button without scrolling`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.goto('./')
    const importDeck = page.getByRole('button', { name: 'Import deck' })
    await expect(importDeck).toBeInViewport({ ratio: 1 })
    await expectNoSidewaysScroll(page)
    await choose(page, DECK)
    await expect(section(page, 'Preview')).toBeVisible()
    await expect(back(page)).toBeInViewport({ ratio: 1 })
    await expectNoSidewaysScroll(page)

    await openNote(page, '食べる')
    await expect(showAnswer(page)).toBeEnabled()
    // Measured as the screen opens: nothing is scrolled or tapped first.
    await expect(showAnswer(page)).toBeInViewport({ ratio: 1 })
    await expect(back(page)).toBeInViewport({ ratio: 1 })
    await expectNoSidewaysScroll(page)
    const scroll = await page.evaluate(() => ({
      extra: document.documentElement.scrollHeight - window.innerHeight,
      at: window.scrollY,
    }))
    expect(scroll).toEqual({ extra: 0, at: 0 })
    const { y, height } = (await frame(page).boundingBox())!
    // The card ends above the buttons; it does not run underneath them.
    expect(y + height).toBeLessThanOrEqual((await page.locator('.actions').boundingBox())!.y)
    if (size === SMALL) expect(height).toBeGreaterThanOrEqual(size.height / 2)
    if (size === SIDEWAYS) expect(height).toBeGreaterThanOrEqual(100)
  })
}

const places = async (page: Page) => ({
  button: await showAnswer(page).boundingBox(),
  bar: await page.locator('.actions').boundingBox(),
  card: await frame(page).boundingBox(),
  scroll: await page.evaluate(() => window.scrollY),
})

async function expectNothingMoves(page: Page, change: () => Promise<void>) {
  await expect(showAnswer(page)).toBeInViewport({ ratio: 1 })
  const before = await places(page)
  expect(before.scroll).toBe(0)
  await change()
  expect(await places(page)).toEqual(before)
}

const reveal = (page: Page) => async () => {
  await showAnswer(page).click()
  await expect(showAnswer(page)).toBeDisabled()
}

for (const size of [SMALL, COMPUTER]) {
  test.describe(`at ${size.width}x${size.height}, nothing moves on reveal`, () => {
    test.use({ viewport: size })

    test('for an ordinary card', async ({ page }) => {
      await openTaberu(page)
      await expectNothingMoves(page, reveal(page))
    })

    test('for a card of 200 lines, which scrolls inside its frame', async ({ page }) => {
      await page.goto('./')
      await choose(page, await cardDeck({ front: lines }))
      await openNote(page)
      await expect(card(page)).toContainText('line 200')
      await expectNothingMoves(page, reveal(page))
      const inFrame = () =>
        card(page).evaluate((root) => {
          const clip = (root.getRootNode() as ShadowRoot).host.parentElement!.getBoundingClientRect()
          const texts = [...root.querySelector('[data-wr-part]')?.childNodes ?? root.childNodes]
          const wanted = (text: string) => {
            const range = document.createRange()
            range.selectNode(texts.find((node) => node.textContent === text)!)
            const box = range.getBoundingClientRect()
            return box.top >= clip.top && box.bottom <= clip.bottom
          }
          return { first: wanted('line 1'), last: wanted('line 200') }
        })
      await frame(page).evaluate((element) => element.scrollTo(0, 0))
      expect((await inFrame()).first).toBe(true)
      await frame(page).evaluate((element) => {
        const root = element.firstElementChild!.shadowRoot!
        // The line break before the last line.
        const last = [...root.querySelectorAll('br')].at(-1)!
        last.scrollIntoView({ block: 'center' })
      })
      expect((await inFrame()).last).toBe(true)
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
    })

    test('for a card with an issue', async ({ page }) => {
      await page.goto('./')
      await choose(page, deckWithPicture(flatPng(6000, 6000)))
      await openNote(page, '食べる')
      await expect(card(page)).toHaveText('食べる')
      await expectNothingMoves(page, async () => {
        await reveal(page)()
        await expect(page.getByText('1 issue')).toBeVisible()
      })
      await expectStill(page, async () => {
        await page.getByText('1 issue').click()
        await expect(page.getByRole('list', { name: 'Card notes' })).toBeVisible()
      })
    })

    test('when the media cannot be read after all', async ({ page }) => {
      await page.addInitScript(() => {
        const Real = window.Worker
        let made = 0
        // The second worker, asked for the media, hears nothing until it is broken.
        window.Worker = class extends Real {
          constructor(url: string | URL, options?: WorkerOptions) {
            super(url, options)
            if (made++ !== 1) return
            this.postMessage = () => {}
            Object.assign(window, { breakMedia: () => this.dispatchEvent(new Event('error')) })
          }
        }
      })
      await page.goto('./')
      await choose(page, DECK)
      await openNote(page, '食べる')
      await expect(page.getByRole('status')).toHaveText('Loading the card...')
      const before = await places(page)
      await page.evaluate(() => (window as unknown as { breakMedia: () => void }).breakMedia())
      await expect(page.getByRole('alert')).toHaveText('The deck reader stopped unexpectedly.')
      await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 })
      const { card: shorter, ...buttons } = await places(page)
      expect({ ...buttons, card: before.card }).toEqual(before)
      expect(shorter!.y + shorter!.height).toBe(before.card!.y + before.card!.height)
      await expectNothingMoves(page, reveal(page))
    })
  })
}

/** As above, once the answer is shown and the button is greyed out. */
async function expectStill(page: Page, change: () => Promise<void>) {
  const before = await places(page)
  await change()
  expect(await places(page)).toEqual(before)
}

test('six sounds share one row, and each can be reached', async ({ page }) => {
  await page.setViewportSize(SMALL)
  const sounds = [1, 2, 3, 4, 5, 6].map((number) => `tone-${number}.wav`)
  await listen(page)
  await page.goto('./')
  await choose(page, await cardDeck({ back: sounds.map((name) => `[sound:${name}]`).join(''), sounds }))
  await openNote(page)
  await expectNothingMoves(page, async () => {
    await reveal(page)()
    await expect(page.getByRole('button', { name: /^Replay audio/ })).toHaveCount(6)
  })
  for (let number = 1; number <= 6; number++) {
    const button = page.getByRole('button', { name: `Replay audio ${number}` })
    const before = (await cardSounds(page, 'playing')).length
    await button.click()
    // A hair under the whole: a sideways scroll can stop on a fraction of a pixel.
    await expect(button).toBeInViewport({ ratio: 0.99 })
    await expect.poll(async () => (await cardSounds(page, 'playing')).length).toBeGreaterThan(before)
  }
  await expectNoSidewaysScroll(page)
})

const DECK_INHERITS =
  '.card { background: transparent; color: inherit; font: inherit; letter-spacing: inherit; text-transform: inherit }'

for (const scheme of ['light', 'dark'] as const) {
  test(`in the ${scheme} look the app's text styling stays out of the card`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await page.goto('./')
    await choose(page, await cardDeck({ css: DECK_INHERITS }))
    await openNote(page)
    await expect(card(page)).toHaveText('word')
    await frame(page).evaluate((element: HTMLElement) => {
      element.style.letterSpacing = '5px'
      element.style.textTransform = 'uppercase'
      element.style.direction = 'rtl'
    })
    const found = await card(page).evaluate((element) => {
      const { color, letterSpacing, textTransform, direction } = getComputedStyle(element)
      const clip = (element.getRootNode() as ShadowRoot).host.parentElement!
      return {
        card: { color, letterSpacing, textTransform, direction },
        paper: getComputedStyle(clip).backgroundColor,
        app: getComputedStyle(document.body).backgroundColor,
      }
    })
    expect(found).toEqual({
      card: { color: 'rgb(20, 23, 31)', letterSpacing: 'normal', textTransform: 'none', direction: 'ltr' },
      paper: 'rgb(255, 255, 255)',
      app: scheme === 'dark' ? 'rgb(15, 17, 21)' : 'rgb(245, 246, 248)',
    })
  })
}

/** Every piece of visible text, in the card too, whose contrast with what is behind it is under 4.5 to 1. */
const faint = (page: Page) =>
  page.evaluate(() => {
    const rgba = (text: string) => {
      const numbers = text.match(/[\d.]+/g)!.map(Number)
      const scale = text.startsWith('color(') ? 255 : 1
      return [numbers[0] * scale, numbers[1] * scale, numbers[2] * scale, numbers[3] ?? 1]
    }
    const parent = (element: Element) => element.parentElement ?? (element.getRootNode() as ShadowRoot).host
    const behind = (element: Element | undefined): number[] => {
      if (!element) return [255, 255, 255]
      const [r, g, b, a] = rgba(getComputedStyle(element).backgroundColor)
      return a === 0 ? behind(parent(element)) : [r, g, b]
    }
    const light = (colour: number[]) => {
      const [r, g, b] = colour.map((part) => {
        const value = part / 255
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const roots: (Document | ShadowRoot)[] = [document]
    const found: string[] = []
    let measured = 0
    for (const root of roots) {
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) roots.push(element.shadowRoot)
        const own = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim())
        if (!own || element.closest('[disabled], head, script') || !element.checkVisibility()) continue
        const [one, two] = [light(rgba(getComputedStyle(element).color)), light(behind(element))].sort((a, b) => b - a)
        const ratio = (one + 0.05) / (two + 0.05)
        measured++
        if (ratio < 4.5) found.push(`${element.localName} "${element.textContent!.slice(0, 30)}": ${ratio.toFixed(2)}`)
      }
    }
    return measured ? found : ['nothing was measured']
  })

/** Every button, link and fold on screen that is smaller than 44 by 44. */
const small = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('button, a, summary')]
      .filter((element) => element.checkVisibility())
      .map((element) => ({ text: element.textContent!.trim(), box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width < 44 || box.height < 44)
      .map(({ text, box }) => `${text}: ${box.width}x${box.height}`),
  )

for (const scheme of ['light', 'dark'] as const) {
  test(`in the ${scheme} look every text is readable and every control big enough`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    const check = async () => {
      expect(await faint(page)).toEqual([])
      expect(await small(page)).toEqual([])
    }
    await page.goto('./')
    await check()
    await choose(page, new TextEncoder().encode('not a deck'))
    await expect(page.getByRole('alert')).toBeVisible()
    await check()
    // 21 notes with a "Will not work" panel, and every fold open.
    await choose(page, await twentyOneNotes())
    for (const fold of ['Notes', 'Note types']) await unfold(page, fold)
    await page.getByText('Learn more').click()
    await check()
    await back(page).click()

    // A plain card with grey readings, a sound and an issue.
    await choose(
      page,
      await cardDeck({
        css: starting,
        question: '{{furigana:Front}}{{type:Back}}',
        front: '食[た]べる[sound:one.wav]',
        sounds: ['one.wav'],
      }),
    )
    await openNote(page)
    await expect(card(page).locator('rt')).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Replay audio' })).toBeVisible()
    await page.getByText('1 issue').click()
    await check()
    await showAnswer(page).click()
    await check()
  })
}

test('the busy message has a button to stop, of full size', async ({ page }) => {
  await page.addInitScript(() => {
    window.Worker = class extends Worker {
      postMessage() {}
    }
  })
  await page.setViewportSize(SMALL)
  await page.goto('./')
  await choose(page, DECK)
  await expect(page.getByRole('status')).toHaveText('Reading the file...')
  await expect(page.getByRole('status')).toBeInViewport({ ratio: 1 })
  expect(await small(page)).toEqual([])
  expect(await faint(page)).toEqual([])
})

test('a problem message on a small phone is seen without scrolling', async ({ page }) => {
  await page.setViewportSize(SMALL)
  await page.goto('./')
  await choose(page, new TextEncoder().encode('not a deck'))
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 })
})

/** Presses Tab until every wanted control has had the focus, with a ring around it. */
async function tabTo(page: Page, ...wanted: Locator[]) {
  const reached = new Set<number>()
  for (let press = 0; press < 40 && reached.size < wanted.length; press++) {
    // Forwards, then back: a test browser has no address bar to come round by, and
    // after the last button has been used everything else lies behind it.
    await page.keyboard.press(press < 20 ? 'Tab' : 'Shift+Tab')
    for (const [index, control] of wanted.entries()) {
      const ring = await control.evaluate(
        (element) => element === document.activeElement && getComputedStyle(element).outlineStyle !== 'none',
      )
      if (ring) reached.add(index)
    }
  }
  expect([...reached].sort((a, b) => a - b)).toEqual(wanted.map((_, index) => index))
}

test('the keyboard reaches every control, and shows where it is', async ({ page }) => {
  await page.goto('./')
  await tabTo(page, page.getByRole('button', { name: 'Import deck' }), page.getByRole('link', { name: 'Download test deck' }))
  await choose(page, DECK)
  await unfold(page, 'Notes')
  await tabTo(
    page,
    back(page),
    section(page, 'Notes').locator('summary'),
    section(page, 'Notes').getByRole('button', { name: '食べる', exact: true }),
    section(page, 'Note types').locator('summary'),
    section(page, 'Media').locator('summary'),
  )
  await openNote(page, '食べる')
  await expect(showAnswer(page)).toBeEnabled()
  const cardText = page.getByRole('group', { name: 'Card text' })
  await tabTo(page, back(page), cardText, showAnswer(page))
  await showAnswer(page).focus()
  await page.keyboard.press('Enter')
  // Not lost with the button that is now greyed out.
  await expect(cardText).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Replay audio' })).toBeFocused()
  await tabTo(page, back(page), cardText, page.getByRole('button', { name: 'Replay audio' }))
})

/** The frame as the browser reports it. */
const frameLook = (page: Page) =>
  frame(page).evaluate((element) => {
    const look = getComputedStyle(element)
    return [look.borderRadius, look.border, look.boxShadow, look.contain, look.overflow]
  })

/** The colours of a screenshot of the frame's box, at the points asked for. */
async function pixels(page: Page, points: (width: number, height: number) => [number, number][]) {
  const box = (await frame(page).boundingBox())!
  const clip = { x: Math.round(box.x), y: Math.round(box.y), width: Math.floor(box.width), height: Math.floor(box.height) }
  const picture = (await page.screenshot({ clip, scale: 'css' })).toString('base64')
  return page.evaluate(
    async ({ data, at }) => {
      const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!
      context.drawImage(image, 0, 0)
      return at.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data.slice(0, 3)])
    },
    { data: picture, at: points(clip.width, clip.height) },
  )
}

test('no deck can change the frame', async ({ page }) => {
  const looks = []
  const decks = [
    await cardDeck({ css: '.card { border: 0; border-radius: 0; box-shadow: none; margin: 0; background: rgb(1, 2, 3) }' }),
    await cardDeck({ css: '' }),
    await hostileDeck(),
  ]
  for (const [index, deck] of decks.entries()) {
    await page.goto('./')
    await choose(page, deck)
    await openNote(page, index === 2 ? 'hostile test card' : undefined)
    await expect(card(page)).toBeVisible()
    looks.push(await frameLook(page))
    if (index > 0) continue
    const inside = await pixels(page, (width, height) => [
      [3, height >> 1],
      [width - 4, height >> 1],
      [width >> 1, 3],
      [width >> 1, height - 4],
    ])
    expect(inside).toEqual(Array(4).fill([1, 2, 3]))
    const corners = await pixels(page, (width, height) => [
      [0, 0],
      [width - 1, 0],
      [0, height - 1],
      [width - 1, height - 1],
    ])
    // The page's own background, darkened a little by the frame's shadow.
    for (const corner of corners) {
      for (const [part, background] of [245, 246, 248].entries()) {
        expect(Math.abs(corner[part] - background)).toBeLessThan(30)
      }
    }
  }
  expect(looks[1]).toEqual(looks[0])
  expect(looks[2]).toEqual(looks[0])
  const [radius, border, shadow, contain, overflow] = looks[0]
  expect(radius).toBe('16px')
  expect(border).toContain('1px solid')
  expect(shadow).not.toBe('none')
  expect(contain).toBe('strict')
  expect(overflow).toBe('auto')
})

const POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "connect-src 'self'",
  "img-src 'self' blob:",
  "media-src 'self' blob:",
  "font-src 'self' blob:",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const LOADS = /url\(|@import|@font-face/i

test('in light and dark nothing new is loaded and nothing is blocked', async ({ page, context, baseURL }) => {
  const problems: string[] = []
  const requests: string[] = []
  await page.exposeFunction('reportViolation', (text: string) => problems.push(text))
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      void (window as unknown as { reportViolation: (text: string) => void }).reportViolation(event.violatedDirective)
    })
  })
  context.on('request', (request) => requests.push(request.url()))
  page.on('pageerror', (error) => problems.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await openTaberu(page)
    await showAnswer(page).click()
    await expect(card(page).getByText('to eat')).toBeVisible()
    await page.waitForLoadState('networkidle')
  }
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content', POLICY)
  // The app's own sheet inside the card, and the page's style files.
  const appSheet = await page.getByTestId('card').evaluate((host) =>
    Array.from(host.shadowRoot!.adoptedStyleSheets[0].cssRules, (rule) => rule.cssText).join('\n'),
  )
  expect(appSheet).toContain(':where(.card)')
  expect(appSheet).not.toMatch(LOADS)
  const styles = await page.evaluate(() =>
    Array.from(document.styleSheets, (sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n')),
  )
  expect(styles.join('')).toContain('.card-clip')
  expect(styles.join('')).not.toMatch(LOADS)
  expect(problems).toEqual([])
  expect(requests.filter((url) => !url.startsWith('blob:') && new URL(url).origin !== new URL(baseURL!).origin)).toEqual([])
})

// Of the files as built; "playwright test" has built them before this runs.
test('the built app holds no font files, and its style files load nothing', () => {
  const files = readdirSync('dist', { recursive: true, encoding: 'utf8' })
  expect(files.filter((name) => /\.(woff2?|ttf|otf|eot)$/i.test(name))).toEqual([])
  const styles = files.filter((name) => name.endsWith('.css'))
  expect(styles.length).toBeGreaterThan(0)
  for (const name of styles) expect(readFileSync(`dist/${name}`, 'utf8')).not.toMatch(LOADS)
})

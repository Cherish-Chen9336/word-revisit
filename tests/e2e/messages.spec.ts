// Messages and focus: nothing said about a card may stay on top of its text, and
// the keyboard is never left nowhere.
import { expect, type Locator, type Page, test } from '@playwright/test'
import { cardDeck, mediaListOf, modernDeck, twentyOneNotes } from '../helpers/make-deck'
import { back, card, choose, frame, openNote, section, showAnswer, unfold } from './app'
import { cardSounds, listen } from './sounds'

const SIDEWAYS = { width: 568, height: 320 }
const DECK = 'tests/fixtures/wr-modern.apkg'
const starting = '.card { font-family: arial; font-size: 20px; text-align: center; color: black; background-color: white }'
// Twelve things the app cannot do, for a long list of issues.
const manyIssues = `{{Front}}${Array.from({ length: 12 }, (_, index) => `{{no${index}:Back}}`).join('')}`

const alert = (page: Page) => page.getByRole('alert')
const close = (page: Page) => page.getByRole('button', { name: 'Close' })
const speaker = (page: Page) => page.getByRole('button', { name: 'Play audio' })

/**
 * Whether the start of the card's text is all inside the frame, and each of its
 * lines is what a tap on it would reach. Line by line: where a text wraps depends
 * on the computer's fonts.
 */
const firstLineClear = (page: Page) =>
  card(page).evaluate((root) => {
    const host = (root.getRootNode() as ShadowRoot).host
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    range.selectNodeContents(walker.nextNode()!)
    const clip = host.parentElement!.getBoundingClientRect()
    const lines = [...range.getClientRects()]
    return (
      lines.length > 0 &&
      lines.every(
        (box) =>
          box.left >= clip.left &&
          box.right <= clip.right &&
          box.top >= clip.top &&
          box.bottom <= clip.bottom &&
          [box.top + 2, box.bottom - 2].every((y) => document.elementFromPoint(box.left + box.width / 2, y) === host),
      )
    )
  })

async function apart(one: Locator, two: Locator) {
  const [a, b] = [(await one.boundingBox())!, (await two.boundingBox())!]
  return a.y + a.height <= b.y || b.y + b.height <= a.y
}

/** The first tap on a speaker is refused, as a browser may do. */
const refuseSound = (page: Page) =>
  page.addInitScript(() => {
    const real = HTMLMediaElement.prototype.play
    let refused = false
    HTMLMediaElement.prototype.play = function () {
      // Not the card's own automatic play, nor the unlocking of the player.
      const tapped = (window.event?.target as Element | null | undefined)?.closest?.('.card-clip')
      if (refused || !tapped) return real.call(this)
      refused = true
      return Promise.reject(new DOMException('no', 'NotSupportedError'))
    }
  })

for (const [what, front] of [
  ['a word', 'word'],
  ['a long card', Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join('<br>')],
]) {
  test(`on a phone on its side, messages leave ${what} uncovered`, async ({ page }) => {
    await page.setViewportSize(SIDEWAYS)
    await refuseSound(page)
    await page.goto('./')
    // The second field is empty: an unsupported filter still shows its field's text.
    const made = { css: starting, question: manyIssues, front: `[sound:one.wav]${front}`, back: '', sounds: ['one.wav'] }
    await choose(page, await cardDeck(made))
    await openNote(page)
    if (what === 'a word') await expect(card(page)).toHaveText('word')
    else await expect(card(page)).toContainText('line 40')
    const issues = page.getByRole('button', { name: '12 issues' })
    expect(await apart(issues, frame(page))).toBe(true)
    expect(await firstLineClear(page)).toBe(true)

    await speaker(page).click()
    await expect(alert(page)).toHaveText('This sound could not be played.')
    expect(await apart(alert(page), frame(page))).toBe(true)
    expect(await firstLineClear(page)).toBe(true)
    await expect(showAnswer(page)).toBeInViewport({ ratio: 1 })

    // The long list is open only while asked for, and stays off the buttons.
    await issues.click()
    const panel = page.locator('.issues')
    for (const below of [page.locator('.tools'), page.locator('.actions')]) {
      expect(await apart(panel, below)).toBe(true)
    }
    await expect(close(page).last()).toBeFocused()
    await close(page).last().click()
    await expect(panel).toHaveCount(0)
    await expect(issues).toBeFocused()
    expect(await firstLineClear(page)).toBe(true)
  })
}

test('an error message can be closed, and goes on the next speaker tap', async ({ page }) => {
  await listen(page)
  await refuseSound(page)
  await page.goto('./')
  await choose(page, DECK)
  await openNote(page, '食べる')
  await showAnswer(page).click()
  const height = (await frame(page).boundingBox())!.height

  await speaker(page).click()
  await expect(alert(page)).toBeVisible()
  await close(page).click()
  await expect(alert(page)).toHaveCount(0)
  await expect(page.getByRole('group', { name: 'Card text' })).toBeFocused()
  expect((await frame(page).boundingBox())!.height).toBe(height)

  await page.reload()
  await choose(page, DECK)
  await openNote(page, '食べる')
  await showAnswer(page).click()
  await speaker(page).click()
  await expect(alert(page)).toBeVisible()
  const before = (await cardSounds(page, 'playing')).length
  await speaker(page).click()
  await expect(alert(page)).toHaveCount(0)
  await expect.poll(async () => (await cardSounds(page, 'playing')).length).toBeGreaterThan(before)
})

test('a long card can be scrolled with the keyboard', async ({ page }) => {
  await page.goto('./')
  await choose(page, await cardDeck({ front: Array.from({ length: 200 }, (_, index) => `line ${index + 1}`).join('<br>') }))
  await openNote(page)
  await expect(card(page)).toContainText('line 200')
  const area = page.getByRole('group', { name: 'Card text' })
  await page.keyboard.press('Tab')
  await expect(area).toBeFocused()
  await page.keyboard.press('PageDown')
  await expect.poll(() => area.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
})

test('a tap on "Show answer" draws no focus ring around the card', async ({ page }) => {
  await page.goto('./')
  await choose(page, DECK)
  await openNote(page, '食べる')
  await showAnswer(page).click()
  await expect(card(page)).toContainText('to eat')
  expect(await frame(page).evaluate((element) => getComputedStyle(element).outlineStyle)).toBe('none')
})

// Holds the first read's answer until the test lets it go.
const HOLD = `
  const gate = new BroadcastChannel('wr-hold')
  const send = self.postMessage.bind(self)
  let name
  self.addEventListener('message', (event) => { name = event.data.file.name })
  self.postMessage = (...args) => {
    if (name !== 'first.apkg') return send(...args)
    gate.onmessage = () => send(...args)
    gate.postMessage('held')
  }
`

test('a file chosen while another is still being read is not lost', async ({ page, context }) => {
  await context.route('**/assets/deck.worker-*.js', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, body: HOLD + (await response.text()) })
  })
  await page.goto('./')
  await page.evaluate(() => {
    const gate = new BroadcastChannel('wr-hold')
    gate.onmessage = () => Object.assign(window, { held: true })
    Object.assign(window, { gate })
  })
  await choose(page, await cardDeck({}), 'first.apkg')
  await page.waitForFunction(() => 'held' in window)
  // The chooser is open when the first deck arrives.
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import deck' }).click()
  const second = await chooser
  await page.evaluate(() => (window as unknown as { gate: BroadcastChannel }).gate.postMessage('go'))
  await expect(section(page, 'Preview')).toBeVisible()
  await second.setFiles({ name: 'second.apkg', mimeType: 'application/octet-stream', buffer: Buffer.from(await twentyOneNotes()) })
  await expect(section(page, 'Preview').getByText('21 notes', { exact: true })).toBeVisible()
})

test('after Cancel, and after Back from the preview, the focus is on "Import deck"', async ({ page }) => {
  await page.addInitScript(() => {
    const Real = window.Worker
    let made = 0
    // The first read never answers.
    window.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        if (made++ === 0) this.postMessage = () => {}
      }
    }
  })
  await page.goto('./')
  const importDeck = page.getByRole('button', { name: 'Import deck' })
  await choose(page, DECK)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(importDeck).toBeFocused()
  await choose(page, DECK)
  await back(page).click()
  await expect(importDeck).toBeFocused()
})

for (const [what, css] of [
  ['an embedded font too large to keep', `${starting} @font-face { font-family: wr; src: url(data:font/woff;base64,${'A'.repeat(120_000)}) }`],
  ['styling too large to show at all', `${starting} /* ${'a'.repeat(120_000)} */`],
]) {
  test(`a deck with ${what} is not taken for a plain one`, async ({ page }) => {
    await page.goto('./')
    await choose(page, await cardDeck({ css }))
    await openNote(page)
    await expect(card(page)).toHaveText('word')
    await expect(card(page).locator('[data-wr-part]')).toHaveCount(0)
  })
}

for (const [what, made, size] of [
  ['"ice<br>cream" is not "icecream"', { front: 'ice<br>cream', answer: 'icecream<hr id=answer>{{Back}}' }, '20px'],
  ['two lines are the same on both sides', { front: 'ice<br>cream' }, '34px'],
  ['hidden text does not count', { front: `word<span style="display: none">${'x'.repeat(50)}</span>` }, '34px'],
] as const) {
  test(`headline: ${what}`, async ({ page }) => {
    await page.goto('./')
    await choose(page, await cardDeck({ css: starting, ...made }))
    await openNote(page)
    await expect(card(page).locator('[data-wr-part="question"]')).toHaveCSS('font-size', size)
  })
}

test('a long first field shows on more than one line, and no more than three', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('./')
  await choose(page, await cardDeck({ front: 'A long sentence that is the first field of a note. '.repeat(6) }))
  await unfold(page, 'Notes')
  const text = section(page, 'Notes').getByRole('button').first().locator('span')
  const lines = await text.evaluate((element) => element.clientHeight / parseFloat(getComputedStyle(element).lineHeight))
  expect(Math.round(lines)).toBe(3)
})

test('what was left out is counted, not named', async ({ page }) => {
  const names = Array.from({ length: 130 }, (_, index) => `folder/${index}.png`)
  await page.goto('./')
  await choose(page, await modernDeck(() => {}, { media: mediaListOf(names) }))
  const leftOut = section(page, 'Left out')
  await unfold(page, 'Left out')
  await expect(leftOut.getByRole('listitem')).toHaveText(['130 media files left out: the name is a path, or empty.'])
})

test('the list of issues closes when the keyboard moves back to the card', async ({ page }) => {
  await page.goto('./')
  await choose(page, await cardDeck({ question: manyIssues }))
  await openNote(page)
  await page.getByRole('button', { name: '12 issues' }).click()
  await expect(close(page)).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByRole('group', { name: 'Card text' })).toBeFocused()
  await expect(page.locator('.issues')).toHaveCount(0)
})

test('why a card cannot be shown stays on screen', async ({ page }) => {
  const sounds = Array.from({ length: 11 }, (_, index) => `[sound:${index}.wav]`).join('')
  await page.goto('./')
  await choose(page, await cardDeck({ front: `word${sounds}` }))
  await openNote(page)
  await expect(alert(page)).toHaveText('This card has too many sounds to show.')
  await expect(close(page)).toHaveCount(0)
})

test('"Show answer" pressed with the keyboard leaves the card ready to scroll', async ({ page }) => {
  await page.goto('./')
  await choose(page, await cardDeck({ front: Array.from({ length: 200 }, (_, index) => `line ${index + 1}`).join('<br>') }))
  await openNote(page)
  await expect(card(page)).toContainText('line 200')
  await showAnswer(page).focus()
  await page.keyboard.press('Enter')
  await expect(card(page)).toContainText('meaning')
  const area = page.getByRole('group', { name: 'Card text' })
  await expect(area).toBeFocused()
  await page.keyboard.press('PageDown')
  await expect.poll(() => area.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
})

const pre = (text: string, how = 'pre') => `<span style="white-space: ${how}">${text}</span>`
for (const [what, made] of [
  ['two spaces and one are different texts', { front: pre('ice  cream'), answer: `${pre('ice cream')}<hr id=answer>{{Back}}` }],
  ['many kept spaces are not a short question', { front: `<pre>a${' '.repeat(50)}b</pre>` }],
  ['many spaces kept by "pre-wrap" too', { front: pre(`a${' '.repeat(50)}b`, 'pre-wrap') }],
] as const) {
  test(`no headline where spaces are shown as typed: ${what}`, async ({ page }) => {
    await page.goto('./')
    await choose(page, await cardDeck({ css: starting, ...made }))
    await openNote(page)
    await expect(card(page).locator('[data-wr-part="question"]')).toHaveCount(1)
    await expect(card(page).locator('[data-wr-headline]')).toHaveCount(0)
  })
}

test('a word wider than the card wraps instead of running off its side', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('./')
  // No deck styling, so a headline; 40 wide letters are wider than this card in any font.
  await choose(page, await cardDeck({ front: 'W'.repeat(40) }))
  await openNote(page)
  await expect(card(page)).toHaveText('W'.repeat(40))
  await expect(card(page).locator('[data-wr-headline]')).toHaveCount(1)
  expect(await frame(page).evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0)
  expect(await firstLineClear(page)).toBe(true)
})

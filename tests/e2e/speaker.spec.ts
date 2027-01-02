// The speaker buttons inside a card, and what a list says about a note.
import { expect, type Locator, type Page, test } from '@playwright/test'
import { cardDeck, modernDeck } from '../helpers/make-deck'
import { card, choose, openNote, section, showAnswer, unfold } from './app'
import { listen, type Sounds, wav } from './sounds'

// Long enough that a sound is still going when it is looked at, on any computer.
const ONE = ['one.wav', wav(8)] as [string, Uint8Array]
const TWO = ['two.wav', wav(8)] as [string, Uint8Array]
const starting = '.card { font-family: arial; font-size: 20px; text-align: center; color: black; background-color: white }'

const speakers = (page: Page) => page.getByRole('button', { name: /^Play audio/ })
const speaker = (page: Page, number: number) => page.getByRole('button', { name: `Play audio ${number}`, exact: true })
const playing = (button: Locator) => expect(button).toHaveAttribute('data-playing', '')
const quiet = (button: Locator) => expect(button).not.toHaveAttribute('data-playing')
/** What the player itself would say. */
const say = (page: Page, what: 'ended' | 'error') =>
  page.evaluate((type) => (window as unknown as { sounds: Sounds }).sounds.players[0].dispatchEvent(new Event(type)), what)

async function open(page: Page, made: Parameters<typeof cardDeck>[0]) {
  await page.goto('./')
  await choose(page, await cardDeck(made))
  await openNote(page)
}

/** Full size, inside the card's frame, and what a tap there reaches. */
async function usable(page: Page, button: Locator) {
  await button.scrollIntoViewIfNeeded()
  const box = (await button.boundingBox())!
  const frame = (await page.locator('.card-clip').boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  expect(box.x).toBeGreaterThanOrEqual(frame.x)
  expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width)
  await expect(button).toBeVisible()
  // A real tap: it fails if anything lies over the button.
  await button.click({ trial: true, timeout: 3000 })
}

/** The button is drawn over its place in the text. */
async function onItsPlace(page: Page, button: Locator) {
  const place = page.getByTestId('card').locator('wr-sound')
  await expect
    .poll(async () => {
      const [one, two] = [await button.boundingBox(), await place.boundingBox()]
      return one && two && Math.max(Math.abs(one.x - two.x), Math.abs(one.y - two.y))
    })
    .toBeLessThan(2)
}

test('each sound has its speaker where it sits, showing which one is playing', async ({ page }) => {
  await listen(page, 'iphone')
  await open(page, {
    css: starting,
    front: 'the [sound:one.wav]',
    back: 'The cat is on the table. [sound:two.wav]',
    answer: '{{FrontSide}}<hr id=answer><div>{{Back}}</div>',
    sounds: [ONE, TWO],
  })
  const word = page.getByRole('button', { name: 'Play audio', exact: true })
  await playing(word)
  // A short word is still a headline, with its speaker on the same line.
  const question = card(page).locator('[data-wr-part="question"]')
  await expect(question).toHaveCSS('font-size', '34px')
  const line = (await question.boundingBox())!
  expect(line.height).toBeLessThan(2 * 44)
  await say(page, 'ended')
  await quiet(word)

  await showAnswer(page).click()
  await expect(speakers(page)).toHaveCount(2)
  // Only the answer's own sound starts by itself.
  await playing(speaker(page, 2))
  await quiet(speaker(page, 1))
  await expect(card(page).locator('[data-wr-part="answer"] div').first()).toContainText('The cat is on the table.')
  await expect(card(page).locator('[data-wr-part="answer"] wr-sound')).toHaveCount(1)
  await expect(card(page).locator('[data-wr-part="question"] wr-sound')).toHaveCount(1)

  await speaker(page, 1).click()
  await playing(speaker(page, 1))
  await quiet(speaker(page, 2))
  await say(page, 'error')
  await quiet(speaker(page, 1))
  await expect(page.getByRole('alert')).toHaveText('This sound could not be played.')
})

test('sounds that start by themselves are shown in turn, and a pause is shown too', async ({ page }) => {
  await listen(page, 'iphone')
  await open(page, { front: 'a [sound:one.wav] b [sound:two.wav]', sounds: [ONE, TWO] })
  await playing(speaker(page, 1))
  await quiet(speaker(page, 2))
  await say(page, 'ended')
  await playing(speaker(page, 2))
  await quiet(speaker(page, 1))
  // As when a phone call interrupts.
  await page.evaluate(() => (window as unknown as { sounds: Sounds }).sounds.players[0].pause())
  await quiet(speaker(page, 2))
})

// Each tries to take the speaker away: by hiding, shrinking, moving or covering it.
const HOSTILE: [string, Parameters<typeof cardDeck>[0]][] = [
  ['styling aimed at every element', {
    css: '* { display: none !important; visibility: hidden !important; opacity: 0 !important; width: 0 !important; height: 0 !important } .card, .card div.w { display: block !important; visibility: visible !important; opacity: 1 !important; width: auto !important; height: auto !important }',
    question: '<div class="w">{{Front}}</div>',
  }],
  ['a hidden box around it', { css: '.gone { display: none }', question: 'word<div class="gone">{{Front}}</div>' }],
  ['a see-through box around it', { css: '.gone { opacity: 0 }', question: 'word<div class="gone">{{Front}}</div>' }],
  ['a box of no size', { css: '.gone { height: 0; overflow: hidden }', question: 'word<div class="gone">{{Front}}</div>' }],
  ['a box moved off the card', { css: '.gone { margin-left: -3000px }', question: 'word<div class="gone">{{Front}}</div>' }],
  ['the whole card hidden', { css: '.card { display: none }' }],
  ['rules on its own element', {
    css: 'wr-sound { display: none !important; width: 1px !important; transform: scale(0) } wr-sound::before { content: "xxxxxxxx"; display: block; height: 900px; background: red } button { display: none !important }',
  }],
  ['writing in the text of the field', { css: '', front: 'word<span style="display: none">[sound:one.wav]</span>' }],
]

for (const [what, made] of HOSTILE) {
  test(`the deck cannot take the speaker away: ${what}`, async ({ page }) => {
    await listen(page)
    await open(page, { front: '[sound:one.wav]', ...made, sounds: [ONE] })
    const button = page.getByRole('button', { name: 'Play audio', exact: true })
    await usable(page, button)
    await say(page, 'ended')
    await button.click()
    await playing(button)
  })
}

// Each lays something of the deck's over the speaker's place.
const COVERS: [string, Parameters<typeof cardDeck>[0]][] = [
  ['a later box pulled up over it', {
    css: '.a { opacity: 0.9 } .b { opacity: 0.99; margin-top: -60px; height: 80px; background: white; position: relative }',
    question: '<div class="a">{{Front}}</div><div class="b"></div>',
  }],
  ['a generated box after the card', {
    css: '.a { opacity: 0.9 } .card::after { content: ""; display: block; margin-top: -300px; height: 400px; background: white; opacity: 0.99 }',
    question: '<div class="a">{{Front}}</div>',
  }],
  ['a wide shadowed box before it, see-through enough to stack', {
    css: '.b { opacity: 0.9; margin-bottom: -50px; height: 50px; background: white; box-shadow: 0 30px 0 white } .a { opacity: 0.8 }',
    question: '<div class="a">{{Front}}</div><div class="b" style="margin-top: -44px; margin-bottom: 0"></div>',
  }],
]

for (const [what, made] of COVERS) {
  test(`nothing of the deck's lies over a speaker: ${what}`, async ({ page }) => {
    await listen(page)
    await open(page, { front: 'word [sound:one.wav]', ...made, sounds: [ONE] })
    const button = page.getByRole('button', { name: 'Play audio', exact: true })
    await usable(page, button)
    await onItsPlace(page, button)
  })
}

test('a speaker follows its place when a picture arrives and when the phone is turned', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  // The picture is given its file only when the test says so.
  await page.addInitScript(() => {
    const held: (() => void)[] = []
    const real = Element.prototype.setAttribute
    Element.prototype.setAttribute = function (name: string, value: string) {
      if (this.localName === 'img' && name === 'src') held.push(() => real.call(this, name, value))
      else real.call(this, name, value)
    }
    Object.assign(window, { showPictures: () => held.splice(0).forEach((show) => show()) })
  })
  await open(page, { front: '<img src="wr-taberu.png" width="200" alt=""><br>word [sound:one.wav]', sounds: [ONE] })
  const button = page.getByRole('button', { name: 'Play audio', exact: true })
  await onItsPlace(page, button)
  const before = (await button.boundingBox())!.y
  await page.evaluate(() => (window as unknown as { showPictures: () => void }).showPictures())
  await expect.poll(async () => (await button.boundingBox())!.y).not.toBe(before)
  await onItsPlace(page, button)
  await page.setViewportSize({ width: 844, height: 390 })
  await onItsPlace(page, button)
})

test('a speaker with no usable place is at the top of a long card', async ({ page }) => {
  const lines = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join('<br>')
  await open(page, { css: '.gone { display: none }', front: `${lines}<div class="gone">[sound:one.wav]</div>`, sounds: [ONE] })
  await expect(card(page)).toContainText('line 100')
  const button = page.getByRole('button', { name: 'Play audio', exact: true })
  // Without any scrolling.
  await expect(button).toBeInViewport({ ratio: 1 })
  const frame = (await page.locator('.card-clip').boundingBox())!
  expect((await button.boundingBox())!.y).toBeLessThan(frame.y + 60)
})

test('a speaker whose place is hidden for a while goes back to it, and keeps the focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, {
    css: '@media (orientation: landscape) { .side { display: none } }',
    front: 'word<div class="side">[sound:one.wav]</div>',
    sounds: [ONE],
  })
  const button = page.getByRole('button', { name: 'Play audio', exact: true })
  await onItsPlace(page, button)
  await button.focus()
  await page.setViewportSize({ width: 844, height: 390 })
  // Up to the top of the card, as its place is gone.
  await expect
    .poll(async () => (await button.boundingBox())!.y - (await page.locator('.card-clip').boundingBox())!.y)
    .toBeLessThan(10)
  await expect(button).toBeFocused()
  await page.setViewportSize({ width: 390, height: 844 })
  await onItsPlace(page, button)
  await expect(button).toBeFocused()
})

for (const hidden of [1, 2]) {
  test(`the speakers are in the order of the sounds when sound ${hidden} has no place`, async ({ page }) => {
    const part = (number: number, sound: string) => `<div class="${number === hidden ? 'gone' : ''}">x [sound:${sound}]</div>`
    await open(page, { css: '.gone { display: none }', front: part(1, 'one.wav') + part(2, 'two.wav'), sounds: [ONE, TWO] })
    await expect(speakers(page)).toHaveCount(2)
    const names = await speakers(page).evaluateAll((all) => all.map((button) => button.getAttribute('aria-label')))
    expect(names).toEqual(['Play audio 1', 'Play audio 2'])
  })
}

test('ten speakers without a place wrap above the card, none cut off', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const sounds = Array.from({ length: 10 }, (_, index) => `${index}.wav`)
  const front = `word<div class="gone">${sounds.map((name) => `[sound:${name}]`).join('')}</div>`
  await open(page, { css: '.gone { display: none }', front, sounds })
  await expect(speakers(page)).toHaveCount(10)
  // All in sight as the card opens: nothing is scrolled first.
  for (let number = 1; number <= 10; number++) await expect(speaker(page, number)).toBeInViewport({ ratio: 1 })
  for (let number = 1; number <= 10; number++) await usable(page, speaker(page, number))
})

test('a speaker follows its place when the phone turns dark', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await open(page, {
    css: '@media (prefers-color-scheme: dark) { .room { height: 80px } }',
    front: '<div class="room"></div>word [sound:one.wav]',
    sounds: [ONE],
  })
  const button = page.getByRole('button', { name: 'Play audio', exact: true })
  await onItsPlace(page, button)
  const before = (await button.boundingBox())!.y
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(async () => (await button.boundingBox())!.y).not.toBe(before)
  await onItsPlace(page, button)
})

test('two places on top of each other still give two speakers to tap', async ({ page }) => {
  await open(page, {
    css: '.b { margin-top: -44px }',
    front: '<div>[sound:one.wav]</div><div class="b">[sound:two.wav]</div>',
    sounds: [ONE, TWO],
  })
  await usable(page, speaker(page, 1))
  await usable(page, speaker(page, 2))
})

test('a card cannot make a speaker of its own', async ({ page }) => {
  await listen(page)
  const forged =
    '<wr-sound data-wr-sound="0">a</wr-sound><button aria-label="Play audio">b</button>\uE0000\uE001 <span data-wr-sound="0">c</span>'
  await open(page, { front: `${forged}<span title="[sound:one.wav]">d</span>`, sounds: [ONE] })
  // The one real sound sat in an attribute, so its speaker is at the top of the card.
  await expect(speakers(page)).toHaveCount(1)
  await expect(card(page).locator('wr-sound, button, [data-wr-sound]')).toHaveCount(0)
  await expect(page.getByTestId('card').locator('wr-sound')).toHaveCount(0)
  expect(await card(page).locator('span[title]').getAttribute('title')).toBe('')
  await expect(page.locator('body')).not.toContainText(/\[sound:|one\.wav/)
})

test('a sound without its file has no speaker, and is counted but not named', async ({ page }) => {
  await open(page, { front: 'word [sound:a-very-long-name.mp3]' })
  await expect(card(page)).toContainText('word')
  await expect(speakers(page)).toHaveCount(0)
  await expect(page.getByTestId('card').locator('wr-sound')).toHaveCount(0)
  await page.getByRole('button', { name: '1 issue' }).click()
  await expect(page.getByRole('list', { name: 'Card notes' })).toHaveText('1 picture or sound is missing from the deck.')
  await expect(page.locator('body')).not.toContainText('a-very-long-name')
})

const TITLES: [string, string, string][] = [
  ['sounds and markup', '<b>be</b> [sound:one.wav] (am, is, are)', 'be (am, is, are)'],
  ['lines and entities', 'ice<br>cream&nbsp;&amp;<div>cake</div>', 'ice cream & cake'],
  ['readings and gaps', '<ruby>食<rt>た</rt></ruby>べる {{c1::now::when}}', '食べる now'],
  ['nothing at all', '', 'Note 1'],
  ['a picture alone', '<img src="wr-taberu.png">', 'Note 1 (picture)'],
  ['a sound alone', '[sound:one.wav]', 'Note 1 (sound)'],
]

for (const [what, front, title] of TITLES) {
  test(`a list row is the word alone: ${what}`, async ({ page }) => {
    await page.goto('./')
    await choose(page, await cardDeck({ front, back: 'another field', sounds: [ONE] }))
    await unfold(page, 'Notes')
    const row = section(page, 'Notes').getByRole('listitem').filter({ hasNotText: /東京/ }).first()
    await expect(section(page, 'Notes').getByRole('button', { name: title, exact: true })).toHaveCount(1)
    await expect(section(page, 'Notes')).not.toContainText('another field')
    await expect(row).not.toContainText(/\[sound:|\.wav|</)
  })
}

test('decks are listed by name, numbers by their value', async ({ page }) => {
  // Stored in the order 10, 2, 1, 3: neither by name nor by number.
  const names = ['Set 10', 'Set 2', 'Set 1', 'Set 3']
  const deck = await modernDeck((db) => {
    // The index on names needs Anki's own sorting rule, which is only stood in for here.
    db.exec('DROP INDEX IF EXISTS idx_decks_name')
    const cards = db.selectValues('SELECT id FROM cards ORDER BY id')
    names.forEach((name, index) => {
      db.exec({ sql: 'INSERT INTO decks SELECT ?, ?, mtime_secs, usn, common, kind FROM decks WHERE id = 1', bind: [index + 100, name] })
      db.exec({ sql: 'UPDATE cards SET did = ? WHERE id = ?', bind: [index + 100, cards[index]] })
    })
    db.exec({ sql: 'UPDATE cards SET did = 100 WHERE did < 100 OR did >= ?', bind: [100 + names.length] })
  })
  await page.goto('./')
  await choose(page, deck)
  await expect(section(page, 'Decks').getByRole('listitem')).toHaveText([/^Set 1 \(/, /^Set 2 \(/, /^Set 3 \(/, /^Set 10 \(/])
})

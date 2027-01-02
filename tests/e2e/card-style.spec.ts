// The look inside the card: the app's defaults, the deck winning over them, and
// the app's card style for a deck that has no design of its own.
import { expect, type Locator, type Page, test } from '@playwright/test'
import { cardDeck } from '../helpers/make-deck'
import { back, card, choose, frame, openNote, section, showAnswer, unfold } from './app'
import { cardSounds, listen } from './sounds'

const SMALL = { width: 320, height: 568 }
const PHONE = { width: 390, height: 844 }
test.use({ viewport: PHONE })

/** The rule Anki writes into every new note type, as her English deck has it. */
const STARTING = '.card { font-family: arial; font-size: 20px; text-align: center; color: black; background-color: white; }'
const CLOZE = '.cloze { font-weight: bold; color: blue; } .nightMode .cloze { color: lightblue; }'

async function openMade(page: Page, made: Parameters<typeof cardDeck>[0], note?: string) {
  await page.goto('./')
  await choose(page, await cardDeck(made))
  await openNote(page, note)
}

const style = (locator: Locator, ...properties: string[]) =>
  locator.evaluate((element, wanted) => {
    const computed = getComputedStyle(element)
    return Object.fromEntries(wanted.map((property) => [property, computed.getPropertyValue(property)]))
  }, properties)

const type = (locator: Locator) => style(locator, 'font-size', 'font-weight', 'font-family')

async function reveal(page: Page) {
  await showAnswer(page).click()
  await expect(card(page).locator('hr, br, div').first()).toBeAttached()
}

/** The pieces of visible text in the card, each with its place on screen. */
const texts = (page: Page) =>
  card(page).evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const found = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent!.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const { left, right, top, bottom } = range.getBoundingClientRect()
      found.push({ text: node.textContent!, left, right, top, bottom })
    }
    return found
  })

async function expectThinLines(page: Page, count: number) {
  const lines = card(page).locator('hr')
  await expect(lines).toHaveCount(count)
  for (const line of await lines.all()) {
    const found = await style(line, 'border-top-width', 'border-top-color', 'border-bottom-width', 'margin-top', 'margin-bottom')
    expect(found['border-top-width']).toBe('1px')
    expect(found['border-top-color']).toBe('rgb(228, 231, 236)')
    expect(found['border-bottom-width']).toBe('0px')
    expect(Math.round((await line.boundingBox())!.height)).toBe(1)
    expect(parseFloat(found['margin-top'])).toBeGreaterThanOrEqual(12)
    expect(parseFloat(found['margin-bottom'])).toBeGreaterThanOrEqual(12)
  }
}

test("a deck that says nothing about the card gets the app's defaults", async ({ page }) => {
  await openMade(page, {
    css: '.x { color: red }',
    front: '食<b>べ</b>る',
    back: 'A long meaning that has to wrap onto several lines to reach both sides of the card. '.repeat(2),
    answer: '{{FrontSide}}<hr id=answer>{{Back}}<hr>{{Back}}',
  })
  await expect(card(page)).toHaveText('食べる')
  const pieces = await texts(page)
  expect(pieces.map((piece) => piece.text)).toEqual(['食', 'べ', 'る'])
  // One line, in order, touching: the card is still an ordinary block.
  for (const [index, piece] of pieces.slice(1).entries()) {
    expect(Math.abs(piece.top - pieces[index].top)).toBeLessThan(2)
    expect(Math.abs(piece.left - pieces[index].right)).toBeLessThan(1)
  }
  const box = (await frame(page).boundingBox())!
  const middle = { x: (pieces[0].left + pieces[2].right) / 2, y: (pieces[0].top + pieces[0].bottom) / 2 }
  expect(Math.abs(middle.x - (box.x + box.width / 2))).toBeLessThan(8)
  expect(Math.abs(middle.y - (box.y + box.height / 2))).toBeLessThan(8)
  const question = await type(card(page))

  await reveal(page)
  await expectThinLines(page, 2)
  for (const piece of await texts(page)) {
    expect(piece.left - box.x).toBeGreaterThanOrEqual(20)
    expect(box.x + box.width - piece.right).toBeGreaterThanOrEqual(20)
  }
  expect(await type(card(page))).toEqual(question)
  await expect(card(page).locator('[data-wr-part]')).toHaveCount(0)
})

test('a long card starts at the top, and all of it can be reached', async ({ page }) => {
  await page.setViewportSize(SMALL)
  const lines = Array.from({ length: 200 }, (_, index) => `line ${index + 1}`).join('<br>')
  await openMade(page, { css: '.x { color: red }', front: lines })
  await expect(card(page)).toContainText('line 200')
  const box = (await frame(page).boundingBox())!
  const first = (await texts(page))[0]
  expect(first.top - box.y).toBeGreaterThanOrEqual(20)
  expect(first.top - box.y).toBeLessThan(40)
  await frame(page).evaluate((element) => element.scrollTo(0, element.scrollHeight))
  const last = (await texts(page)).at(-1)!
  expect(last.bottom).toBeLessThanOrEqual(box.y + box.height)
  await frame(page).evaluate((element) => element.scrollTo(0, 0))
  expect((await texts(page))[0].top - box.y).toBeGreaterThanOrEqual(20)
})

test("the deck wins over every one of the app's defaults", async ({ page }) => {
  await openMade(page, {
    css:
      '.card { padding: 0; text-align: left; align-content: start; font-size: 31px; color: rgb(4, 5, 6) } ' +
      'hr { border-top: 3px solid rgb(7, 8, 9); margin: 0 } rt { font-size: 31px } img { border-radius: 0 }',
    question: '{{furigana:Front}}<br><img src="wr-taberu.png">',
    front: '食[た]べる',
  })
  await expect(card(page).locator('rt')).toHaveCount(1)
  const box = (await frame(page).boundingBox())!
  const first = (await texts(page)).find((piece) => piece.text === '食')!
  expect(first.left - box.x).toBeLessThan(4)
  // Room for the large reading above the first line, but far from the middle.
  expect(first.top - box.y).toBeLessThan(60)
  await reveal(page)
  expect(await style(card(page), 'padding-top', 'padding-left', 'text-align', 'align-content', 'font-size', 'color')).toEqual({
    'padding-top': '0px',
    'padding-left': '0px',
    'text-align': 'left',
    'align-content': 'start',
    'font-size': '31px',
    color: 'rgb(4, 5, 6)',
  })
  const line = style(card(page).locator('hr'), 'border-top-width', 'border-top-style', 'border-top-color', 'margin-top', 'margin-bottom')
  expect(await line).toEqual({
    'border-top-width': '3px',
    'border-top-style': 'solid',
    'border-top-color': 'rgb(7, 8, 9)',
    'margin-top': '0px',
    'margin-bottom': '0px',
  })
  expect(await style(card(page).locator('rt').first(), 'font-size')).toEqual({ 'font-size': '31px' })
  expect(await style(card(page).locator('img'), 'border-top-left-radius')).toEqual({ 'border-top-left-radius': '0px' })
  await expect(card(page).locator('[data-wr-part]')).toHaveCount(0)
})

test("the deck's text colour reaches the readings above kanji", async ({ page }) => {
  await openMade(page, { css: '.card { color: rgb(200, 0, 0) }', question: '{{furigana:Front}}', front: '食[た]べる' })
  expect(await style(card(page).locator('rt'), 'color')).toEqual({ color: 'rgb(200, 0, 0)' })
})

const APP_STYLE = [
  ["Anki's starting rule", STARTING],
  ['the same, written differently', '.card{FONT-FAMILY:arial;\n\n  Font-Size :20px;TEXT-ALIGN:center;Color:black;\tbackground-COLOR:white}'],
  ['the same with line-height', STARTING.replace('}', 'line-height: 1.5; }')],
  ['the same with the cloze rules', `${STARTING} ${CLOZE}`],
  ['empty styling', ''],
]

for (const [what, css] of APP_STYLE) {
  test(`${what} is not a design: the app's card style`, async ({ page }) => {
    await openMade(page, { css, back: '<span class="cloze">gap</span>' })
    const part = card(page).locator('[data-wr-part="question"]')
    expect((await type(part))['font-size']).toBe('34px')
    expect((await type(part))['font-family']).not.toMatch(/arial/i)
    await reveal(page)
    const gap = card(page).locator('.cloze')
    // The cloze colours are kept.
    if (css.includes('.cloze')) expect(await style(gap, 'color', 'font-weight')).toEqual({ color: 'rgb(0, 0, 255)', 'font-weight': '700' })
    await expect(page.getByText(/issue/)).toHaveCount(0)
  })
}

const DECKS_OWN = [
  ['one cloze value changed', `${STARTING} .cloze { font-weight: bold; color: blue; font-size: 42px }`, '20px'],
  ['a rule the filter removes (@font-face)', `${STARTING} @font-face { font-family: wr; src: url(x.woff) }`, '20px'],
  ['a rule the filter removes (a picture address)', `${STARTING} .card { background: url(x.png) }`, '20px'],
  ['another size', STARTING.replace('20px', '21px'), '21px'],
  ['an "!important" mark', STARTING.replace('color: black', 'color: black !important'), '20px'],
  ['one more rule', `${STARTING} .expr { color: red }`, '20px'],
  ['two ".card" rules', `${STARTING} .card { margin: 0 }`, '20px'],
  ['the starting rule inside "@media"', `@media (min-width: 1px) { ${STARTING} }`, '20px'],
]

for (const [what, css, size] of DECKS_OWN) {
  test(`${what} is the deck's own design, shown as written`, async ({ page }) => {
    await openMade(page, { css, question: '<span class="expr">{{Front}}</span>' })
    await expect(card(page)).toHaveText('word')
    expect(await style(card(page), 'font-size', 'font-family')).toEqual({ 'font-size': size, 'font-family': 'arial' })
    await expect(card(page).locator('[data-wr-part]')).toHaveCount(0)
    if (css.includes('.expr')) expect(await style(card(page).locator('.expr'), 'color')).toEqual({ color: 'rgb(255, 0, 0)' })
  })
}

test("the styling of Anki's own starting cloze note type gets the app's card style", async ({ page }) => {
  await page.goto('./')
  await choose(page, 'tests/fixtures/wr-modern.apkg')
  await unfold(page, 'Notes')
  await section(page, 'Notes').getByRole('button', { name: /capital of Japan/ }).click()
  const part = card(page).locator('[data-wr-part="question"]')
  expect((await type(part))['font-family']).not.toMatch(/arial/i)
})

test('a plain card built like an everyday English deck', async ({ page }) => {
  await listen(page)
  const named = 'style=\'font-family: "Arial"; font-size: 20px;\''
  await openMade(page, {
    css: STARTING,
    front: 'meticulous [sound:one.wav]',
    back: '[sound:two.wav]very careful',
    answer:
      `{{FrontSide}}<hr id=answer><div ${named}><font face="Arial">（形）几帳面な</font></div>{{Back}}<hr>` +
      `<div ${named}>She keeps <span style="color: rgb(9, 9, 9); font-weight: bold">meticulous</span> notes.</div>`,
    sounds: ['one.wav', 'two.wav'],
  })
  const part = card(page).locator('[data-wr-part="question"]')
  const word = await type(part)
  expect(word['font-size']).toBe('34px')
  expect(Number(word['font-weight'])).toBeGreaterThanOrEqual(600)

  await reveal(page)
  await expect(card(page).locator('[data-wr-part="answer"]')).toHaveCount(1)
  expect(await type(part)).toEqual(word)
  const fonts = await card(page).evaluate((root) =>
    [root, ...root.querySelectorAll('*')].map((element) => getComputedStyle(element).fontFamily),
  )
  expect(fonts.filter((font) => /arial/i.test(font))).toEqual([])
  for (const div of await card(page).locator('div[style]').all()) expect((await type(div))['font-size']).toBe('20px')
  expect(await style(card(page).locator('span[style]'), 'color', 'font-weight')).toEqual({ color: 'rgb(9, 9, 9)', 'font-weight': '700' })
  await expectThinLines(page, 2)
  for (const number of [1, 2]) {
    const before = (await cardSounds(page, 'playing')).length
    await page.getByRole('button', { name: `Play audio ${number}` }).click()
    await expect.poll(async () => (await cardSounds(page, 'playing')).length).toBeGreaterThan(before)
  }
})

/** The size of the question's text on the question side and on the answer side. */
async function sizes(page: Page, of = '[data-wr-part="question"]') {
  const question = card(page).locator(of).first()
  const first = (await type(question))['font-size']
  await reveal(page)
  await expect(showAnswer(page)).toBeDisabled()
  // Where the answer side is not split, its text takes the card's own size.
  const after = card(page).locator(of)
  return [first, (await type((await after.count()) ? after.first() : card(page)))['font-size']]
}

// 30 + " cc" + three of Japanese + an emoji + 3 = 40 characters a reader sees.
const MARKED_UP = `<b>${'a'.repeat(30)}</b>&nbsp;cc 食[た]べる😀ddd[sound:one.wav]`

const HEADLINES: [string, Parameters<typeof cardDeck>[0], string][] = [
  ['40 characters', { front: 'a'.repeat(40) }, '34px'],
  ['41 characters', { front: 'a'.repeat(41) }, '20px'],
  ['40 characters written with markup', { front: MARKED_UP, question: '{{furigana:Front}}', sounds: ['one.wav'] }, '34px'],
  ['41 characters written with markup', { front: `${MARKED_UP}e`, question: '{{furigana:Front}}', sounds: ['one.wav'] }, '20px'],
  ['other text above the line', { answer: '{{Front}} and 41 more characters of text after the question<hr id=answer>{{Back}}' }, '20px'],
  ['two answer lines', { answer: '{{FrontSide}}<hr id=answer>{{Back}}<hr id=answer>more' }, '20px'],
  ['an answer line inside a box', { answer: '<div>{{FrontSide}}<hr id=answer>{{Back}}</div>' }, '20px'],
]

for (const [what, made, size] of HEADLINES) {
  test(`${what}: the question is ${size} before and after the answer`, async ({ page }) => {
    await openMade(page, { css: STARTING, ...made })
    const question = (await type(card(page).locator('[data-wr-part="question"]')))['font-size']
    await reveal(page)
    const parts = card(page).locator('[data-wr-part="question"]')
    // Where the answer side is not split, its text takes the card's own size.
    const after = (await parts.count()) ? (await type(parts))['font-size'] : (await type(card(page)))['font-size']
    expect([question, after]).toEqual([size, size])
  })
}

test('a question that is only a picture gets no headline', async ({ page }) => {
  await openMade(page, { css: STARTING, front: '<img src="wr-taberu.png">' })
  await expect(card(page).locator('img')).toHaveCount(1)
  await expect(card(page).locator('[data-wr-headline]')).toHaveCount(0)
  expect(await sizes(page)).toEqual(['20px', '20px'])
})

test('a size the card names for the question wins over the headline', async ({ page }) => {
  await openMade(page, { css: STARTING, front: '<span style="font-size: 20px">word</span>' })
  expect(await sizes(page, 'span')).toEqual(['20px', '20px'])
})

test('a plain cloze card, with no answer line, keeps one size', async ({ page }) => {
  await page.goto('./')
  await choose(page, 'tests/fixtures/wr-modern.apkg')
  await openNote(page, '東京は日本の首都です。')
  await expect(card(page).locator('[data-wr-headline]')).toHaveCount(0)
  expect(await sizes(page)).toEqual(['20px', '20px'])
})

test('the app style changes only what is drawn, never the note', async ({ page }) => {
  await page.goto('./')
  const front = '<span style="font-family: Arial">word</span>'
  await choose(page, await cardDeck({ css: STARTING, front, back: '<font face="Arial">meaning</font>' }))
  await unfold(page, 'Notes')
  const list = section(page, 'Notes').getByRole('listitem').first()
  await expect(list).toHaveText('word')
  // Drawn a second time from the same note, it comes out the same.
  const drawn: string[] = []
  for (let time = 0; time < 2; time++) {
    await openNote(page)
    await reveal(page)
    await expect(card(page)).toContainText('meaning')
    drawn.push(await page.getByTestId('card').evaluate((host) => host.shadowRoot!.innerHTML))
    await back(page).click()
  }
  expect(drawn[1]).toBe(drawn[0])
  await expect(section(page, 'Preview')).not.toContainText('Some of the deck styling was left out')
})

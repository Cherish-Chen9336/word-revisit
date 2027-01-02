// The app's card style for a deck with no design of its own: the app's font
// throughout, the question and answer parts marked, and a short question drawn
// as a headline. Only the copy being drawn is changed, never the note. It is safe
// to add boxes around a card's content only because such a deck has no styling
// that could depend on how the card is built.

/** The longest question, in characters a reader sees, that is drawn as a headline. */
export const HEADLINE_LENGTH = 40

export const PLAIN_CSS = [
  // Grey for ordinary text, and still the named colour where the card names one.
  ':where(rt) { color: color-mix(in srgb, currentColor 70%, white) }',
  ':where([data-wr-headline]) { font-size: 34px; font-weight: 600; line-height: 1.25 }',
].join('\n')

export function isHeadlineText(text: string): boolean {
  let length = 0
  // By what a reader sees as one character: a kanji, an emoji.
  for (const _ of new Intl.Segmenter().segment(text)) if (++length > HEADLINE_LENGTH) return false
  return length > 0
}

const LINE_BREAKERS = 'br, hr, div, p, ul, ol, li, dl, dt, dd, table, tr, td, th, h1, h2, h3, h4, h5, h6, blockquote, pre, center, figure, figcaption'

/** Whether spaces and line ends are shown as typed somewhere inside. */
const keepsSpaces = (box: DocumentFragment) =>
  box.querySelector('pre') !== null ||
  [...box.querySelectorAll<HTMLElement>('[style]')].some(({ style }) =>
    /pre|break-spaces/.test(`${style.getPropertyValue('white-space')} ${style.getPropertyValue('white-space-collapse')}`),
  )

/**
 * The text a reader sees, without the readings above kanji. Undefined where
 * spaces are shown as typed: collapsing them would call different texts the same.
 */
function visibleText(nodes: Node[]): string | undefined {
  const box = document.createElement('template').content
  box.append(...nodes.map((node) => box.ownerDocument.importNode(node, true)))
  box.querySelectorAll('rt, rp').forEach((reading) => reading.remove())
  box.querySelectorAll<HTMLElement>('[style]').forEach((element) => {
    if (element.style.display === 'none') element.remove()
  })
  // What starts a new line parts two words: "ice<br>cream" is not "icecream".
  box.querySelectorAll(LINE_BREAKERS).forEach((element) => {
    element.before(' ')
    element.after(' ')
  })
  if (keepsSpaces(box)) return undefined
  return (box.textContent ?? '').replace(/[ \t\r\n\f]+/g, ' ').trim()
}

/** Anki's line between question and answer, if there is exactly one and it is not inside anything. */
function answerLine(body: Element): Element | undefined {
  const lines = body.querySelectorAll('hr#answer')
  return lines.length === 1 && lines[0].parentNode === body ? lines[0] : undefined
}

const before = (line: Element) => {
  const nodes = [...line.parentNode!.childNodes]
  return nodes.slice(0, nodes.indexOf(line))
}

/** Decided once for a card, so that the question never changes size when the answer appears. */
export function hasHeadline(question: Element, answer: Element): boolean {
  const line = answerLine(answer)
  if (!line) return false
  const text = visibleText([...question.childNodes])
  return text !== undefined && isHeadlineText(text) && visibleText(before(line)) === text
}

function part(body: Element, name: 'question' | 'answer', nodes: ChildNode[]) {
  const box = body.ownerDocument.createElement('div')
  // The cleaner removes every "data-" attribute, so no card can forge this one.
  box.dataset.wrPart = name
  box.append(...nodes)
  return box
}

/** Rearranges the copy of one side that is about to be drawn. */
export function dressPlainSide(body: Element, isAnswer: boolean, headline: boolean) {
  // The font a card names for a part; its sizes, colours and weights stay.
  body.querySelectorAll<HTMLElement>('[style]').forEach((element) => element.style.removeProperty('font-family'))
  body.querySelectorAll('[face]').forEach((element) => element.removeAttribute('face'))

  let question: HTMLElement
  if (!isAnswer) {
    question = part(body, 'question', [...body.childNodes])
    body.append(question)
  } else {
    const line = answerLine(body)
    if (!line) return
    const above = before(line)
    const below = [...body.childNodes].slice(above.length + 1)
    question = part(body, 'question', above)
    body.prepend(question)
    body.append(part(body, 'answer', below))
  }
  if (headline) question.dataset.wrHeadline = ''
}

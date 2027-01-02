// A note and its template in, a card on screen out: fill, clean, then draw
// inside a sealed area (a "shadow root") that the app's own screens do not share.
import { refusedPictures } from './pictures'
import { dressPlainSide, hasHeadline, PLAIN_CSS } from './plain-card'
import { cleanHtml } from './sanitize'
import { newMarks, placeSounds, soundButtons } from './sound-button'
import { isStartingStyle } from './starting-style'
import { filterStyle } from './style-filter'
import { CardError, fillCard, MAX_PICTURES } from './template'

export { CardError }

export interface PreparedSide {
  body: HTMLElement
  /** Media names of the pictures, in the order of the "img" elements. */
  pictures: (string | undefined)[]
  sounds: string[]
}

export interface PreparedCard {
  question: PreparedSide
  answer: PreparedSide
  /** The answer's sounds that start by themselves. */
  answerAutoplay: string[]
  sheet: CSSStyleSheet
  japanese: boolean
  /** The deck has no design of its own, so the app's card style is used. */
  plain: boolean
  /** Only for a plain card: its question is drawn large. */
  headline: boolean
  /** What could not be shown as designed, in plain words. */
  notes: string[]
}

/** The media name a picture asks for, or undefined for an address of any other kind. */
function mediaName(source: string | null): string | undefined {
  // A colon or a slash makes it a web address or a path, never a media name.
  if (!source || /[:/\\]/.test(source)) return undefined
  return source
}

export function prepareCard(
  type: { fields: string[]; css: string; stylingRemoved?: boolean; templates: { question: string; answer: string }[] },
  position: number,
  values: string[],
): PreparedCard {
  const marks = newMarks()
  const filled = fillCard(type.templates[position], type.fields, values, marks.mark)
  const notes = filled.unsupported.map((what) => `Not supported yet: ${what}.`)
  let elsewhere = false
  const prepare = (side: { html: string; sounds: string[] }): PreparedSide => {
    const body = cleanHtml(side.html)
    // Before anything else reads the attributes: a marker may have landed in one.
    placeSounds(body, marks)
    const pictures = [...body.querySelectorAll('img')].map((image) => {
      const name = mediaName(image.getAttribute('src'))
      // Nothing keeps its address: "drawSide" gives it the copy from the deck.
      if (name === undefined && image.hasAttribute('src')) elsewhere = true
      image.removeAttribute('src')
      return name
    })
    if (pictures.length > MAX_PICTURES) throw new CardError('This card has too many pictures to show.')
    return { body, pictures, sounds: side.sounds }
  }
  const question = prepare(filled.question)
  const answer = prepare(filled.answer)
  const { sheet, dropped } = filterStyle(type.css)
  if (elsewhere) notes.push('A picture from outside the deck was left out.')
  if (dropped) notes.push('Some of the deck styling was left out.')
  // Styling that had something taken out of it, here or by the deck reader, is the
  // deck's own design, whatever is left of it.
  const plain = !dropped && !type.stylingRemoved && isStartingStyle(sheet)
  // The starting ".card" rule is not a design; the cloze colours still apply.
  if (plain) {
    for (let index = sheet.cssRules.length - 1; index >= 0; index--) {
      if ((sheet.cssRules[index] as CSSStyleRule).selectorText === '.card') sheet.deleteRule(index)
    }
  }
  const headline = plain && hasHeadline(question.body, answer.body)
  const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(values.join(''))
  return { question, answer, answerAutoplay: filled.answerAutoplay, sheet, japanese, plain, headline, notes }
}

/**
 * Whether the question will have a sound: asked inside the tap that opens the
 * card, before it is prepared. A card that cannot be filled has none.
 */
export function questionHasSound(
  type: { fields: string[]; templates: { question: string; answer: string }[] },
  position: number,
  values: string[],
): boolean {
  try {
    return fillCard(type.templates[position], type.fields, values).question.sounds.length > 0
  } catch {
    // The card view says why.
    return false
  }
}

/** Every media file the card needs, each once. */
export function mediaNames(card: PreparedCard): string[] {
  const names = [card.question, card.answer].flatMap((side) => [...side.pictures, ...side.sounds])
  return [...new Set(names.filter((name) => name !== undefined))]
}

/** Which of the loaded media are pictures that must not be shown, and why. */
export function checkPictures(card: PreparedCard, files: { name: string; bytes: Uint8Array }[]) {
  const names = [...card.question.pictures, ...card.answer.pictures]
  return refusedPictures(new Set(names.filter((name) => name !== undefined)), files)
}

const MIME = new Map(
  Object.entries({
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    wav: 'audio/wav',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    opus: 'audio/ogg',
    m4a: 'audio/mp4',
    flac: 'audio/flac',
  }),
)

/** The kind of a media file, by its name's ending. */
export const mediaKind = (name: string) =>
  MIME.get(name.slice(name.lastIndexOf('.') + 1).toLowerCase()) ?? 'application/octet-stream'

/**
 * The app's own look inside a card, used wherever the deck says nothing. Every
 * selector is inside ":where()", which carries no weight, and the deck's sheet
 * comes after this one: any rule of the deck wins. Colour is set on the card
 * only, so that a colour the deck gives the card reaches every part of it.
 */
const BASE_CSS = [
  `:where(.card) { background: white; color: #14171f; font-family: system-ui, -apple-system, 'Hiragino Sans', 'Noto Sans CJK JP', sans-serif; font-size: 20px; line-height: 1.5; text-align: center; padding: 24px; min-height: 100%; box-sizing: border-box; align-content: center; overflow-wrap: break-word }`,
  ':where(hr) { border: 0; border-top: 1px solid #e4e7ec; margin: 18px 0 }',
  ':where(rt) { font-size: 0.6em }',
  ':where(img) { max-width: 100%; border-radius: 8px }',
].join('\n')

let base: CSSStyleSheet | undefined
let plain: CSSStyleSheet | undefined

function styleSheet(text: string) {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(text)
  return sheet
}

/**
 * Puts one side on screen inside the host element, replacing what was there, with
 * a button for each sound that has a file.
 */
export function drawSide(
  host: HTMLElement,
  card: PreparedCard,
  side: PreparedSide,
  urls: Map<string, string>,
  play: (name: string) => void,
) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
  base ??= styleSheet(BASE_CSS)
  plain ??= styleSheet(PLAIN_CSS)
  // Style sheets made this way need no permission in the security policy; a
  // "style" element would be blocked by it.
  root.adoptedStyleSheets = card.plain ? [base, plain, card.sheet] : [base, card.sheet]
  const wrapper = document.createElement('div')
  wrapper.className = 'card'
  if (card.japanese) wrapper.lang = 'ja'
  const body = side.body.cloneNode(true) as HTMLElement
  body.querySelectorAll('img').forEach((image, index) => {
    const name = side.pictures[index]
    const url = name === undefined ? undefined : urls.get(name)
    if (url) image.setAttribute('src', url)
  })
  if (card.plain) dressPlainSide(body, side === card.answer, card.headline)
  wrapper.append(...body.childNodes)
  root.replaceChildren(wrapper)
  return soundButtons(host, side.sounds, urls, play)
}

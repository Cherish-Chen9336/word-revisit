// A note and its template in, a card on screen out: fill, clean, then draw
// inside a sealed area (a "shadow root") that the app's own screens do not share.
import { refusedPictures } from './pictures'
import { cleanHtml } from './sanitize'
import { filterStyle } from './style-filter'
import { CardError, fillCard } from './template'

export { CardError }

/** Pictures one side may have. */
const MAX_PICTURES = 10

export interface PreparedSide {
  body: HTMLElement
  /** Media names of the pictures, in the order of the "img" elements. */
  pictures: (string | undefined)[]
  sounds: string[]
}

export interface PreparedCard {
  question: PreparedSide
  answer: PreparedSide
  sheet: CSSStyleSheet
  japanese: boolean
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
  type: { fields: string[]; css: string; templates: { question: string; answer: string }[] },
  position: number,
  values: string[],
): PreparedCard {
  const filled = fillCard(type.templates[position], type.fields, values)
  const notes = filled.unsupported.map((what) => `Not supported yet: ${what}.`)
  let elsewhere = false
  const prepare = (side: { html: string; sounds: string[] }): PreparedSide => {
    const body = cleanHtml(side.html)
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
  const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(values.join(''))
  return { question, answer, sheet, japanese, notes }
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

/** Anki's own default look for a card. */
const BASE_CSS = '.card { background: white; color: black; font: 20px arial, sans-serif; text-align: center; padding: 1rem; min-height: 100%; box-sizing: border-box } img { max-width: 100% }'

let base: CSSStyleSheet | undefined

/** Puts one side on screen inside the host element, replacing what was there. */
export function drawSide(host: HTMLElement, card: PreparedCard, side: PreparedSide, urls: Map<string, string>) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
  if (!base) {
    base = new CSSStyleSheet()
    base.replaceSync(BASE_CSS)
  }
  // Style sheets made this way need no permission in the security policy; a
  // "style" element would be blocked by it.
  root.adoptedStyleSheets = [base, card.sheet]
  const wrapper = document.createElement('div')
  wrapper.className = 'card'
  if (card.japanese) wrapper.lang = 'ja'
  const body = side.body.cloneNode(true) as HTMLElement
  body.querySelectorAll('img').forEach((image, index) => {
    const name = side.pictures[index]
    const url = name === undefined ? undefined : urls.get(name)
    if (url) image.setAttribute('src', url)
  })
  wrapper.append(...body.childNodes)
  root.replaceChildren(wrapper)
}

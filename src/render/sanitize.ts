// Card HTML is untrusted. It is cleaned in a document that is not on screen and
// loads nothing; only the listed elements and attributes come through.
import DOMPurify from 'dompurify'
import { cleanDeclarations } from './style-filter'

// No links, forms, buttons, frames, media players, SVG or anything that can
// open on top of the page.
const TAGS =
  'b i u s em strong br hr div span p ruby rt rp rb sub sup small big ul ol li dl dt dd table thead tbody tfoot tr td th caption img h1 h2 h3 h4 h5 h6 blockquote pre code font center mark del ins figure figcaption'.split(
    ' ',
  )
const ATTRIBUTES = 'class id style lang dir src alt title width height colspan rowspan color size face align'.split(' ')

let purify: ReturnType<typeof DOMPurify> | undefined

export function cleanHtml(html: string): HTMLElement {
  purify ??= DOMPurify(window)
  // With RETURN_DOM the answer is the "body" element of that other document.
  const body = purify.sanitize(html, {
    ALLOWED_TAGS: TAGS,
    ALLOWED_ATTR: ATTRIBUTES,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM: true,
  }) as HTMLElement
  for (const element of body.querySelectorAll<HTMLElement>('[style]')) cleanDeclarations(element.style)
  return body
}

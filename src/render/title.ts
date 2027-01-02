// A note's word, for a list: its first field as a reader would see it.
import { cleanHtml } from './sanitize'

/** Characters of the field that are looked at, and of the title that is shown. */
const READ = 5000
const SHOWN = 120

const SOUND = /\[sound:[^[\]]*\]/g
const CLOZE = /\{\{c\d+::((?:(?!\{\{|\}\}|::)[^])*)(?:::(?:(?!\{\{|\}\})[^])*)?\}\}/g
const APART = 'br, hr, div, p, li, tr, td, th, h1, h2, h3, h4, h5, h6, blockquote, pre'

/** Plain text, or what there is instead of text, named with the note's number. */
export function noteTitle(field: string, index: number): string {
  const body = cleanHtml(field.replace(SOUND, ' ').slice(0, READ).replace(CLOZE, '$1'))
  body.querySelectorAll('rt, rp').forEach((reading) => reading.remove())
  body.querySelectorAll(APART).forEach((element) => {
    element.before(' ')
    element.after(' ')
  })
  const text = (body.textContent ?? '').replace(/\s+/g, ' ').trim()
  if (text) return text.length > SHOWN ? `${text.slice(0, SHOWN)}...` : text
  const holds = body.querySelector('img') ? ' (picture)' : field.includes('[sound:') ? ' (sound)' : ''
  return `Note ${index + 1}${holds}`
}

// What in a deck will not work in this app. Every template, every styling and
// every field of the whole deck is looked at, not only what the preview shows,
// and each card is tried with its note's own text, up to a bound.
// The patterns are written so that hostile text cannot make them slow: no two
// neighbouring parts of one can take the same characters.
import { CardError, fillCard, MAX_PICTURES } from '../render/template'
import { count, type Limits, MAX_CARD_MEDIA_BYTES, MAX_CARD_MEDIA_FILES, MAX_CHECKED_CHARS } from './limits'
import { normalised, shown } from './media'
import { drawableCss } from './styling'
import type { Card, Note, NoteType } from './types'

const SCRIPT = /<script[\s/>]|<[a-z][^<>]*[\s/"']on[a-z]+\s*=/i
const ELSEWHERE = /\b(?:src|href|srcset|poster)\s*=\s*(?:["']\s*)?(?:(?:https?|ftp):|\/\/)|url\(\s*(?:["']\s*)?(?:(?:https?|ftp):|\/\/)|@import/i
const MATHS = /\\\(|\\\[|\[latex\]|\[\$\$?\]/i
const PICTURE = /<img\b[^<>]*?[\s/"']src\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)'|([^\s"'<>]+))/gi
const SOUND = /\[sound:([^[\]]+)\]/g
const SHOWN_PICTURES = /\.(png|jpe?g|gif|webp)$/i
const PICTURE_TAG = /<img[\s/>]/gi
/** Feature and styling messages listed. */
const LISTED = 20
/** Names remembered for one message. */
const REMEMBERED = 1000

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }
const decode = (value: string) => value.replace(/&(amp|lt|gt|quot|#39);/g, (_, entity: string) => ENTITIES[entity])

/** How many different files, without their names: those are long and say little. */
function files(all: Set<string>, one: string, many: string): string {
  const over = all.size >= REMEMBERED ? 'At least ' : ''
  return `${over}${count(all.size)} ${all.size === 1 ? one : many}.`
}

export function willNotWork(
  noteTypes: NoteType[],
  notes: Note[],
  cards: Card[],
  /** Each usable media file with the size claimed for it. */
  media: Map<string, number>,
  limits: Limits,
): { problems: string[]; unchecked: string[] } {
  let scripts = false
  let elsewhere = false
  let maths = false
  let styleFiles = false
  const features = new Set<string>()
  const styling = new Set<string>()
  const missing = new Set<string>()
  const pictures = new Set<string>()
  const remember = (set: Set<string>, name: string) => {
    if (set.size < REMEMBERED) set.add(shown(name))
  }

  /** Looks at a piece of text. Returns the media names it asks for. */
  function look(html: string, asked: Set<string> = new Set()) {
    scripts ||= SCRIPT.test(html)
    elsewhere ||= ELSEWHERE.test(html)
    maths ||= MATHS.test(html)
    const wanted = (raw: string, picture: boolean) => {
      const address = decode(raw)
      // A web address is reported above; a name with "{{" is filled in later.
      if (!address || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(address) || address.includes('{{')) return
      const name = normalised(address, limits.mediaNameBytes)
      asked.add(name ?? shown(address))
      if (name === undefined || !media.has(name)) remember(missing, address)
      else if (picture && !SHOWN_PICTURES.test(name)) remember(pictures, name)
    }
    for (const match of html.matchAll(PICTURE)) wanted(match[1] ?? match[2] ?? match[3], true)
    for (const match of html.matchAll(SOUND)) wanted(match[1], false)
    return asked
  }

  for (const note of notes) note.fields.forEach((field) => look(field))
  const types = new Map(noteTypes.map((type) => [type.id, type]))
  const used = new Set(notes.map((note) => note.noteType))
  for (const type of noteTypes) {
    if (!used.has(type.id)) continue
    elsewhere ||= ELSEWHERE.test(type.css)
    styleFiles ||= /@font-face|url\(\s*["']?(?![\s"']|(?:https?|ftp):|\/\/)/i.test(type.css)
    const { dropped } = drawableCss(type.css)
    if (dropped === 'fonts') styling.add('Fonts built into very large deck styling are left out.')
    if (dropped === 'all') styling.add(`Styling too large to show is left out (note type: ${shown(type.name)}).`)
    const empty = type.fields.map(() => '')
    for (const template of type.templates) {
      look(template.question)
      look(template.answer)
      // The card drawer itself says what it cannot do.
      try {
        for (const what of fillCard(template, type.fields, empty).unsupported) features.add(what)
      } catch (error) {
        if (!(error instanceof CardError)) throw error
        features.add(`a card design that is too large or complex (${shown(type.name)})`)
      }
    }
  }

  // Each note's cards, by the template that draws them.
  const byNote = new Map<string, number[]>()
  for (const card of cards) {
    const positions = byNote.get(card.note)
    if (positions) positions.push(card.position)
    else byNote.set(card.note, [card.position])
  }
  const refused = new Map<string, number>()
  let work = 0
  let tried = 0
  for (const note of notes) {
    const positions = byNote.get(note.id)
    if (!positions || work > MAX_CHECKED_CHARS) continue
    const type = types.get(note.noteType)!
    const values = note.fields.reduce((total, field) => total + field.length, 0)
    const drawn = new Map<number, number>()
    // A cloze note type has one template, whichever gap the card is for.
    for (const position of positions) {
      const index = type.isCloze ? 0 : position
      drawn.set(index, (drawn.get(index) ?? 0) + 1)
    }
    for (const [index, alike] of drawn) {
      if (work > MAX_CHECKED_CHARS) break
      tried += alike
      const template = type.templates[index]
      work += template.question.length + template.answer.length + values
      let reason: string | undefined
      try {
        const { question, answer } = fillCard(template, type.fields, note.fields)
        work += question.html.length + answer.html.length
        const asked = new Set<string>()
        for (const side of [question, answer]) {
          look(side.html, asked)
          for (const sound of side.sounds) look(`[sound:${sound}]`, asked)
          if ((side.html.match(PICTURE_TAG)?.length ?? 0) > MAX_PICTURES) reason = 'This card has too many pictures to show.'
        }
        const claimed = [...asked].reduce((total, name) => total + (media.get(name) ?? 0), 0)
        if (asked.size > MAX_CARD_MEDIA_FILES || claimed > MAX_CARD_MEDIA_BYTES) reason ??= 'This card has too much media to load.'
      } catch (error) {
        if (!(error instanceof CardError)) throw error
        reason = error.message
      }
      if (reason) refused.set(reason, (refused.get(reason) ?? 0) + alike)
    }
  }

  const unchecked: string[] = []
  if (cards.length) {
    unchecked.push(
      'Not checked before import: what is inside pictures and sounds (whether they open, how large a picture is in pixels), and how each card is laid out on your screen.',
    )
  }
  if (tried < cards.length) {
    unchecked.push(
      `Only ${count(tried)} of ${count(cards.length)} cards were tried with their own text; the others may have problems that are not listed.`,
    )
  }

  const found: string[] = []
  for (const [reason, amount] of refused) {
    found.push(`${count(amount)} ${amount === 1 ? 'card' : 'cards'} will not be shown in full: ${reason}`)
  }
  if (scripts) found.push('Scripts (small programs inside cards) will not run.')
  for (const what of [...features].slice(0, LISTED)) found.push(`Not supported yet: ${shown(what)}.`)
  if (features.size > LISTED) found.push(`${count(features.size - LISTED)} more unsupported template features.`)
  if (elsewhere) found.push('Pictures, styles and links from other websites will not load or open.')
  found.push(...[...styling].slice(0, LISTED))
  if (styleFiles) found.push('Pictures and fonts named in the deck styling are left out.')
  if (maths) found.push('Maths formulas are not drawn; their text is shown.')
  if (pictures.size) found.push(files(pictures, 'picture is in a format that is not shown', 'pictures are in a format that is not shown'))
  if (missing.size) found.push(files(missing, 'picture or sound is missing from the deck', 'pictures or sounds are missing from the deck'))
  return { problems: found, unchecked }
}

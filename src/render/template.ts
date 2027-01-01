// Fills a card template with a note's fields, the way Anki does, for the few
// features supported so far. Text in, text out: the result is NOT safe to show
// until it has been through the cleaner in sanitize.ts.

/** A card side that would be longer than this is refused, never cut. */
export const MAX_SIDE_LENGTH = 200_000
/** Filters one tag may chain, and characters all filters of one side may read. */
const MAX_FILTERS = 5
const MAX_FILTER_WORK = 2_000_000
/** Sounds, and pictures, one side may have. */
export const MAX_SOUNDS = 10
export const MAX_PICTURES = 10

/** A card that cannot be drawn, with a message written for the screen. */
export class CardError extends Error {}

export interface Side {
  html: string
  /** Media names of its sounds, each once, in order. */
  sounds: string[]
}

export interface Filled {
  question: Side
  answer: Side
  /** What was asked for and is not supported yet. */
  unsupported: string[]
}

// "base[reading]", with the space that only separates it from the text before.
// A match starts only where a run of ordinary characters starts, and neither
// part can hold a bracket, so hostile text cannot make the search slow.
const FURIGANA = / ?(?<![^ >[\]])([^ >[\]]+)\[([^[\]]+)\]/g
const SOUND = /\[sound:([^[\]]+)\]/g

function readings(text: string, show: (base: string, reading: string) => string): string {
  return text.replaceAll('&nbsp;', ' ').replace(FURIGANA, (whole, base: string, reading: string) =>
    // "[sound:...]" has the same shape and is not a reading.
    reading.startsWith('sound:') ? whole : show(base, reading),
  )
}

const FILTERS = new Map<string, (text: string) => string>([
  ['furigana', (text) => readings(text, (base, reading) => `<ruby><rb>${base}</rb><rt>${reading}</rt></ruby>`)],
  ['kana', (text) => readings(text, (_, reading) => reading)],
])

export function fillCard(
  template: { question: string; answer: string },
  fieldNames: string[],
  values: string[],
): Filled {
  const fields = new Map(fieldNames.map((name, index) => [name, values[index] ?? '']))
  const unsupported = new Set<string>()

  function fill(source: string, frontSide: string | undefined): string {
    let length = 0
    let work = 0
    const counted = (part: string) => {
      length += part.length
      if (length > MAX_SIDE_LENGTH) throw new CardError('This card is too large to show.')
      return part
    }
    // Split around "{{...}}": the odd pieces are what stood between the braces.
    return source
      .split(/\{\{([^{}]*)\}\}/)
      .map((piece, index) => {
        if (index % 2 === 0) return counted(piece)
        const tag = piece.trim()
        if (tag === 'FrontSide' && frontSide !== undefined) return counted(frontSide)
        if (/^[#^/]/.test(tag)) {
          unsupported.add('conditional sections')
          return ''
        }
        const filters = tag.split(':')
        const name = filters.pop()!.trim()
        if (filters.length > MAX_FILTERS) throw new CardError('This card has too many filters to show.')
        let value = fields.get(name)
        if (value === undefined) {
          unsupported.add(`{{${tag}}}`)
          return ''
        }
        // Too long a field is refused before any work is done on it.
        if (value.length > MAX_SIDE_LENGTH) counted(value)
        // The filter nearest the field name works first.
        for (const filter of filters.reverse()) {
          const apply = FILTERS.get(filter.trim())
          if (!apply) {
            // The field's text is still shown.
            unsupported.add(`the "${filter.trim()}" filter`)
            continue
          }
          work += value.length
          if (work > MAX_FILTER_WORK) throw new CardError('This card needs too much work to show.')
          value = apply(value)
          if (value.length > MAX_SIDE_LENGTH) throw new CardError('This card is too large to show.')
        }
        return counted(value)
      })
      .join('')
  }

  /** Takes the sound markers out of a side and lists them. */
  function side(filled: string): Side {
    const sounds = new Set<string>()
    const html = filled.replace(SOUND, (_, name: string) => {
      sounds.add(name)
      return ''
    })
    if (sounds.size > MAX_SOUNDS) throw new CardError('This card has too many sounds to show.')
    return { html, sounds: [...sounds] }
  }

  const front = fill(template.question, undefined)
  return { question: side(front), answer: side(fill(template.answer, front)), unsupported: [...unsupported] }
}

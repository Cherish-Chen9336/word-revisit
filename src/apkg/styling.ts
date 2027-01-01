// A deck may build whole fonts into its styling, which can be millions of
// characters. The styling is kept as stored; this is what is handed to the
// screen. A card never uses built-in fonts (the style filter drops addresses),
// so taking them out of very large styling changes nothing that is shown.

/** The most styling the card drawer is given. */
const SHOWN_STYLING_LENGTH = 100_000

export function drawableCss(css: string): { css: string; dropped?: 'fonts' | 'all' } {
  if (css.length <= SHOWN_STYLING_LENGTH) return { css }
  let kept: string
  try {
    kept = withoutFonts(css)
  } catch (error) {
    // Styling is decoration: failing to read it must not fail the deck.
    console.error(error)
    return { css: '', dropped: 'all' }
  }
  return kept.length <= SHOWN_STYLING_LENGTH ? { css: kept, dropped: 'fonts' } : { css: '', dropped: 'all' }
}

/** The places where something starts or ends that matters here. Everything else is passed over. */
const MARKS = /\/\*|["'\\(){}[\];]|(?<![-\w])url\(|@font-face(?![-\w\\])/gi
/** Runs of ordinary characters, by what would stop them. Each is one class, repeated: no group to nest. */
const ORDINARY = { '"': /[^"\\\n\r\f]*/y, "'": /[^'\\\n\r\f]*/y, ')': /[^)\\]*/y }

/**
 * Where a quoted string, or an address without quotes, ends: "at" is just inside
 * it. An escape takes the next character with it. A string left open ends where
 * its line does. A loop rather than one pattern, which runs out of stack on
 * millions of characters.
 */
function endOf(css: string, closer: '"' | "'" | ')', at: number): number {
  const ordinary = ORDINARY[closer]
  for (;;) {
    ordinary.lastIndex = at
    ordinary.exec(css)
    at = ordinary.lastIndex
    if (css[at] !== '\\') return css[at] === closer ? at + 1 : at
    // A line end written as two characters is one.
    at += css[at + 1] === '\r' && css[at + 2] === '\n' ? 3 : 2
    if (at >= css.length) return css.length
  }
}
const QUOTE_NEXT = /\s*["']/y
const OPENS: Record<string, string> = { '(': ')', '[': ']', '{': '}' }

/**
 * The styling without its "@font-face" rules. Read the way a browser splits it
 * up, so that those words inside a comment or a quoted string are left alone and
 * a bracket there ends nothing. One pass from start to end.
 */
function withoutFonts(css: string): string {
  let kept = ''
  /** Where the part not yet copied starts. */
  let from = 0
  /** The closing brackets that are still to come. */
  const open: string[] = []
  /** How many of those are round or square. Inside them a "{", "}" or ";" neither starts nor ends a rule. */
  let brackets = 0
  /**
   * What has been read of the rule being written: nothing yet, so that a new one
   * may start here; one that begins with "@", which a ";" ends; or another, which
   * only a "{...}" ends, whatever ";" or stray "}" it holds.
   */
  let statement: 'at' | 'other' | undefined
  /** While inside a font rule: how deep it started. */
  let font: number | undefined
  let end = 0

  const leaveOut = (until: number) => {
    from = until
    font = undefined
    statement = undefined
  }

  MARKS.lastIndex = 0
  for (let found = MARKS.exec(css); found; found = MARKS.exec(css)) {
    const mark = found[0]
    const at = found.index
    const gap = css.slice(end, at).trimStart()
    if (gap) statement ??= gap[0] === '@' ? 'at' : 'other'
    end = at + mark.length

    if (mark === '/*') {
      const close = css.indexOf('*/', end)
      end = close < 0 ? css.length : close + 2
    } else if (mark === '"' || mark === "'") {
      end = endOf(css, mark, end)
      statement ??= 'other'
    } else if (mark === '\\') {
      end++
      statement ??= 'other'
    } else if (mark.length === 4) {
      // "url(": with quotes it is an ordinary bracket around a string.
      QUOTE_NEXT.lastIndex = end
      if (QUOTE_NEXT.test(css)) {
        open.push(')')
        brackets++
      } else end = endOf(css, ')', end)
      statement ??= 'other'
    } else if (mark === ';') {
      if (open.length === font) leaveOut(end)
      else if (brackets === 0) statement = statement === 'at' ? undefined : 'other'
    } else if (mark === '{') {
      open.push('}')
      if (brackets === 0) statement = undefined
    } else if (mark in OPENS) {
      open.push(OPENS[mark])
      brackets++
      statement ??= 'other'
    } else if (mark === '}' && open.at(-1) === '}') {
      // A "}" that closes the block around an unfinished font rule is not part of it.
      if (open.length === font) leaveOut(at)
      open.pop()
      if (open.length === font) leaveOut(end)
      if (brackets === 0) statement = undefined
    } else if (mark === ')' || mark === ']' || mark === '}') {
      if (mark !== '}' && open.at(-1) === mark) {
        open.pop()
        brackets--
      }
      statement ??= 'other'
    } else if (font === undefined && statement === undefined && brackets === 0) {
      kept += css.slice(from, at)
      font = open.length
      statement = 'at'
    } else statement ??= 'at'
    MARKS.lastIndex = end
  }
  // A font rule that never ends takes the rest with it, as it would in a browser.
  return font === undefined ? kept + css.slice(from) : kept
}

// Anki writes a starting style into every new note type, so a deck whose styling
// is only that, or empty, has no design of its own. Everything else is the
// deck's design. The match is strict: the whole list of rules, as the browser
// parsed it, has to equal one of the lists below.

// The reference texts are Anki's own starting styles. The ".card" rule with
// "line-height" and the cloze rules are those of anki 26.11 (the version
// tools/make-fixtures.py uses; its test decks carry the ".card" rule, and its
// stock Cloze note type the cloze rules). The rule without "line-height" is as
// a downloaded deck made by an earlier Anki carries it. A starting style from
// another version that differs from these counts as the deck's own design.
const CARD =
  'font-family: arial; font-size: 20px; text-align: center; color: black; background-color: white'
const CLOZE = '.cloze { font-weight: bold; color: blue } .nightMode .cloze { color: lightblue }'

export const STARTING_STYLES = ['', `.card { ${CARD} }`, `.card { ${CARD}; line-height: 1.5 }`].flatMap((card) => [
  card,
  `${card} ${CLOZE}`,
])

/** What is read of a parsed rule. Only an ordinary style rule has the first two. */
export interface ParsedRule {
  selectorText?: string
  style?: ArrayLike<string> & {
    getPropertyValue(property: string): string
    getPropertyPriority(property: string): string
  }
  cssRules?: ArrayLike<unknown>
}

/**
 * The rules as one text that can be compared: selectors in order, each with its
 * properties, values and "!important" marks. Undefined if any rule is of another
 * kind ("@media" for one) or holds rules of its own.
 */
export function ruleList(rules: ArrayLike<ParsedRule>): string | undefined {
  const list = []
  for (const { selectorText, style, cssRules } of Array.from(rules)) {
    if (selectorText === undefined || !style || cssRules?.length) return undefined
    const declarations = Array.from(style)
      .sort()
      .map((property) => [property, style.getPropertyValue(property), style.getPropertyPriority(property)])
    list.push([selectorText, declarations])
  }
  return JSON.stringify(list)
}

let references: Set<string | undefined> | undefined

/** Whether a parsed style sheet is no more than a starting style. */
export function isStartingStyle(sheet: CSSStyleSheet): boolean {
  // Parsed by the same browser, so that spacing and spelling cannot matter.
  references ??= new Set(
    STARTING_STYLES.map((text) => {
      const reference = new CSSStyleSheet()
      reference.replaceSync(text)
      return ruleList(reference.cssRules as ArrayLike<ParsedRule>)
    }),
  )
  const found = ruleList(sheet.cssRules as ArrayLike<ParsedRule>)
  return found !== undefined && references.has(found)
}

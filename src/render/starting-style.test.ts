// The comparison itself. What the browser makes of real styling is covered by
// the browser tests, which have a parser; these rules are built by hand.
import { describe, expect, it } from 'vitest'
import { HEADLINE_LENGTH, isHeadlineText } from './plain-card'
import { type ParsedRule, ruleList, STARTING_STYLES } from './starting-style'

function rule(selectorText: string, declarations: Record<string, string>, important: string[] = []): ParsedRule {
  const style = Object.assign(Object.keys(declarations), {
    getPropertyValue: (property: string) => declarations[property],
    getPropertyPriority: (property: string) => (important.includes(property) ? 'important' : ''),
  })
  return { selectorText, style }
}

const card = { 'font-size': '20px', color: 'black' }

describe('comparing deck styling with a starting style', () => {
  const reference = ruleList([rule('.card', card)])

  it('does not mind the order of the declarations in a rule', () => {
    expect(ruleList([rule('.card', { color: 'black', 'font-size': '20px' })])).toBe(reference)
  })

  it.each([
    ['a changed value', [rule('.card', { ...card, 'font-size': '21px' })]],
    ['an "!important" mark', [rule('.card', card, ['color'])]],
    ['one more property', [rule('.card', { ...card, margin: '0' })]],
    ['one property fewer', [rule('.card', { color: 'black' })]],
    ['another selector', [rule('.Card', card)]],
    ['one more rule', [rule('.card', card), rule('.expr', { color: 'red' })]],
    ['the same rule twice', [rule('.card', card), rule('.card', card)]],
  ])('tells apart %s', (_, rules) => expect(ruleList(rules)).not.toBe(reference))

  it('refuses a rule of another kind, or with rules inside it', () => {
    expect(ruleList([{ cssRules: [rule('.card', card)] }])).toBeUndefined()
    expect(ruleList([{ ...rule('.card', card), cssRules: [rule('b', card)] }])).toBeUndefined()
  })

  it('knows empty styling, and each starting rule with and without the cloze rules', () => {
    expect(STARTING_STYLES).toHaveLength(6)
    expect(STARTING_STYLES[0]).toBe('')
    expect(STARTING_STYLES.filter((text) => text.includes('.cloze'))).toHaveLength(3)
    expect(STARTING_STYLES.filter((text) => text.includes('line-height: 1.5'))).toHaveLength(2)
  })
})

describe('a question short enough for a headline', () => {
  it('has 1 to 40 characters as a reader counts them', () => {
    expect(HEADLINE_LENGTH).toBe(40)
    expect(isHeadlineText('')).toBe(false)
    expect(isHeadlineText('a')).toBe(true)
    expect(isHeadlineText('a'.repeat(40))).toBe(true)
    expect(isHeadlineText('a'.repeat(41))).toBe(false)
    // One character each, however many code units they take.
    expect(isHeadlineText('👨‍👩‍👧'.repeat(40))).toBe(true)
    expect(isHeadlineText('が'.normalize('NFD').repeat(40))).toBe(true)
  })
})

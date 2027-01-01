// Deck styling is untrusted. The browser's own parser reads it (so the filter
// and the browser cannot disagree about what it says), then everything that is
// not allowed is taken out of the parsed result, which is what gets used.
import { allowedDeclaration, allowedSelector } from './style-rules'

const MAX_DEPTH = 4

/** Rewrites a style rule or style attribute to hold allowed declarations only. */
export function cleanDeclarations(style: CSSStyleDeclaration): boolean {
  const kept: [string, string, string][] = []
  let dropped = false
  for (const property of Array.from(style)) {
    const value = style.getPropertyValue(property)
    if (allowedDeclaration(property, value)) kept.push([property, value, style.getPropertyPriority(property)])
    else dropped = true
  }
  style.cssText = ''
  for (const declaration of kept) style.setProperty(...declaration)
  return dropped
}

function cleanRules(owner: CSSStyleSheet | CSSGroupingRule, depth: number): boolean {
  let dropped = false
  for (let index = owner.cssRules.length - 1; index >= 0; index--) {
    const rule = owner.cssRules[index]
    if (rule instanceof CSSStyleRule && allowedSelector(rule.selectorText)) {
      if (cleanDeclarations(rule.style)) dropped = true
      // Rules nested inside a rule are not supported.
      while (rule.cssRules?.length) {
        // The last one first: taking the first moves all the others up each time.
        rule.deleteRule(rule.cssRules.length - 1)
        dropped = true
      }
    } else if (rule instanceof CSSMediaRule && depth < MAX_DEPTH) {
      if (cleanRules(rule, depth + 1)) dropped = true
    } else {
      owner.deleteRule(index)
      dropped = true
    }
  }
  return dropped
}

/** The deck's styling as a style sheet that is safe to use inside the card. */
export function filterStyle(css: string): { sheet: CSSStyleSheet; dropped: boolean } {
  const sheet = new CSSStyleSheet()
  // Ignores "@import" by itself, so that one is looked for in the text.
  sheet.replaceSync(css)
  const dropped = cleanRules(sheet, 0)
  return { sheet, dropped: dropped || /@import/i.test(css) }
}

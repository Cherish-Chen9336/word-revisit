// What deck styling may say. Everything not listed here is dropped.

/**
 * Properties that change how something looks inside its own box. Nothing that
 * places content elsewhere ("position", "z-index", "transform"), and no custom
 * properties, which can smuggle an address into another property.
 */
const PROPERTY =
  /^(color|background-(color|image|position(-[xy])?|size|repeat|origin|clip|attachment)|font(-[a-z-]+)?|text-[a-z-]+|line-height|line-break|letter-spacing|word-(spacing|break)|white-space(-collapse)?|overflow-wrap|writing-mode|direction|unicode-bidi|vertical-align|ruby-(position|align)|margin(-[a-z-]+)?|padding(-[a-z-]+)?|border(-[a-z-]+)?|(max-|min-)?(width|height)|box-sizing|box-shadow|display|visibility|opacity|float|clear|flex(-[a-z]+)?|justify-[a-z]+|align-[a-z]+|order|gap|row-gap|column-gap|grid(-[a-z-]+)?|list-style(-[a-z]+)?|table-layout|caption-side|content)$/

/** Functions that only calculate. "url()" and every other way to name a file are not among them. */
const FUNCTIONS = new Set(
  (
    'rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark calc min max clamp repeat minmax fit-content ' +
    'linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient'
  ).split(' '),
)

export function allowedDeclaration(property: string, value: string): boolean {
  if (!PROPERTY.test(property) || value === '') return false
  // Quoted text is only text, as long as it is not handed to a function (checked below).
  // A text that never closes is taken to its end in one step, and refused.
  let open = false
  const bare = value.replace(/(["'])(?:(?!\1)[^\\\n]|\\.)*(\1)?/g, (_, _quote, closing) => {
    if (!closing) open = true
    return '""'
  })
  // A backslash or a stray quote outside quoted text could hide a function's name.
  if (open || bare.includes('\\')) return false
  // A name is only read from where a word starts, so a long word is read once.
  return [...bare.matchAll(/(?<![^\s(),/])([^\s(),/]*)\(/g)].every(([, name]) => name === '' || FUNCTIONS.has(name.toLowerCase()))
}

/** Selectors that reach out of the sealed area to the box around it. */
export const allowedSelector = (selector: string) => !/:host|::slotted|::part|::view-transition/i.test(selector)

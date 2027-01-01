// Taking built-in fonts out of very large styling must never take anything else.
import { describe, expect, it, vi } from 'vitest'
import { drawableCss } from './styling'

/** A real font, large enough that the styling has to be cut down. */
const font = `@font-face { font-family: wr; src: url(data:font/woff2;base64,${'A'.repeat(120_000)}) }`
const rule = '.card { color: red }'
const without = (css: string) => drawableCss(css)

describe('very large styling', () => {
  it.each([
    ['in a comment', `/* the @font-face below */\n${rule}`],
    ['in a comment before a block', `/* @font-face { */\n${rule}`],
    ['in double quotes', `.a::after { content: "@font-face {" }\n${rule}`],
    ['in single quotes, after an escaped one', `.a::after { content: 'it\\'s @font-face' }\n${rule}`],
    ['in an attribute selector', `[title="@font-face"] { color: blue }\n${rule}`],
    ['after an escaped quote', `.a\\" { color: blue }\n/* @font-face */\n${rule}`],
    ['after an address that looks like a comment', `.a { background: url(x/*y) } .b::after { content: "*/ @font-face {" }\n${rule}`],
    ['in a comment that never ends', `${rule}\n/* @font-face {`],
    ['in a string that never ends', `${rule}\n.a::after { content: "@font-face {`],
    ['after a string cut off by the line end', `.a { content: "oops\n}\n/* @font-face { */\n${rule}`],
    ['as a part of a selector', `.a @font-face { color: blue }\n${rule}`],
    ['as the start of a longer word', `@font-face-like { color: blue }\n${rule}`],
  ])('keeps text with "@font-face" %s', (_, rest) => {
    expect(without(`${font}${rest}`)).toEqual({ css: rest, dropped: 'fonts' })
  })

  it.each([
    ['braces in its strings', `@font-face { font-family: "a}b{"; src: url("x}y") }`],
    ['braces in its comment', '@font-face { /* } */ font-family: a }'],
    ['a quote in its comment', "@font-face { /* it's */ font-family: a }"],
    ['a brace in an unquoted address', '@font-face { src: url(a}b) }'],
    ['a string cut off by the line end', '@font-face { font-family: "a}\n }'],
    ['capital letters and a comment first', '@FONT-FACE /* { */ { font-family: a }'],
  ])('removes the whole of a font block with %s, and no more', (_, block) => {
    expect(without(`${rule}\n${font}${block}\n${rule}`)).toEqual({ css: `${rule}\n\n${rule}`, dropped: 'fonts' })
  })

  it('removes a font inside another block, and keeps that block closed', () => {
    const css = `@media screen { ${font} ${rule} } @media print { @font-face { font-family: a } }${rule}`
    expect(without(css).css).toBe(`@media screen {  ${rule} } @media print {  }${rule}`)
  })

  it.each([
    ['block', '@font-face { font-family: a'],
    ['string in it', '@font-face { font-family: "a }'],
    ['comment in it', '@font-face { /* }'],
  ])('drops only the rest when a font %s never ends', (_, block) => {
    expect(without(`${rule}\n${font}\n${block}`).css).toBe(`${rule}\n\n`)
  })

  // To a browser a stray ";" or "}" begins a rule that runs to the end of the next
  // "{...}". Taking the font rule out would move that end on to the rule after it.
  it.each([
    ['after a block and a ";"', '.x { top: 0 };'],
    ['after a word and a ";"', 'a;'],
    ['after a ";" alone', ';'],
    ['after a "}" that closes nothing', '}'],
    ['after a block and a stray "}"', '.x { top: 0 } }'],
    ['after a stray ")" and ";"', ');'],
    ['after braces inside round brackets', '({} @x) @charset "c";'],
    ['after braces inside square brackets', '[ {} @x ];'],
  ])('keeps a font rule that stands %s', (_, before) => {
    const css = `${before} @font-face { font-family: stray } ${rule}`
    expect(without(`${font}\n${css}`)).toEqual({ css: `\n${css}`, dropped: 'fonts' })
  })

  it.each([
    '@charset "utf-8";',
    '@import url(a.css) screen;',
    '@namespace svg url(x);',
    '.x { a: b; c: d }',
    '@media screen { .x { top: 0 } }',
  ])('still removes a font rule after %s', (before) => {
    expect(without(`${before} ${font}${rule}`).css).toBe(`${before} ${rule}`)
  })

  const MILLIONS = 20_000_000
  it.each([
    ['a quoted string', () => `"${'a'.repeat(MILLIONS)}"`],
    ['a single-quoted string of escapes', () => `'${'\\a'.repeat(MILLIONS / 2)}'`],
    ['a quoted address', () => `url("${'a'.repeat(MILLIONS)}")`],
    ['an unquoted address', () => `url(${'a'.repeat(MILLIONS)})`],
    ['an unquoted address of escapes', () => `url(${'\\)'.repeat(MILLIONS / 2)})`],
  ])('reads %s of 20 million characters', (_, value) => {
    const css = `@font-face { src: ${value()} }${rule}`
    expect(without(css)).toEqual({ css: rule, dropped: 'fonts' })
  })

  it('leaves the styling out, and does not throw, if reading it fails', () => {
    const css = `${font}${rule}`
    const slice = String.prototype.slice
    const spy = vi.spyOn(String.prototype, 'slice').mockImplementation(function (this: string, from, to) {
      if (this.length === css.length) throw new RangeError('Maximum call stack size exceeded')
      return slice.call(this, from, to)
    })
    let result: ReturnType<typeof drawableCss>
    try {
      result = drawableCss(css)
    } finally {
      spy.mockRestore()
    }
    expect(result).toEqual({ css: '', dropped: 'all' })
  })

  it.each(['/*', '"', "'\n", 'url(', '\\', '{', '@font-face;', '/**/'])('stays linear over many of %j', (piece) => {
    const start = performance.now()
    drawableCss(piece.repeat(300_000))
    expect(performance.now() - start).toBeLessThan(1500)
  })
})

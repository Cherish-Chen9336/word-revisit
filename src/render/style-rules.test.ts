import { describe, expect, it } from 'vitest'
import { allowedDeclaration, allowedSelector } from './style-rules'

describe('deck styling', () => {
  it.each([
    ['font-size', '28px'],
    ['background-color', 'rgb(1, 2, 3)'],
    ['width', 'calc((100% - 2px) * 0.5)'],
    ['font-family', '"url( \\" quoted", serif'],
    ['background-image', 'linear-gradient(red, blue)'],
  ])('keeps %s: %s', (property, value) => expect(allowedDeclaration(property, value)).toBe(true))

  it.each([
    ['background-image', 'url("https://example.invalid/b.png")'],
    ['background-image', 'URL(x)'],
    ['background-image', 'image-set("a.png" 1x)'],
    ['background-image', '\\75rl(x)'],
    ['background-image', 'var(--u)'],
    ['background-image', 'linear-gradient(red, blue), url(x)'],
    ['content', '"a" url(x) "b"'],
    ['width', 'attr(data-x)'],
    ['position', 'fixed'],
    ['z-index', '9'],
    ['transform', 'scale(9)'],
    ['--u', 'red'],
    ['cursor', 'pointer'],
    ['color', ''],
  ])('drops %s: %s', (property, value) => expect(allowedDeclaration(property, value)).toBe(false))

  it('reads a very long value once, not again from every letter', () => {
    const started = Date.now()
    expect(allowedDeclaration('font-family', 'a'.repeat(95_000))).toBe(true)
    expect(allowedDeclaration('font-family', `"${'a\\"'.repeat(30_000)}`)).toBe(false)
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('drops selectors that reach outside the card', () => {
    expect([':host', ':host(div) p', '::slotted(a)', '.a::part(b)'].filter(allowedSelector)).toEqual([])
    expect(['.card', 'button', 'ruby rt'].filter(allowedSelector)).toHaveLength(3)
  })
})

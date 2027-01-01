import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bundledPackages, checkLicenses, directDependencyProblems, lockPathOf } from './check-licenses.mjs'

const lockWith = (packages) => ({ packages: { '': { dependencies: { direct: '1.0.0' } }, ...packages } })
const single = (license) => lockWith({ 'node_modules/direct': { version: '1.0.0', license } })
const rejectedNames = (lock) => checkLicenses(lock).rejected.map((item) => item.name)

describe('license check', () => {
  it('rejects GPL-3.0 and names the library', () => {
    expect(checkLicenses(single('GPL-3.0')).rejected).toEqual([
      { name: 'direct', version: '1.0.0', license: 'GPL-3.0' },
    ])
  })

  it('rejects a library with no license', () => {
    expect(rejectedNames(single(undefined))).toEqual(['direct'])
  })

  it('passes (MPL-2.0 OR Apache-2.0), one side being allowed', () => {
    expect(rejectedNames(single('(MPL-2.0 OR Apache-2.0)'))).toEqual([])
  })

  it('passes MIT', () => {
    expect(rejectedNames(single('MIT'))).toEqual([])
  })

  it('rejects a forbidden license on a library brought in by another library', () => {
    const lock = lockWith({
      'node_modules/direct': { version: '1.0.0', license: 'MIT', dependencies: { hidden: '2.0.0' } },
      'node_modules/direct/node_modules/hidden': { version: '2.0.0', license: 'AGPL-3.0' },
    })
    expect(rejectedNames(lock)).toEqual(['hidden'])
  })

  it('requires both sides of AND, and rejects text it cannot read', () => {
    expect(rejectedNames(single('MIT AND GPL-3.0'))).toEqual(['direct'])
    expect(rejectedNames(single('SEE LICENSE IN LICENSE'))).toEqual(['direct'])
    expect(rejectedNames(single('(MIT'))).toEqual(['direct'])
  })

  it('ignores development-only tools, which are not shipped', () => {
    const lock = lockWith({ 'node_modules/tool': { version: '1.0.0', license: 'GPL-3.0', dev: true } })
    expect(checkLicenses(lock).checked).toEqual([])
  })

  it("believes the installed library's own package.json over the lock file", () => {
    const read = () => ({ license: 'GPL-3.0' })
    expect(checkLicenses(single('MIT'), read).rejected).toHaveLength(1)
  })

  it('rejects MIT OR nonsense: a malformed expression is not rescued by its good side', () => {
    expect(rejectedNames(single('MIT OR nonsense'))).toEqual(['direct'])
  })

  it('checks a development dependency that ends up in the production bundle', () => {
    const lock = lockWith({ 'node_modules/tool': { version: '1.0.0', license: 'GPL-3.0', dev: true } })
    const read = () => ({ version: '1.0.0', license: 'GPL-3.0' })
    const { rejected } = checkLicenses(lock, read, ['node_modules/tool'])
    expect(rejected.map((item) => item.name)).toEqual(['tool'])
  })

  it('needs the installed library, at the locked version, for everything in the build', () => {
    const rejectedWith = (manifest) =>
      checkLicenses(single('MIT'), () => manifest, ['node_modules/direct']).rejected.length
    expect(rejectedWith({ version: '1.0.0', license: 'MIT' })).toBe(0)
    expect(rejectedWith(undefined)).toBe(1)
    expect(rejectedWith({ version: '2.0.0', license: 'MIT' })).toBe(1)
    expect(rejectedWith({ version: '1.0.0' })).toBe(1)
  })
})

describe('direct dependencies', () => {
  const manifest = { dependencies: { direct: '1.0.0' } }
  const installed = () => ({ version: '1.0.0' })

  it('are satisfied by their own root entry at their own version', () => {
    const lock = lockWith({ 'node_modules/direct': { version: '1.0.0' } })
    expect(directDependencyProblems(manifest, lock, installed)).toEqual([])
  })

  it('are not satisfied by a nested copy with the same name', () => {
    const lock = lockWith({ 'node_modules/other/node_modules/direct': { version: '1.0.0' } })
    expect(directDependencyProblems(manifest, lock, installed)).toHaveLength(1)
  })

  it('are not satisfied by another version, locked or installed', () => {
    const stale = lockWith({ 'node_modules/direct': { version: '0.9.0' } })
    expect(directDependencyProblems(manifest, stale, installed)).toHaveLength(1)
    const lock = lockWith({ 'node_modules/direct': { version: '1.0.0' } })
    expect(directDependencyProblems(manifest, lock, () => ({ version: '0.9.0' }))).toHaveLength(1)
  })
})

describe('libraries in the production build', () => {
  it('are named by the innermost library folder', () => {
    expect(lockPathOf('\0/app/node_modules/a/node_modules/@s/b/x.js?commonjs', '/app')).toBe(
      'node_modules/a/node_modules/@s/b',
    )
    expect(lockPathOf('/app/src/main.tsx', '/app')).toBeUndefined()
  })

  it('are found even when they are only development dependencies', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'wr-bundle-')))
    const write = (path, text) => {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    try {
      write('index.html', '<script type="module" src="/main.js"></script>')
      write('main.js', "import { word } from 'devlib'\nimport 'styles/a.css'\ndocument.title = word")
      write('node_modules/devlib/package.json', '{"name":"devlib","type":"module","exports":"./index.js"}')
      write('node_modules/devlib/index.js', "export const word = 'x'")
      write('node_modules/styles/package.json', '{"name":"styles"}')
      write('node_modules/styles/a.css', "@import 'inner/b.css';\nbody { src: url('../font/f.woff2') }")
      write('node_modules/inner/package.json', '{"name":"inner"}')
      write('node_modules/inner/b.css', 'p { color: blue }')
      write('node_modules/font/f.woff2', 'x'.repeat(100))
      expect(await bundledPackages(root)).toEqual([
        'node_modules/devlib',
        'node_modules/font',
        'node_modules/inner',
        'node_modules/styles',
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each([
    ['quoted ?inline', "body { src: url('dep/f.woff2?inline') }"],
    ['unquoted ?inline=1', 'body { src: url(dep/f.woff2?inline=1) }'],
    ['a picture', 'body { background: url("dep/p.png?inline") }'],
    ['in an imported stylesheet', "@import './more.css';"],
  ])('fail the check when a stylesheet embeds a library file as data: (%s)', async (_name, css) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'wr-inline-')))
    const write = (path, text) => {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    try {
      write('index.html', '<script type="module" src="/main.js"></script>')
      write('main.js', "import './app.css'")
      write('app.css', css)
      write('more.css', "p { src: url('dep/f.woff2?inline') }")
      write('node_modules/dep/package.json', '{"name":"dep"}')
      write('node_modules/dep/f.woff2', 'x'.repeat(100))
      write('node_modules/dep/p.png', 'x'.repeat(100))
      await expect(bundledPackages(root)).rejects.toThrow('embeds a file as "data:"')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  const picture = '/node_modules/dep/p.png?inline'
  const emitting = `export default { plugins: [{ name: 'emit', generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'extra.txt', source: '"data:image/png;base64,eHg="' })
  } }] }`

  it.each([
    ['an img', { html: `<img src="${picture}">` }],
    ['an icon link', { html: `<link rel="icon" href="${picture}">` }],
    ['a style block', { html: `<style>body { background: url('${picture}') }</style>` }],
    ['a style attribute', { html: `<p style="background: url('${picture}')">x</p>` }],
    ['the second srcset entry', { html: `<img srcset="/own.png 1x, ${picture} 2x">` }],
    ['a file a plugin emits', { config: emitting }],
  ])('fail the check when a file is embedded through %s', async (_name, { html = '', config }) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'wr-inline-')))
    const write = (path, text) => {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    try {
      write('index.html', `${html}<script type="module" src="/main.js"></script>`)
      write('main.js', "document.title = 'x'")
      write('own.png', 'x'.repeat(100))
      write('node_modules/dep/package.json', '{"name":"dep"}')
      write('node_modules/dep/p.png', 'x'.repeat(100))
      if (config) write('vite.config.ts', config)
      await expect(bundledPackages(root)).rejects.toThrow('embeds a file as "data:"')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

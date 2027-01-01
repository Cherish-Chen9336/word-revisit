// Each of these libraries may be used by its own folders only (CLAUDE.md, "How
// the code is divided"). This reads every source file and checks who imports what.
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseSync } from 'vite'
import { describe, expect, it } from 'vitest'

const OWNERS: Record<string, string[]> = {
  fzstd: ['apkg'],
  '@sqlite.org/sqlite-wasm': ['apkg'],
  fflate: ['apkg', 'backup'],
  dompurify: ['render'],
  'ts-fsrs': ['scheduler'],
  idb: ['store'],
}

const libraryOf = (specifier: string) =>
  Object.keys(OWNERS).find((name) => `/${specifier}/`.replace('/node_modules/', '/\0').match(`(^/|\0)${name}[/?]`))

interface Node {
  type?: string
  [key: string]: unknown
}

/** Whether a child of this node is a label or a type, not a use of a value. */
const isNotAUse = (node: Node, key: string) =>
  ['typeAnnotation', 'typeArguments', 'typeParameters', 'returnType', 'exported'].includes(key) ||
  (key === 'property' && node.type === 'MemberExpression' && !node.computed) ||
  (key === 'key' && !node.computed)

/**
 * What is wrong with one file; path is relative to src/. A folder that owns a
 * library may only call it or construct from it. Any other mention of what it
 * imported (returning, storing or exporting it) could carry it out of the folder,
 * and so could an object made from it that is returned or exported. (What a
 * plain call returns is data and may be returned; exported as it is, it may not.)
 */
function problems(path: string, code: string): string[] {
  const folder = path.split('/')[0]
  const found: string[] = []
  const imported = new Set<string>()
  const mentioned: string[] = []
  // Names given to objects made from the library, and what is handed out.
  const made = new Set<string>()
  const handedOut: { node: Node; exported: boolean }[] = []

  const check = (source: unknown, passedOn: boolean) => {
    const specifier = (source as Node | null | undefined)?.value
    // An address worked out while running cannot be checked, so it is not allowed.
    if (typeof specifier !== 'string') return found.push(`${path}: import of a computed address`)
    const library = libraryOf(specifier)
    if (!library) return
    if (!OWNERS[library].includes(folder)) found.push(`${path}: uses ${library}`)
    else if (passedOn) found.push(`${path}: passes on ${library}`)
  }

  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit)
    if (!value || typeof value !== 'object') return
    const node = value as Node
    const { type, source } = node
    if (type === 'TSImportEqualsDeclaration') {
      const reference = node.moduleReference as Node
      if (reference.type !== 'TSExternalModuleReference') return
      const exported = code.slice(0, node.start as number).trimEnd().endsWith('export')
      check(reference.expression, exported)
      const specifier = (reference.expression as { value: string }).value
      if (libraryOf(specifier)) imported.add((node.id as { name: string }).name)
      return
    }
    if (type === 'VariableDeclarator' && (node.init as Node | null)?.type === 'NewExpression') {
      if (imported.has(((node.init as Node).callee as Node).name as string)) made.add((node.id as Node).name as string)
    }
    const out = (child: unknown, exported = false) => {
      if (child) handedOut.push({ node: child as Node, exported })
    }
    if (type === 'ReturnStatement') out(node.argument)
    if (type === 'ArrowFunctionExpression' && (node.body as Node).type !== 'BlockStatement') out(node.body)
    if (type === 'ExportDefaultDeclaration') out(node.declaration, true)
    if (type === 'ExportNamedDeclaration') {
      for (const item of (node.declaration as { declarations?: Node[] } | null)?.declarations ?? []) out(item.init, true)
      for (const item of node.specifiers as { local: Node }[]) out(item.local, true)
    }
    if (type === 'ImportDeclaration') {
      check(source, false)
      if (node.importKind === 'type' || !libraryOf((source as { value: string }).value)) return
      for (const s of node.specifiers as { importKind?: string; local: { name: string } }[]) {
        if (s.importKind !== 'type') imported.add(s.local.name)
      }
      return
    }
    if (type === 'TSTypeReference' || type === 'TSTypeQuery') return
    // Loading on demand hands over the whole library as a value.
    if (type === 'ImportExpression') check(source, true)
    if (type === 'TSImportType') check(source ?? node.argument, false)
    if (type === 'ExportAllDeclaration' || (type === 'ExportNamedDeclaration' && source)) return check(source, true)
    if (type === 'Identifier') mentioned.push(node.name as string)
    const callee = (type === 'CallExpression' || type === 'NewExpression') && (node.callee as Node)
    if (callee && callee.name === 'require') check((node.arguments as unknown[])[0], true)
    for (const [key, child] of Object.entries(node)) {
      // Calling or constructing is the one allowed use.
      if (key === 'callee' && callee && callee.type === 'Identifier') continue
      if (!isNotAUse(node, key)) visit(child)
    }
  }

  const result = parseSync(path, code)
  if (result.errors.length > 0) return [`${path}: could not be parsed`]
  visit(result.program)
  for (const name of mentioned) if (imported.has(name)) found.push(`${path}: passes on ${name}`)
  for (const { node, exported } of handedOut) {
    const call = node.type === 'NewExpression' || (exported && node.type === 'CallExpression')
    const callee = call && (node.callee as Node).name
    if (callee && imported.has(callee as string)) found.push(`${path}: passes on what ${callee} made`)
    if (node.type === 'Identifier' && made.has(node.name as string)) found.push(`${path}: passes on ${node.name}`)
  }
  return found
}

const src = fileURLToPath(new URL('.', import.meta.url))
const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((path) => /\.[cm]?[jt]sx?$/.test(path))

describe('library boundaries', () => {
  it('holds for every source file', () => {
    expect(files).toContain('apkg/read-deck.ts')
    expect(files.flatMap((path) => problems(path, readFileSync(`${src}/${path}`, 'utf8')))).toEqual([])
  })

  it.each([
    ['ui/a.ts', "import { unzipSync } from 'fflate'"],
    ['ui/a.ts', "import type { Database } from '@sqlite.org/sqlite-wasm'"],
    ['ui/a.ts', "const zstd = await import('fzstd')"],
    ['ui/a.ts', "const zstd = await import('fz' + 'std')"],
    ['ui/a.ts', "export * from 'fflate'"],
    ['ui/a.ts', "import x from '../../node_modules/fflate/esm/browser.js'"],
    ['main.tsx', "import sqlite from '@sqlite.org/sqlite-wasm/sqlite3.wasm?url'"],
    ['render/a.ts', "import { decompress } from 'fzstd'"],
    ['ui/a.ts', "import DOMPurify from 'dompurify'"],
    ['apkg/a.ts', "export { unzipSync } from 'fflate'"],
    ['apkg/a.ts', "import { unzipSync } from 'fflate'\nexport { unzipSync }"],
    ['apkg/a.ts', "import sqlite from '@sqlite.org/sqlite-wasm'\nexport default sqlite"],
    ['apkg/a.ts', "import { unzipSync } from 'fflate'\nexport const x = unzipSync"],
    ['apkg/a.ts', "import { unzipSync } from 'fflate'\nconst u = unzipSync\nexport { u }"],
    ['apkg/a.ts', "import { unzipSync as u } from 'fflate'\nexport { u as unzip }"],
    ['apkg/a.ts', "import { unzipSync } from 'fflate'\nexport const x = { unzip: unzipSync }"],
    ['apkg/a.ts', "import { unzipSync } from 'fflate'\nexport default { unzipSync }"],
    ['apkg/a.ts', "import { unzipSync } from 'fflate'\nexport const a = () => unzipSync"],
    ['apkg/a.ts', "import { unzipSync } from 'fflate'\nexport const a = unzipSync.bind(null)"],
    ['apkg/a.ts', "import * as zip from 'fflate'\nexport const a = () => zip"],
    ['apkg/a.ts', "export * as zip from 'fflate'"],
    ['apkg/a.ts', "export const load = () => import('fflate')"],
    ['ui/a.ts', "import z = require('fflate')"],
    ['ui/a.ts', "export import z = require('fflate')"],
    ['apkg/a.ts', "export import z = require('fflate')"],
    ['apkg/a.ts', "import z = require('fflate')\nexport = z"],
    ['apkg/a.ts', "export type Z = number\nexport * as z from 'fzstd'"],
    ['apkg/a.ts', "export { default } from 'dompurify'"],
    ['apkg/a.ts', "export { default as sqlite } from '@sqlite.org/sqlite-wasm'"],
    ['apkg/a.ts', "import { Inflate } from 'fflate'\nexport const a = new Inflate()"],
    ['apkg/a.ts', "import { Inflate } from 'fflate'\nexport default new Inflate()"],
    ['apkg/a.ts', "import { Inflate } from 'fflate'\nexport function a() { return new Inflate() }"],
    ['apkg/a.ts', "import { Inflate } from 'fflate'\nexport const a = () => new Inflate()"],
    ['apkg/a.ts', "import { Inflate } from 'fflate'\nconst i = new Inflate()\nexport { i }"],
    ['apkg/a.ts', "import { Inflate } from 'fflate'\nexport function a() { const i = new Inflate(); return i }"],
    ['apkg/a.ts', "import sqlite from '@sqlite.org/sqlite-wasm'\nexport const engine = sqlite()"],
  ])('catches, in %s: %s', (path, code) => {
    expect(problems(path, code)).not.toEqual([])
  })

  it('allows the owner folder to use its library', () => {
    const wrapper = "import { unzipSync } from 'fflate'\nexport const a = (d: Uint8Array) => Object.keys(unzipSync(d))"
    const types = "import type { Unzipped } from 'fflate'\nexport const b = (u: Unzipped) => ({ unzipSync: u }).unzipSync"
    expect(problems('apkg/a.ts', wrapper)).toEqual([])
    expect(problems('apkg/a.ts', types)).toEqual([])
  })
})

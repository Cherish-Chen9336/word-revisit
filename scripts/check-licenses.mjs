// Checks the license of every library the app ships with, including the
// libraries those bring with them. The shipped set is every entry of
// package-lock.json that is not marked as needed only for development, plus
// every library whose files go into the production build, however it is listed.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import parseExpression from 'spdx-expression-parse'

export const ALLOWED = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD'])

/** "A OR B" passes if one side passes; "A AND B" only if both do. Anything malformed fails. */
export function isAllowed(expression) {
  if (typeof expression !== 'string') return false
  const passes = (node) => {
    if (node.conjunction === 'or') return passes(node.left) || passes(node.right)
    if (node.conjunction === 'and') return passes(node.left) && passes(node.right)
    return !node.plus && !node.exception && ALLOWED.has(node.license)
  }
  try {
    // Throws on anything that is not a well-formed expression of known license names.
    return passes(parseExpression(expression))
  } catch {
    return false
  }
}

/** "node_modules/a/node_modules/b" for a file of library b, or undefined for the app's own files. */
export function lockPathOf(moduleId, root) {
  const file = moduleId.replaceAll('\0', '').split('?')[0]
  if (!file.includes('node_modules/')) return undefined
  return relative(root, file).match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]
}

// A "?inline" address in a page or stylesheet folds that file into the output,
// whatever the size limit says, and nothing then tells which library it came from.
const EMBEDDED_FILE =
  /(?<![\w$-])data:(?:(?:application|audio|font|image|message|model|multipart|text|video)\/[\w.+-]+)?(?:;[\w.=-]+)*[;,]/

/** Fails if any text file of the finished build holds an embedded file. */
function rejectEmbeddedFiles(outDir) {
  for (const name of readdirSync(outDir, { recursive: true })) {
    const path = join(outDir, name)
    if (!statSync(path).isFile()) continue
    const bytes = readFileSync(path)
    // A zero byte marks a file that is not text.
    if (!bytes.includes(0) && EMBEDDED_FILE.test(bytes.toString('utf8'))) {
      throw new Error(
        `${name} embeds a file as "data:", so its license cannot be checked. ` +
          'Remove the "?inline" (the security policy blocks "data:" anyway).',
      )
    }
  }
}

/** Builds the app into a throwaway folder and returns the lock paths of every library that went into it. */
export async function bundledPackages(root) {
  const { build } = await import('vite')
  const ids = new Set()
  const collect = () => ({
    name: 'word-revisit-bundle-inputs',
    buildEnd() {
      for (const id of this.getModuleIds()) ids.add(id)
    },
    // Fonts and pictures that a stylesheet points to are assets, not modules.
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        for (const file of output.originalFileNames ?? []) ids.add(resolve(root, file))
      }
    },
  })
  // A stylesheet pulled in by "@import" is merged into the one importing it and is not a module.
  const collectStyles = {
    postcssPlugin: 'word-revisit-bundle-styles',
    OnceExit(styles) {
      styles.walk((node) => {
        if (node.source?.input.file) ids.add(node.source.input.file)
      })
    },
  }
  const config = join(root, 'vite.config.ts')
  const outDir = mkdtempSync(join(tmpdir(), 'wr-license-build-'))
  try {
    await build({
      root,
      configFile: existsSync(config) ? config : false,
      logLevel: 'silent',
      plugins: [collect()],
      css: { postcss: { plugins: [collectStyles] } },
      // Workers are bundled separately and need the collector too.
      worker: { plugins: () => [collect()] },
      // A file folded into another as "data:" would not show up as coming from its library.
      // Written out, so that every file of the result can be read, however it got there.
      build: { outDir, emptyOutDir: true, assetsInlineLimit: 0 },
    })
    rejectEmbeddedFiles(outDir)
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
  const paths = [...ids].map((id) => lockPathOf(id, root)).filter(Boolean)
  return [...new Set(paths)].sort()
}

/**
 * @param lock parsed package-lock.json (version 2 or 3)
 * @param readManifest returns the installed package.json for a lock path, or undefined
 * @param bundled lock paths of the libraries in the production build
 */
export function checkLicenses(lock, readManifest = () => undefined, bundled = []) {
  if (!lock.packages) throw new Error('package-lock.json has no "packages" list')
  const shipped = new Set(bundled)
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path !== '' && !entry.dev) shipped.add(path)
  }
  const checked = []
  const rejected = []
  for (const path of shipped) {
    const entry = lock.packages[path]
    const manifest = readManifest(path)
    let license = manifest?.license ?? entry?.license
    // For what is in the build, only the installed library counts, and only at the locked version.
    if (bundled.includes(path)) {
      license = entry && manifest?.version === entry.version ? manifest?.license : undefined
    }
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
    const item = { name, version: entry?.version, license }
    checked.push(item)
    if (!isAllowed(license)) rejected.push(item)
  }
  return { checked, rejected }
}

/** Each direct dependency must be there at its own root path, locked and installed at its version. */
export function directDependencyProblems(manifest, lock, readManifest) {
  const direct = { ...manifest.dependencies, ...manifest.optionalDependencies }
  return Object.entries(direct).flatMap(([name, version]) => {
    const path = `node_modules/${name}`
    const entry = lock.packages[path]
    if (!entry || entry.dev) return [`${name}: package-lock.json has no shipped entry at ${path}`]
    if (entry.version !== version) {
      return [`${name}: package.json says ${version}, package-lock.json says ${entry.version}`]
    }
    const installed = readManifest(path)?.version
    if (installed !== version) {
      return [`${name}: package.json says ${version}, installed is ${installed ?? 'nothing'}`]
    }
    return []
  })
}

async function main() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
  const lock = readJson(join(root, 'package-lock.json'))
  const readManifest = (path) => {
    const manifest = join(root, path, 'package.json')
    return existsSync(manifest) ? readJson(manifest) : undefined
  }
  const bundled = await bundledPackages(root)
  const { checked, rejected } = checkLicenses(lock, readManifest, bundled)

  for (const item of checked) {
    const verdict = rejected.includes(item) ? 'REJECTED' : 'ok'
    console.log(`${verdict}  ${item.name}@${item.version}  ${item.license ?? '(no license, or not installed at the locked version)'}`)
  }
  const problems = directDependencyProblems(readJson(join(root, 'package.json')), lock, readManifest)
  for (const problem of problems) console.error(problem)
  if (problems.length > 0) process.exitCode = 1
  if (rejected.length > 0) {
    console.error(`${rejected.length} of ${checked.length} shipped libraries have a license that is not allowed.`)
    process.exitCode = 1
  } else {
    console.log(`${checked.length} shipped libraries checked, ${bundled.length} of them found in the build.`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()

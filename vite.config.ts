import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

if (process.versions.node.split('.')[0] !== '24') {
  throw new Error(`Word Revisit needs Node 24, this is Node ${process.versions.node}. Run "nvm use".`)
}

// Blocks every script and network request the app did not ship.
// Added to the built page only: the development server needs inline scripts and styles.
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "connect-src 'self'",
  "img-src 'self' blob:",
  "media-src 'self' blob:",
  "font-src 'self' blob:",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const addContentSecurityPolicy: Plugin = {
  name: 'word-revisit-csp',
  apply: 'build',
  // Written as plain text, so that dist/index.html reads exactly like the policy above.
  transformIndexHtml(html) {
    const charset = '<meta charset="utf-8" />'
    if (!html.includes(charset)) throw new Error('index.html lost its charset line')
    const meta = `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy}" />`
    return html.replace(charset, `${charset}\n    ${meta}`)
  },
}

// The published site is dist/ alone, so the license texts have to be inside it.
const publishNotices: Plugin = {
  name: 'word-revisit-notices',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'THIRD_PARTY_NOTICES.md',
      source: readFileSync(new URL('./THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8'),
    })
  },
}

export default defineConfig({
  // The sub-folder the published site will use.
  base: '/word-revisit/',
  plugins: [react(), addContentSecurityPolicy, publishNotices],
  // The deck reader's worker, and the SQLite engine inside it, are JavaScript modules.
  worker: { format: 'es' },
  // Lets "npm run dev" find the engine's own file next to its code.
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Never fold a file into another as "data:": the policy blocks it, and the
    // license check would not see which library it came from.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
})

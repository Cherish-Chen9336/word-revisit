// Playwright's "global setup": builds the app, serves it, and makes WebKit available.
//
// The web server runs inside Playwright's own process, so it cannot outlive it,
// however that process ends.
import { execFileSync } from 'node:child_process'
import { preview } from 'vite'
import { PREVIEW_PORT } from './preview-address'
import startWebKit from './webkit-server'

export default async function setUp() {
  // Always the app as built now. "strictPort" refuses to use a server already there.
  execFileSync('npm', ['run', 'build'], { stdio: 'inherit' })
  const server = await preview({ preview: { port: PREVIEW_PORT, strictPort: true } })
  const stopWebKit = await startWebKit()

  // Playwright calls this after the run, whether the tests passed or failed.
  return async () => {
    stopWebKit?.()
    await server.close()
  }
}

// Playwright's "global setup": builds the app, serves it, and makes WebKit available.
//
// The web server runs inside Playwright's own process, so it cannot outlive it,
// however that process ends.
import { execFileSync } from 'node:child_process'
import { preview } from 'vite'
import { PREVIEW_PORT, PUBLISHED_URL } from './preview-address'
import startWebKit from './webkit-server'

export default async function setUp() {
  let server: Awaited<ReturnType<typeof preview>> | undefined
  if (PUBLISHED_URL) {
    console.log(`Testing the copy at ${PUBLISHED_URL}; nothing is built here.`)
  } else {
    // Always the app as built now. "strictPort" refuses to use a server already there.
    execFileSync('npm', ['run', 'build'], { stdio: 'inherit' })
    server = await preview({ preview: { port: PREVIEW_PORT, strictPort: true } })
  }
  const stopWebKit = await startWebKit()

  // Playwright calls this after the run, whether the tests passed or failed.
  return async () => {
    stopWebKit?.()
    await server?.close()
  }
}

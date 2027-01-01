// Makes WebKit (the engine behind Safari) available to the browser tests.
//
// Where WebKit starts on this computer it is used directly. Where it does not
// (Playwright's Linux build needs Ubuntu libraries), it runs inside Playwright's
// official container image with podman, and the tests connect to it. The
// container gets no folder from this computer. It is on an "internal" podman
// network, which has no way out, and its one port is open to this computer only.
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { webkit } from '@playwright/test'

const require = createRequire(import.meta.url)

// Removes itself after this long, even if the test run is killed outright.
const LIFETIME_SECONDS = 900
const PORT = 3000
const COMMAND_TIMEOUT_MS = 60_000
const NETWORK = 'word-revisit-internal'
// The first download is a few gigabytes.
const PULL_TIMEOUT_MS = 60 * 60_000

const podman = (...args: string[]) =>
  execFileSync('podman', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: COMMAND_TIMEOUT_MS,
  }).trim()

// Root inside a rootful container is root on this computer, so that is refused.
function requireRootlessPodman() {
  const rootless = podman('info', '--format', '{{.Host.Security.Rootless}}')
  if (rootless !== 'true') {
    throw new Error(`podman is not running rootless (it answered "${rootless}"), so it is not used`)
  }
}

// Without this the container could connect to this computer and the local network.
function requireInternalNetwork() {
  podman('network', 'create', '--ignore', '--internal', NETWORK)
  if (podman('network', 'inspect', '--format', '{{.Internal}}', NETWORK) !== 'true') {
    throw new Error(`the podman network ${NETWORK} is not internal; remove it and run again`)
  }
}

function removeContainer(id: string) {
  const result = spawnSync('podman', ['rm', '--force', '--ignore', '--time', '2', id], {
    encoding: 'utf8',
    timeout: COMMAND_TIMEOUT_MS,
  })
  if (result.status === 0) return
  process.exitCode = 1
  console.error(
    `Could not remove container ${id}. Check with "podman ps -a".\n${result.stderr || result.error || ''}`,
  )
}

async function nativeWebKitError(): Promise<string | undefined> {
  try {
    await (await webkit.launch()).close()
    return undefined
  } catch (error) {
    return String(error)
  }
}

export default async function startWebKit() {
  const nativeError = await nativeWebKitError()
  if (!nativeError) {
    console.log('WebKit: running directly on this computer.')
    return
  }

  // The image, and the Playwright inside it, must match the installed version exactly.
  const playwrightCore = dirname(require.resolve('playwright-core/package.json'))
  const { version } = require('playwright-core/package.json') as { version: string }
  const image = `mcr.microsoft.com/playwright:v${version}-noble`
  // podman writes the new container's ID here, so that scripts/e2e.mjs can remove it too.
  const idFile = process.env.WR_WEBKIT_CIDFILE
  const path = `/${randomUUID()}`
  // Only ever the container made here: without an ID nothing is removed.
  let id: string | undefined
  const remove = () => {
    if (!id) return
    removeContainer(id)
    id = undefined
  }

  console.log(`WebKit: does not start directly here, using ${image} with podman.`)
  try {
    requireRootlessPodman()
    requireInternalNetwork()
    // The first run downloads the image; its progress is shown.
    if (spawnSync('podman', ['image', 'exists', image], { timeout: COMMAND_TIMEOUT_MS }).status !== 0) {
      execFileSync('podman', ['pull', image], { stdio: 'inherit', timeout: PULL_TIMEOUT_MS })
    }
    process.on('exit', remove)
    id = podman(
      'create', '--rm', '--init', '--user', 'pwuser',
      ...(idFile ? ['--cidfile', idFile] : []),
      '--network', NETWORK,
      '--security-opt', 'no-new-privileges',
      '--publish', `127.0.0.1::${PORT}`,
      image,
      'timeout', String(LIFETIME_SECONDS),
      'node', '/tmp/playwright-core/cli.js', 'run-server',
      '--host', '0.0.0.0', '--port', String(PORT), '--path', path,
    )
    // A copy of the library, so that nothing is mounted and nothing is downloaded inside.
    podman('cp', playwrightCore, `${id}:/tmp/playwright-core`)
    podman('start', id)

    const deadline = Date.now() + 60_000
    while (!podman('logs', id).includes('Listening on')) {
      if (Date.now() > deadline) throw new Error('the browser server did not start within 60 s')
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    const address = podman('port', id, `${PORT}/tcp`).split('\n')[0]
    process.env.WR_WEBKIT_ENDPOINT = `ws://${address}${path}`
  } catch (error) {
    remove()
    throw new Error(
      `WebKit cannot run, so the browser tests fail.\n\nDirectly: ${nativeError}\n\nIn a container: ${String(error)}`,
      { cause: error },
    )
  }

  return remove
}

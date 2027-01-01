// Runs the browser tests and cleans up however the run ends.
//
// Playwright runs its teardown on Ctrl-C (SIGINT), which stops the web server and
// the WebKit container (both started by tests/e2e/global-setup.ts), but not on
// SIGTERM or SIGHUP. So it runs in its own process group, and every request to
// stop is passed on to it as SIGINT.
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'

const GRACE_MS = 60_000
// podman writes the ID of the container this run creates into this file.
const idFile = join(tmpdir(), `word-revisit-webkit-${randomUUID()}.cid`)

// The terminal may already be gone (SIGHUP); writing to it must not stop the clean-up.
process.stdout.on('error', () => {})
process.stderr.on('error', () => {})

const child = spawn(
  process.execPath,
  [createRequire(import.meta.url).resolve('@playwright/test/cli'), 'test', ...process.argv.slice(2)],
  {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      WR_WEBKIT_CIDFILE: idFile,
      ...(process.stdout.isTTY ? { FORCE_COLOR: '1' } : {}),
    },
  },
)
child.stdout.on('data', (data) => process.stdout.write(data))
child.stderr.on('data', (data) => process.stderr.write(data))

let stoppedBy
let escalation
const signalGroup = (signal) => {
  try {
    process.kill(-child.pid, signal)
  } catch {
    // Already gone.
  }
}
const stop = (signal) => {
  if (stoppedBy) return
  stoppedBy = signal
  signalGroup('SIGINT')
  escalation = setTimeout(() => signalGroup('SIGKILL'), GRACE_MS)
}
child.on('exit', () => clearTimeout(escalation))
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(signal))

// npm does not pass SIGHUP on. If npm dies of it, this process gets a new parent.
const parent = process.ppid
const watchParent = setInterval(() => {
  if (process.ppid !== parent) stop('SIGHUP')
}, 500)

// A last look for the container, in case the run could not remove it itself.
// No ID file means this run created none.
function removeContainer() {
  if (!existsSync(idFile)) return true
  const id = readFileSync(idFile, 'utf8').trim()
  const removed = spawnSync('podman', ['rm', '--force', '--ignore', '--time', '2', id], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  rmSync(idFile, { force: true })
  if (removed.status === 0) return true
  process.stderr.write(
    `Could not confirm that container ${id} is gone. Check with "podman ps -a".\n` +
      `${removed.stderr || removed.error || ''}\n`,
  )
  return false
}

child.on('close', (code) => {
  clearInterval(watchParent)
  const clean = removeContainer()
  if (stoppedBy) process.exit(128 + constants.signals[stoppedBy])
  process.exit(clean ? (code ?? 1) : 1)
})

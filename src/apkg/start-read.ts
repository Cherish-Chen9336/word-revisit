// The screen's way into the deck reader. Each read gets its own worker, which is
// ended afterwards, so a stopped read can never deliver a late result.
import { LIMITS } from './limits'
import type { DeckResult, MediaResult, WorkerRequest } from './types'

type Failed = { ok: false; message: string }

/** Reads a file in a worker. Calls done once, unless the returned stop is called first. */
export function startDeckRead(
  file: File,
  done: (result: DeckResult) => void,
  timeMs = LIMITS.timeMs,
): () => void {
  return ask<DeckResult>({ kind: 'open', file }, done, timeMs)
}

/** Reads the named media files, the same way. */
export function startMediaRead(file: File, names: string[], done: (result: MediaResult) => void): () => void {
  return ask<MediaResult>({ kind: 'media', file, names }, done, LIMITS.timeMs)
}

function ask<T>(request: WorkerRequest, done: (result: T | Failed) => void, timeMs: number): () => void {
  let worker: Worker | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  // Set once: an answer that was already on its way is not delivered after a stop.
  let stopped = false
  const stop = () => {
    stopped = true
    clearTimeout(timer)
    worker?.terminate()
  }
  const finish = (result: T | Failed) => {
    if (stopped) return
    stop()
    done(result)
  }
  const fail = (message: string) => finish({ ok: false, message })
  try {
    worker = new Worker(new URL('./deck.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<T>) => finish(event.data)
    const broken = () => fail('The deck reader stopped unexpectedly.')
    worker.onerror = broken
    worker.onmessageerror = broken
    timer = setTimeout(() => fail('Reading this file took too long and was stopped.'), timeMs)
    worker.postMessage(request)
  } catch (error) {
    console.error(error)
    fail('The deck reader could not start.')
  }
  return stop
}

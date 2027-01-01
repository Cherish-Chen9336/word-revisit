// The screen's way into the deck reader. Each read gets its own worker, which is
// ended afterwards, so a stopped read can never deliver a late result.
import { TIME_LIMIT_MS } from './limits'
import type { DeckResult } from './types'

/** Reads a file in a worker. Calls done once, unless the returned stop is called first. */
export function startDeckRead(file: File, done: (result: DeckResult) => void): () => void {
  let worker: Worker | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(timer)
    worker?.terminate()
  }
  const finish = (result: DeckResult) => {
    stop()
    done(result)
  }
  const fail = (message: string) => finish({ ok: false, message })
  try {
    worker = new Worker(new URL('./deck.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<DeckResult>) => finish(event.data)
    const broken = () => fail('The deck reader stopped unexpectedly.')
    worker.onerror = broken
    worker.onmessageerror = broken
    timer = setTimeout(() => fail('Reading this file took too long and was stopped.'), TIME_LIMIT_MS)
    worker.postMessage(file)
  } catch (error) {
    console.error(error)
    fail('The deck reader could not start.')
  }
  return stop
}

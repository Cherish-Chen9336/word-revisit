import { afterEach, describe, expect, it, vi } from 'vitest'
import { startDeckRead } from './start-read'
import type { DeckResult } from './types'

const failed = { ok: false, message: 'The deck reader could not start.' }

afterEach(() => vi.unstubAllGlobals())

describe('a worker that cannot be used', () => {
  function run() {
    const results: DeckResult[] = []
    expect(() => startDeckRead({} as File, (result) => results.push(result))).not.toThrow()
    return results
  }

  it('is reported when it cannot be created', () => {
    vi.stubGlobal('Worker', vi.fn(function () {
      throw new Error('no workers here')
    }))
    expect(run()).toEqual([failed])
  })

  it('is reported and ended when the file cannot be sent to it', () => {
    const terminate = vi.fn()
    vi.stubGlobal('Worker', class {
      terminate = terminate
      postMessage() {
        throw new Error('cannot be sent')
      }
    })
    vi.useFakeTimers()
    expect(run()).toEqual([failed])
    expect(terminate).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })
})

describe('a read that is stopped', () => {
  /** A worker the test answers by hand, even after it was ended. */
  function byHand() {
    const made: { onmessage?: (event: { data: unknown }) => void; ended: boolean }[] = []
    vi.stubGlobal('Worker', class {
      onmessage?: (event: { data: unknown }) => void
      ended = false
      constructor() {
        made.push(this)
      }
      postMessage() {}
      terminate() {
        this.ended = true
      }
    })
    return made
  }
  const answer = { data: { ok: true } }
  afterEach(() => vi.useRealTimers())

  it('delivers nothing after Cancel, even an answer already on its way', () => {
    const workers = byHand()
    const done = vi.fn()
    startDeckRead({} as File, done)()
    expect(workers[0].ended).toBe(true)
    workers[0].onmessage!(answer)
    expect(done).not.toHaveBeenCalled()
  })

  it('says "took too long" at the time limit, once, and reads the next file', () => {
    vi.useFakeTimers()
    const workers = byHand()
    const done = vi.fn()
    startDeckRead({} as File, done, 1)
    vi.advanceTimersByTime(1)
    workers[0].onmessage!(answer)
    expect(workers[0].ended).toBe(true)
    expect(done.mock.calls).toEqual([[{ ok: false, message: 'Reading this file took too long and was stopped.' }]])

    const next = vi.fn()
    startDeckRead({} as File, next)
    workers[1].onmessage!(answer)
    expect(next.mock.calls).toEqual([[answer.data]])
  })

  it('allows 120 seconds by default', () => {
    vi.useFakeTimers()
    byHand()
    const done = vi.fn()
    startDeckRead({} as File, done)
    vi.advanceTimersByTime(119_999)
    expect(done).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(done).toHaveBeenCalledTimes(1)
  })
})

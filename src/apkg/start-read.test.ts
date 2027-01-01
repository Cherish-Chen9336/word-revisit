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

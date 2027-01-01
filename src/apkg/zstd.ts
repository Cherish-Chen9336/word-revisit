import { Decompress } from 'fzstd'
import { type Budget, LIMITS, size } from './limits'
import { DeckError } from './types'

const damaged = () => new DeckError('The deck database inside this file is damaged.')
/** More streams glued together than any real file has. */
const MAX_FRAMES = 1000

export interface ZstdOptions {
  /** Never more than this is produced, by all the streams together. */
  maxBytes: number
  windowBytes?: number
  /** What to call the thing in a message, such as "the database inside it". */
  what?: string
  /** Charged for what comes out and for the window, before any memory is taken. */
  budget?: Budget
}

interface Frame {
  start: number
  end: number
  /** The size the header states, if it states one. */
  declared?: number
  /** The most the blocks can come to. */
  bound: number
  /** Earlier output the decompressor keeps while it works. */
  window: number
}

/**
 * Decompresses zstd data: one stream, or several glued together, which count as
 * one. Every header is checked before the decompressor sees a byte.
 */
export function decompressBounded(data: Uint8Array, options: ZstdOptions): Uint8Array<ArrayBuffer> {
  const { maxBytes, windowBytes = LIMITS.zstdWindowBytes, what = 'a part of it', budget } = options
  const tooLarge = () => new DeckError(`This deck is too large to read: ${what} is larger than ${size(maxBytes)}.`)

  const frames: Frame[] = []
  let declared = 0
  let bound = 0
  do {
    if (frames.length >= MAX_FRAMES) throw damaged()
    const frame = checkFrame(data, frames.at(-1)?.end ?? 0, windowBytes, what)
    frames.push(frame)
    declared += frame.declared ?? 0
    bound += Math.min(frame.declared ?? frame.bound, frame.bound)
    if (declared > maxBytes) throw tooLarge()
  } while (frames.at(-1)!.end < data.length)

  const room = Math.min(bound, maxBytes)
  budget?.reserve(room)
  // The decompressor takes a buffer the size of the window, one stream at a time.
  const window = Math.max(...frames.map((frame) => frame.window))
  budget?.reserve(window)
  const out = new Uint8Array(room)
  let total = 0
  for (const frame of frames) {
    const before = total
    // Called once per block (none is over 128 KB), so throwing here stops the work early.
    new Decompress((chunk) => {
      if (total + chunk.length > maxBytes) throw tooLarge()
      if (total + chunk.length > room) throw damaged()
      out.set(chunk, total)
      total += chunk.length
    }).push(data.subarray(frame.start, frame.end), true)
    if (frame.declared !== undefined && total - before !== frame.declared) throw damaged()
  }
  budget?.release(window)
  return out.subarray(0, total)
}

/** Reads one frame header and walks its block headers, allocating nothing. */
function checkFrame(data: Uint8Array, start: number, windowBytes: number, what: string): Frame {
  const byte = (at: number) => {
    if (at >= data.length) throw damaged()
    return data[at]
  }
  const number = (at: number, length: number) => {
    let value = 0
    for (let i = length - 1; i >= 0; i--) value = value * 256 + byte(at + i)
    return value
  }
  if (number(start, 4) !== 0xfd2fb528) throw damaged()
  const descriptor = byte(start + 4)
  // A reserved bit, or a dictionary we do not have.
  if (descriptor & 0b1011) throw damaged()
  const singleSegment = (descriptor >> 5) & 1
  // Anki writes none, and the decompressor would skip one without checking it.
  if (descriptor & 0b100) throw new DeckError('This deck uses a zstd checksum, which cannot be checked here.')
  const sizeFlag = descriptor >> 6

  let at = start + 5
  let window = 0
  if (!singleSegment) {
    const value = byte(at++)
    const base = 2 ** (10 + (value >> 3))
    window = base + (base / 8) * (value & 7)
  }
  const sizeBytes = sizeFlag ? 1 << sizeFlag : singleSegment
  const declared = sizeBytes ? number(at, sizeBytes) + (sizeFlag === 1 ? 256 : 0) : undefined
  at += sizeBytes
  if (singleSegment) window = declared!
  if (window > windowBytes) {
    throw new DeckError(
      `This deck is too large to read: unpacking ${what} would need more than ${size(windowBytes)} of memory.`,
    )
  }

  const blockMax = 128 * 1024
  let bound = 0
  for (let last = 0; !last; ) {
    const header = number(at, 3)
    last = header & 1
    const type = (header >> 1) & 3
    const length = header >> 3
    // Type 3 is reserved, and no block may stand for more than 128 KB.
    if (type === 3 || length > blockMax) throw damaged()
    // A compressed block (type 2) states only its packed size.
    bound += type === 2 ? Math.min(blockMax, window) : length
    // A "run" block (type 1) stores one byte, whatever size it stands for.
    at += 3 + (type === 1 ? 1 : length)
  }
  if (at > data.length) throw damaged()
  return { start, end: at, declared, bound, window }
}

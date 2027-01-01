import { Decompress } from 'fzstd'
import { MAX_ZSTD_WINDOW_BYTES } from './limits'
import { DeckError } from './types'

const damaged = () => new DeckError('The deck database inside this file is damaged.')
const tooLarge = () => new DeckError('This deck is too large to read.')

/** Decompresses exactly one zstd frame, never producing more than maxBytes. */
export function decompressBounded(data: Uint8Array, maxBytes: number): Uint8Array {
  const declared = checkFrame(data, maxBytes)
  const chunks: Uint8Array[] = []
  let total = 0
  // Called once per block (checkFrame allows none over 128 KB), so throwing here stops the work early.
  new Decompress((chunk) => {
    total += chunk.length
    if (total > maxBytes) throw tooLarge()
    chunks.push(chunk)
  }).push(data, true)
  if (declared !== undefined && total !== declared) throw damaged()

  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

/**
 * Reads the frame header and walks the block headers before anything is
 * allocated. Returns the size the header declares, if it declares one.
 */
function checkFrame(data: Uint8Array, maxBytes: number): number | undefined {
  const byte = (at: number) => {
    if (at >= data.length) throw damaged()
    return data[at]
  }
  const number = (at: number, length: number) => {
    let value = 0
    for (let i = length - 1; i >= 0; i--) value = value * 256 + byte(at + i)
    return value
  }
  if (number(0, 4) !== 0xfd2fb528) throw damaged()
  const descriptor = byte(4)
  // A reserved bit, or a dictionary we do not have.
  if (descriptor & 0b1011) throw damaged()
  const singleSegment = (descriptor >> 5) & 1
  // Anki writes none, and the decompressor would skip one without checking it.
  if (descriptor & 0b100) throw new DeckError('This deck uses a zstd checksum, which cannot be checked here.')
  const sizeFlag = descriptor >> 6

  let at = 5
  let window = 0
  if (!singleSegment) {
    const value = byte(at++)
    const base = 2 ** (10 + (value >> 3))
    window = base + (base / 8) * (value & 7)
  }
  const sizeBytes = sizeFlag ? 1 << sizeFlag : singleSegment
  const declared = sizeBytes ? number(at, sizeBytes) + (sizeFlag === 1 ? 256 : 0) : undefined
  at += sizeBytes
  if (declared !== undefined && declared > maxBytes) throw tooLarge()
  if (singleSegment) window = declared!
  if (window > MAX_ZSTD_WINDOW_BYTES) throw tooLarge()

  for (let last = 0; !last; ) {
    const header = number(at, 3)
    last = header & 1
    const type = (header >> 1) & 3
    // Type 3 is reserved, and no block may stand for more than 128 KB.
    if (type === 3 || header >> 3 > 128 * 1024) throw damaged()
    // A "run" block (type 1) stores one byte, whatever size it stands for.
    at += 3 + (type === 1 ? 1 : header >> 3)
  }
  // Nothing may follow: a second frame would not have been checked here.
  if (at !== data.length) throw damaged()
  return declared
}

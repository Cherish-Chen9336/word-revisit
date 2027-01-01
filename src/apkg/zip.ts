// Takes one entry out of a zip, and only if it is exactly what the zip says it
// is. (fflate's "unzipSync" returns the beginning of an entry that is longer than
// declared, and checks no CRC-32, so the directory is read here.)
import { Inflate } from 'fflate'
import { DeckError } from './types'

const notADeck = () => new DeckError('This file is damaged or is not an Anki deck.')
const mismatch = () => new DeckError('This file is damaged: a part of it does not match its own description.')

/** The CRC-32 checksum that zip files store for each entry. */
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n
})
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** Decompresses "deflate" data that must come to exactly this many bytes. */
function inflateExactly(data: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size)
  let total = 0
  const inflate = new Inflate((chunk) => {
    if (total + chunk.length > size) throw mismatch()
    out.set(chunk, total)
    total += chunk.length
  })
  // In small pieces: 1 KB can unpack to about 1 MB, so the work stops soon after the limit.
  try {
    for (let at = 0; at === 0 || at < data.length; at += 1024) {
      inflate.push(data.subarray(at, at + 1024), at + 1024 >= data.length)
    }
  } catch {
    // Data that ends too soon, or is not deflate at all.
    throw mismatch()
  }
  if (total !== size) throw mismatch()
  return out
}

/** The named entry, unpacked, or undefined if the zip has none. Zip64 is not read. */
export function zipEntry(file: Uint8Array, wanted: string, maxBytes: number): Uint8Array | undefined {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const u16 = (at: number) => view.getUint16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)

  // The end record sits last, followed only by a comment of the length it states.
  let end = file.length - 22
  while (end >= 0 && !(u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === file.length)) end--
  if (end < 0) throw notADeck()

  const name = new TextEncoder().encode(wanted)
  let found: number | undefined
  let at = u32(end + 16)
  for (let i = 0; i < u16(end + 10); i++) {
    if (u32(at) !== 0x02014b50) throw notADeck()
    const nameLength = u16(at + 28)
    if (nameLength === name.length && name.every((byte, j) => file[at + 46 + j] === byte)) {
      if (found !== undefined) throw new DeckError('This file is damaged: it holds the same part twice.')
      found = at
    }
    at += 46 + nameLength + u16(at + 30) + u16(at + 32)
  }
  if (found === undefined) return undefined

  const [method, crc, packedSize, size, local] = [u16(found + 10), u32(found + 16), u32(found + 20), u32(found + 24), u32(found + 42)]
  if (size > maxBytes || packedSize > maxBytes) throw new DeckError('This deck is too large to read.')
  if (u32(local) !== 0x04034b50) throw notADeck()
  const start = local + 30 + u16(local + 26) + u16(local + 28)
  if (start + packedSize > file.length) throw mismatch()
  const packed = file.subarray(start, start + packedSize)

  // Method 0 is stored as it is, 8 is deflate.
  if (method !== 0 && method !== 8) throw notADeck()
  const bytes = method === 8 ? inflateExactly(packed, size) : packed.slice()
  if (bytes.length !== size || crc32(bytes) !== crc) throw mismatch()
  return bytes
}

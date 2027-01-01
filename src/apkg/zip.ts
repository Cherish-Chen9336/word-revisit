// Reads a zip, and gives out an entry only if it is exactly what the zip says it
// is. (fflate's "unzipSync" returns the beginning of an entry that is longer than
// declared, and checks no CRC-32, so the directory is read here.)
import { Inflate } from 'fflate'
import { count, size } from './limits'
import { DeckError } from './types'

const notADeck = () => new DeckError('This file is not an Anki deck (.apkg), or it was cut short.')
const damaged = () => new DeckError('This file is damaged: its list of contents does not add up.')
const mismatch = () => new DeckError('This file is damaged: a part of it does not match its own description.')

const MAX_ENTRY_NAME = 1024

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

/** What fflate keeps between two pieces: whether the last block came, and what is left over. */
interface InflateState {
  s: { f?: number; l?: unknown; p?: number }
  p: Uint8Array
}

/**
 * Decompresses "deflate" data that must come to exactly this many bytes, and must
 * be a whole stream with nothing after it.
 */
function inflateExactly(data: Uint8Array, length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length)
  let total = 0
  const inflate = new Inflate((chunk) => {
    if (total + chunk.length > length) throw mismatch()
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
  // fflate accepts a stream with no end mark and one with bytes after it. Its own
  // state tells; the version is pinned and a test fails if this stops working.
  const { s, p } = inflate as unknown as InflateState
  const unread = p.length - (s.p ? 1 : 0)
  if (total !== length || !s.f || s.l || unread !== 0) throw mismatch()
  return out
}

interface Entry {
  method: number
  flags: number
  crc: number
  packedSize: number
  size: number
  local: number
  /** Where its name is, in the directory. */
  name: number
  nameLength: number
}

export interface Zip {
  has(name: string): boolean
  /** The size the zip states for an entry; nothing is unpacked. */
  size(name: string): number | undefined
  /**
   * The entry, unpacked, or undefined if the zip has none. A stored entry is a
   * view into the file itself, not a copy.
   */
  read(name: string, maxBytes: number, what: string, reserve?: (bytes: number) => void): Uint8Array | undefined
}

export function openZip(file: Uint8Array, maxEntries: number): Zip {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const u16 = (at: number) => view.getUint16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)
  const u64 = (at: number) => Number(view.getBigUint64(at, true))

  // The end record sits last, followed only by a comment of the length it states.
  let end = file.length - 22
  while (end >= 0 && !(u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === file.length)) end--
  if (end < 0) throw notADeck()

  let [onDisk, entries, length, offset] = [u16(end + 8), u16(end + 10), u32(end + 12), u32(end + 16)]
  let directoryEnd = end
  if (u16(end + 4) !== 0 || u16(end + 6) !== 0) throw damaged()
  // More than 65,535 entries need the larger "zip64" end record, just before.
  if (end >= 76 && u32(end - 20) === 0x07064b50) {
    const record = u64(end - 12)
    if (record !== end - 76 || u32(record) !== 0x06064b50) throw damaged()
    ;[onDisk, entries, length, offset] = [u64(record + 24), u64(record + 32), u64(record + 40), u64(record + 48)]
    directoryEnd = record
  }
  const tooMany = () =>
    new DeckError(`This deck has too many files inside it (more than ${count(maxEntries)} zip entries).`)
  if (entries > maxEntries) throw tooMany()
  if (onDisk !== entries || offset + length !== directoryEnd) throw damaged()

  /**
   * A size or position too large for its usual place, or simply written the
   * "zip64" way, says "all ones" there. The real number is in the extra field
   * numbered 1, which holds one 8-byte number for each that does, in order.
   */
  function widen(numbers: number[], from: number, extraLength: number) {
    const until = from + extraLength
    let wide: { at: number; length: number } | undefined
    for (let at = from; at + 4 <= until; at += 4 + u16(at + 2)) {
      const fieldLength = u16(at + 2)
      if (at + 4 + fieldLength > until) throw damaged()
      if (u16(at) !== 1) continue
      if (wide) throw damaged()
      wide = { at: at + 4, length: fieldLength }
    }
    let used = 0
    numbers.forEach((number, index) => {
      if (number !== 0xffffffff) return
      if (!wide || used + 8 > wide.length) throw damaged()
      const value = u64(wide.at + used)
      if (!Number.isSafeInteger(value)) throw damaged()
      numbers[index] = value
      used += 8
    })
  }

  // The whole directory is walked: the number it states is not taken on trust.
  const list = new Map<string, Entry>()
  let at = offset
  while (at < directoryEnd) {
    if (at + 46 > directoryEnd || u32(at) !== 0x02014b50) throw damaged()
    const nameLength = u16(at + 28)
    const next = at + 46 + nameLength + u16(at + 30) + u16(at + 32)
    if (next > directoryEnd) throw damaged()
    if (list.size >= maxEntries) throw tooMany()
    // A deck's parts are called "meta", "0" and the like.
    if (nameLength > MAX_ENTRY_NAME) throw damaged()
    // One character per byte: names are only ever compared.
    const name = String.fromCharCode(...file.subarray(at + 46, at + 46 + nameLength))
    if (list.has(name)) throw new DeckError('This file is damaged: it holds the same part twice.')
    // In this order they also stand in the "zip64" extra field.
    const numbers = [u32(at + 24), u32(at + 20), u32(at + 42)]
    if (numbers.includes(0xffffffff)) widen(numbers, at + 46 + nameLength, u16(at + 30))
    const [unpackedSize, packedSize, local] = numbers
    if (local >= offset) throw damaged()
    list.set(name, {
      flags: u16(at + 8),
      method: u16(at + 10),
      crc: u32(at + 16),
      packedSize,
      size: unpackedSize,
      local,
      name: at + 46,
      nameLength,
    })
    at = next
  }
  if (list.size !== entries) throw damaged()

  return {
    has: (name) => list.has(name),
    size: (name) => list.get(name)?.size,
    read(name, maxBytes, what, reserve) {
      const entry = list.get(name)
      if (!entry) return undefined
      if (entry.size > maxBytes || entry.packedSize > maxBytes) {
        throw new DeckError(`This deck is too large to read: ${what} is larger than ${size(maxBytes)}.`)
      }
      const { local, nameLength } = entry
      if (local + 30 > offset || u32(local) !== 0x04034b50) throw mismatch()
      // The header in front of the data has to describe the same entry.
      const sameName =
        u16(local + 26) === nameLength && file.subarray(entry.name, entry.name + nameLength).every((byte, i) => file[local + 30 + i] === byte)
      if (!sameName || u16(local + 8) !== entry.method) throw mismatch()
      const start = local + 30 + nameLength + u16(local + 28)
      if (start + entry.packedSize > offset) throw mismatch()
      const packed = file.subarray(start, start + entry.packedSize)

      // Method 0 is stored as it is, 8 is deflate. Bit 0 of the flags means encrypted.
      if ((entry.method !== 0 && entry.method !== 8) || entry.flags & 1) throw mismatch()
      // A stored entry is a view into the file; only unpacking takes memory.
      if (entry.method === 8) reserve?.(entry.size)
      const bytes = entry.method === 8 ? inflateExactly(packed, entry.size) : packed
      if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw mismatch()
      return bytes
    },
  }
}

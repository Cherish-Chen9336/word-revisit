// An .apkg file is a zip. The note in it called "meta" says which of the
// databases counts, and this follows it as Anki does: never "whichever opens".
import { type Budget, type Limits, size } from './limits'
import { protobufValue } from './protobuf'
import { DeckError, type Format } from './types'
import type { Zip } from './zip'
import { decompressBounded } from './zstd'

const unreadable = () => new DeckError('This file is damaged: its format note ("meta") cannot be read.')

export function deckFormat(zip: Zip): Format {
  if (!zip.has('meta')) {
    if (zip.has('collection.anki21')) return 'anki21'
    if (zip.has('collection.anki2')) return 'anki2'
    throw new DeckError('This zip file holds no Anki deck.')
  }
  const meta = zip.read('meta', 64, 'its format note')!
  let version: number | Uint8Array | undefined
  try {
    // "meta" holds one number, the format version: the bytes 08 03 mean version 3.
    version = protobufValue(meta, 1)
  } catch {
    throw unreadable()
  }
  if (typeof version !== 'number') throw unreadable()
  // In a version 3 file, "collection.anki2" is a decoy and is never read.
  if (version === 3) return 'anki21b'
  if (version === 2) return 'anki21'
  if (version === 1) return 'anki2'
  throw new DeckError(`This deck was made in a newer format (version ${version}), which is not supported yet.`)
}

/** The database the format names, unpacked. Room for it is reserved first. */
export function readDatabase(zip: Zip, format: Format, limits: Limits, budget: Budget): Uint8Array {
  const name = `collection.${format}`
  const claimed = zip.size(name)
  if (claimed === undefined) throw new DeckError('This file is damaged: its deck database is missing.')
  const what = 'the database inside it'
  if (format === 'anki21b') {
    const packed = zip.read(name, limits.databaseBytes, what, budget.reserve)!
    const { databaseBytes: maxBytes, zstdWindowBytes: windowBytes } = limits
    return decompressBounded(packed, { maxBytes, windowBytes, what, budget })
  }
  if (claimed > limits.databaseBytes) {
    throw new DeckError(`This deck is too large to read: ${what} is larger than ${size(limits.databaseBytes)}.`)
  }
  return zip.read(name, limits.databaseBytes, what, budget.reserve)!
}

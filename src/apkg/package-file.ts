// An .apkg file is a zip. This picks the one database in it that counts.
import { MAX_DATABASE_BYTES } from './limits'
import { DeckError } from './types'
import { zipEntry } from './zip'
import { decompressBounded } from './zstd'

/**
 * The database of a current Anki export, decompressed. Older formats are refused
 * here: the "collection.anki2" in a current export is a decoy and is never read.
 */
export function currentDatabase(file: Uint8Array): Uint8Array {
  requireCurrent(file)
  const compressed = zipEntry(file, 'collection.anki21b', MAX_DATABASE_BYTES)
  if (!compressed) throw new DeckError('This file is damaged: its deck database is missing.')
  return decompressBounded(compressed, MAX_DATABASE_BYTES)
}

export function requireCurrent(file: Uint8Array) {
  const meta = zipEntry(file, 'meta', 16)
  // "meta" holds one number, the format version: the bytes 08 03 mean version 3.
  if (!meta || meta.length !== 2 || meta[0] !== 0x08 || meta[1] !== 3) {
    throw new DeckError('Only decks exported by a current version of Anki can be read so far.')
  }
}

// The media files of one card. The list inside the file says which zip entry
// ("0", "1", ...) holds which name; only the entries asked for are unpacked.
import {
  MAX_CARD_MEDIA_BYTES,
  MAX_CARD_MEDIA_FILES,
  MAX_MEDIA_BYTES,
  MAX_MEDIA_FILES,
  MAX_MEDIA_LIST_BYTES,
} from './limits'
import { requireCurrent } from './package-file'
import { protobufFields, protobufText } from './protobuf'
import { DeckError, type MediaFile } from './types'
import { zipEntry } from './zip'
import { decompressBounded } from './zstd'

const damaged = () => new DeckError('This file is damaged: a media file does not match the media list.')
const tooLarge = () => new DeckError('This card has too much media to load.')
const badList = () => new DeckError('This file is damaged: its media list is not valid.')

interface Listed {
  entry: string
  size: number
  sha1: Uint8Array
}

/** A name is only a label. One that looks like a path, or has control characters, is not used. */
const usable = (name: string) => name !== '' && !/[/\\\p{Cc}]/u.test(name)

function mediaList(file: Uint8Array): Map<string, Listed> {
  const packed = zipEntry(file, 'media', MAX_MEDIA_LIST_BYTES)
  if (!packed) throw new DeckError('This file is damaged: its media list is missing.')
  const entries = protobufFields(decompressBounded(packed, MAX_MEDIA_LIST_BYTES))
  if (entries.length > MAX_MEDIA_FILES) throw new DeckError('This deck has too many media files.')

  const list = new Map<string, Listed>()
  const collided = new Set<string>()
  entries.forEach(([number, value], index) => {
    if (number !== 1 || typeof value === 'number') throw badList()
    const name = protobufText(value, 1).normalize('NFC')
    if (!usable(name)) return
    if (list.has(name)) collided.add(name)
    const fields = new Map(protobufFields(value))
    const [size, sha1, legacy] = [fields.get(2) ?? 0, fields.get(3), fields.get(255)]
    // A SHA-1 checksum is 20 bytes; the entry number, if given, is a whole number.
    if (typeof size !== 'number' || !(sha1 instanceof Uint8Array) || sha1.length !== 20) throw badList()
    if (legacy !== undefined && typeof legacy !== 'number') throw badList()
    list.set(name, { entry: String(legacy ?? index), size, sha1 })
  })
  // Two files under one name: neither can be told to be the right one.
  for (const name of collided) list.delete(name)
  return list
}

export async function readMedia(file: Uint8Array, names: string[]) {
  if (names.length > MAX_CARD_MEDIA_FILES) throw tooLarge()
  requireCurrent(file)
  const list = mediaList(file)
  const files: MediaFile[] = []
  const missing: string[] = []
  let total = 0
  for (const name of names) {
    const listed = list.get(name.normalize('NFC'))
    if (!listed) {
      missing.push(name)
      continue
    }
    total += listed.size
    if (listed.size > MAX_MEDIA_BYTES || total > MAX_CARD_MEDIA_BYTES) throw tooLarge()
    const packed = zipEntry(file, listed.entry, MAX_MEDIA_BYTES)
    if (!packed) throw damaged()
    const bytes = new Uint8Array(decompressBounded(packed, MAX_MEDIA_BYTES))
    const sha1 = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes))
    if (bytes.length !== listed.size || sha1.join() !== listed.sha1.join()) throw damaged()
    files.push({ name, bytes })
  }
  return { files, missing }
}

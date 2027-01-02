// The media list of a deck says which zip entry ("0", "1", ...) holds which
// name. The list is read without opening any of the files; a file is unpacked
// only when a card that is being looked at asks for it.
import { jsonShape } from './json'
import {
  type Budget,
  count,
  LIMITS,
  type Limits,
  MAX_CARD_MEDIA_BYTES,
  MAX_CARD_MEDIA_FILES,
  memoryBudget,
  size,
} from './limits'
import { deckFormat } from './package-file'
import { protobufEach, utf8 } from './protobuf'
import { DeckError, type Format, type MediaFile } from './types'
import { openZip, type Zip } from './zip'
import { decompressBounded } from './zstd'

const damaged = () => new DeckError('This file is damaged: a media file does not match the media list.')
const tooLarge = () => new DeckError('This card has too much media to load.')
const badList = () => new DeckError('This file is damaged: its media list is not valid.')

export interface Listed {
  entry: string
  /** As the file states it; nothing has been unpacked to check. */
  size: number
  /** Only a current export has a checksum, and only its files are compressed with zstd. */
  sha1?: Uint8Array
}

export interface MediaList {
  files: Map<string, Listed>
  /** What was left out of the list, and why. */
  skipped: string[]
}

/** A name from the file, made safe and short enough to show. */
export function shown(name: string): string {
  const clean = name.slice(0, 61).replace(/\p{Cc}/gu, '?')
  return clean.length > 60 ? `${clean.slice(0, 60)}...` : clean
}

/**
 * The form of a name that is compared, or undefined if it is too long to be one.
 * The length is looked at first: putting a long run of accent marks in order
 * takes time that grows with its square.
 */
export function normalised(name: string, maxBytes: number): string | undefined {
  // Text never has fewer bytes in UTF-8 than it has characters.
  if (name.length > maxBytes || new TextEncoder().encode(name).length > maxBytes) return undefined
  return name.normalize('NFC')
}

/** A name is only a label. One that looks like a path, or has control characters, is not used. */
function problemWith(name: string): string | undefined {
  if (name === '' || name === '.' || name === '..' || /[/\\]/.test(name)) return 'the name is a path, or empty'
  if (/\p{Cc}/u.test(name)) return 'the name has a control character'
  return undefined
}

/** What one entry of the list takes to keep, beyond its name. */
const ENTRY_BYTES = 400

/** Hands on each name with the entry that holds it, as the list states them. */
function eachListed(
  zip: Zip,
  format: Format,
  limits: Limits,
  budget: Budget,
  /** "tooLong" marks a name of which only the start was read. */
  add: (name: string, file: Listed | undefined, tooLong?: boolean) => void,
) {
  const what = 'its media list'
  const packed = zip.read('media', limits.mediaListBytes, what, budget.reserve)
  if (!packed) throw new DeckError('This file is damaged: its media list is missing.')
  const tooMany = () => new DeckError(`This deck has too many media files (more than ${count(limits.mediaFiles)}).`)
  /** Room for one entry. Of an over-long name only the start is ever kept. */
  const charge = (nameLength: number) => budget.reserve(2 * Math.min(nameLength, limits.mediaNameBytes) + ENTRY_BYTES)

  if (format === 'anki21b') {
    const { mediaListBytes: maxBytes, zstdWindowBytes: windowBytes } = limits
    let index = 0
    protobufEach(decompressBounded(packed, { maxBytes, windowBytes, what, budget }), (number, value) => {
      if (number !== 1 || typeof value === 'number') throw badList()
      if (index >= limits.mediaFiles) throw tooMany()
      let name: number | Uint8Array | undefined
      let length: number | Uint8Array = 0
      let sha1: number | Uint8Array | undefined
      let legacy: number | Uint8Array | undefined
      protobufEach(value, (field, content) => {
        if (field === 1) name = content
        else if (field === 2) length = content
        else if (field === 3) sha1 = content
        else if (field === 255) legacy = content
      })
      // A SHA-1 checksum is 20 bytes; the entry number, if given, is a whole number.
      if (typeof name === 'number' || typeof length !== 'number') throw badList()
      if (!(sha1 instanceof Uint8Array) || sha1.length !== 20) throw badList()
      if (legacy !== undefined && typeof legacy !== 'number') throw badList()
      const bytes = name ?? new Uint8Array()
      charge(bytes.length)
      // An over-long name is only shown, so a start that may end mid-character will do.
      const tooLong = bytes.length > limits.mediaNameBytes
      const text = tooLong ? new TextDecoder().decode(bytes.subarray(0, 240)) : utf8(bytes)
      add(text, { entry: String(legacy ?? index), size: length, sha1: sha1.slice() }, tooLong)
      index++
    })
    return
  }

  // Older decks: JSON, {"0": "name", ...}. Its size is found out before parsing.
  budget.reserve(2 * packed.length)
  const source = utf8(packed)
  const shape = jsonShape(source, limits.mediaFiles)
  if (shape.entries > limits.mediaFiles) throw tooMany()
  if (shape.depth > 1) throw badList()
  budget.reserve(shape.bytes)
  let json: unknown
  try {
    json = JSON.parse(source)
  } catch {
    throw badList()
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw badList()
  for (const [entry, name] of Object.entries(json)) {
    if (!/^\d+$/.test(entry) || typeof name !== 'string') throw badList()
    charge(name.length)
    const length = zip.size(entry)
    add(name, length === undefined ? undefined : { entry, size: length })
  }
}

export function mediaList(
  zip: Zip,
  format: Format,
  limits: Limits = LIMITS,
  budget: Budget = memoryBudget(limits.memoryBytes),
): MediaList {
  const files = new Map<string, Listed>()
  const skipped: string[] = []
  const seen = new Set<string>()
  const collided = new Set<string>()
  // Counted by reason, not named: a deck's file names are long and say little.
  const left = new Map<string, number>()
  const leftOut = (why: string) => left.set(why, (left.get(why) ?? 0) + 1)
  eachListed(zip, format, limits, budget, (raw, file, tooLong) => {
    const name = tooLong ? undefined : normalised(raw, limits.mediaNameBytes)
    const problem = name === undefined ? `the name is longer than ${count(limits.mediaNameBytes)} bytes` : problemWith(name)
    if (name === undefined || problem) {
      leftOut(problem!)
      return
    }
    if (seen.has(name)) collided.add(name)
    seen.add(name)
    if (!file || zip.size(file.entry) === undefined) {
      leftOut('listed, but not in the file')
      return
    }
    files.set(name, file)
  })
  // Two files under one name: neither can be told to be the right one.
  for (const name of collided) {
    files.delete(name)
    leftOut('another file has the same name, and neither can be told apart')
  }
  for (const [why, amount] of left) {
    skipped.push(`${count(amount)} ${amount === 1 ? 'media file' : 'media files'} left out: ${why}.`)
  }
  return { files, skipped }
}

export async function readMedia(bytes: Uint8Array, names: string[], limits: Limits = LIMITS) {
  if (names.length > MAX_CARD_MEDIA_FILES) throw tooLarge()
  const zip = openZip(bytes, limits.zipEntries)
  const budget = memoryBudget(limits.memoryBytes)
  budget.reserve(bytes.length)
  const list = mediaList(zip, deckFormat(zip), limits, budget).files
  const files: MediaFile[] = []
  const missing: string[] = []
  let total = 0
  for (const name of names) {
    const key = normalised(name, limits.mediaNameBytes)
    const item = key === undefined ? undefined : list.get(key)
    if (!item) {
      missing.push(name)
      continue
    }
    total += item.size
    const { mediaFileBytes: maxBytes, zstdWindowBytes: windowBytes } = limits
    if (item.size > maxBytes) {
      throw new DeckError(`This card has a media file larger than ${size(maxBytes)}.`)
    }
    if (total > MAX_CARD_MEDIA_BYTES) throw tooLarge()
    const packed = zip.read(item.entry, maxBytes, 'a media file')
    if (!packed) throw damaged()
    // Its own copy: the screen takes it over.
    const content = new Uint8Array(item.sha1 ? decompressBounded(packed, { maxBytes, windowBytes, what: 'a media file' }) : packed)
    if (item.sha1) {
      const sha1 = new Uint8Array(await crypto.subtle.digest('SHA-1', content))
      if (content.length !== item.size || sha1.join() !== item.sha1.join()) throw damaged()
    }
    files.push({ name, bytes: content })
  }
  return { files, missing }
}

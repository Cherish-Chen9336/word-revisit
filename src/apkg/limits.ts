// A deck file is untrusted: these stop a read before it can exhaust the device.
// The numbers are the try-out budget of the plan; tests set each one smaller.
import { DeckError } from './types'

const MB = 1024 * 1024

export interface Limits {
  fileBytes: number
  /** The database after decompression. */
  databaseBytes: number
  /** File, database, the engine's copy of it and the records, held at once. */
  memoryBytes: number
  mediaFileBytes: number
  allMediaBytes: number
  zipEntries: number
  mediaFiles: number
  notes: number
  cards: number
  /** All the fields of one note together. */
  noteFieldsBytes: number
  mediaListBytes: number
  mediaNameBytes: number
  /** How much earlier output a zstd stream may ask the decompressor to keep. */
  zstdWindowBytes: number
  timeMs: number
}

export const LIMITS: Limits = {
  fileBytes: 150 * MB,
  databaseBytes: 100 * MB,
  memoryBytes: 400 * MB,
  mediaFileBytes: 50 * MB,
  allMediaBytes: 2048 * MB,
  zipEntries: 100_000,
  mediaFiles: 100_000,
  notes: 500_000,
  cards: 1_000_000,
  noteFieldsBytes: MB,
  mediaListBytes: 16 * MB,
  mediaNameBytes: 255,
  zstdWindowBytes: 32 * MB,
  timeMs: 120_000,
}

// Not in the plan's budget; they protect the screen and the engine.
/** Decks, and note types, one file may list: the screen shows all of them at once. */
export const MAX_NAMES = 2000
export const MAX_NAME_LENGTH = 500
/** One value or row inside the database, such as an old deck's list of note types. */
export const MAX_VALUE_BYTES = 16 * MB
/** What the database engine may use beyond the database itself, while it works. */
export const MAX_ENGINE_WORK_BYTES = 64 * MB
/** One note type's styling (which may hold whole fonts), and one side of one of its templates. */
export const MAX_CSS_LENGTH = MAX_VALUE_BYTES
export const MAX_TEMPLATE_LENGTH = 50_000
/** The media of one card: how many files, and all together. */
export const MAX_CARD_MEDIA_FILES = 20
export const MAX_CARD_MEDIA_BYTES = 100 * MB

/** A limit in words, for a message. */
export function size(bytes: number): string {
  if (bytes >= MB && bytes % MB === 0) return `${(bytes / MB).toLocaleString('en-US')} MB`
  if (bytes >= 1024 && bytes % 1024 === 0) return `${(bytes / 1024).toLocaleString('en-US')} KB`
  return `${bytes.toLocaleString('en-US')} bytes`
}

export const count = (value: number) => value.toLocaleString('en-US')

/** Characters of card text the report tries out; past this it says it stopped. */
export const MAX_CHECKED_CHARS = 30_000_000

/** What a read holds at once. Room is reserved before the memory is taken. */
export type Budget = ReturnType<typeof memoryBudget>

export function memoryBudget(max: number) {
  let used = 0
  return {
    reserve(bytes: number) {
      if (used + bytes > max) {
        throw new DeckError(`This deck is too large to read: it would need more than ${size(max)} of memory at once.`)
      }
      used += bytes
    },
    release(bytes: number) {
      used -= bytes
    },
    left: () => max - used,
  }
}

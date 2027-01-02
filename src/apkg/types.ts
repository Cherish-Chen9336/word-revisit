// What the deck reader gives back. Ids are text, exactly as stored.

/** Which database in the file was read. */
export type Format = 'anki21b' | 'anki21' | 'anki2'

export interface Deck {
  id: string
  name: string
}

/** A note type as the screen needs it to draw a card. */
export interface CardType {
  isCloze: boolean
  /** Field names in the note type's own order. */
  fields: string[]
  css: string
  /** The reader took something out of "css", so what is there is not all the deck's styling. */
  stylingRemoved?: boolean
  /** In template order; a card's position says which one it uses. */
  templates: { name: string; question: string; answer: string }[]
}

export interface NoteType extends CardType {
  id: string
  name: string
}

export interface Note {
  id: string
  /** Its permanent identity. */
  guid: string
  noteType: string
  /** When it was last changed, in seconds. */
  modified: number
  tags: string[]
  /** As stored, in the note type's order, empty ones too. */
  fields: string[]
}

export interface Card {
  id: string
  note: string
  deck: string
  position: number
}

export interface MediaEntry {
  name: string
  /** As the file states it; the file has not been opened. */
  claimedBytes: number
}

export interface Report {
  /** What was left out, and why. */
  skipped: string[]
  willNotWork: string[]
  /** What the preview has no way to tell. */
  unchecked: string[]
}

export interface DeckData {
  format: Format
  /** Only decks that have cards. */
  decks: Deck[]
  noteTypes: NoteType[]
  notes: Note[]
  cards: Card[]
  media: MediaEntry[]
  report: Report
}

export interface PreviewNote {
  id: string
  /** Index into the list of card types. */
  type: number
  fields: string[]
  /** Which template draws the note's first card, absent if it has none. */
  card?: number
}

export interface Preview {
  counts: { notes: number; cards: number; media: number }
  decks: { name: string; cards: number }[]
  noteTypes: string[]
  cardTypes: CardType[]
  /** The first few. */
  notes: PreviewNote[]
  media: MediaEntry[]
  /** With how many entries the two long lists had before they were shortened. */
  report: Report & { totals: { skipped: number; willNotWork: number } }
}

export type DeckResult = { ok: true; deck: Preview } | { ok: false; message: string }

export interface MediaFile {
  name: string
  bytes: Uint8Array<ArrayBuffer>
}

/** The files found, and the names of those the deck does not hold. */
export type MediaResult = { ok: true; files: MediaFile[]; missing: string[] } | { ok: false; message: string }

/** What the screen asks of the worker: one of these, once. */
export type WorkerRequest = { kind: 'open'; file: File } | { kind: 'media'; file: File; names: string[] }

/** A failure with a message written for the screen. */
export class DeckError extends Error {}

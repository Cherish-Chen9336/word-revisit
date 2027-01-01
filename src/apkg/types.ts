// What the deck reader gives back. Ids are text, exactly as stored.

export interface Deck {
  id: string
  name: string
}

export interface NoteType {
  id: string
  name: string
  /** Field names in the note type's own order. */
  fields: string[]
}

export interface DeckNames {
  decks: Deck[]
  noteTypes: NoteType[]
}

/** What the worker sends to the screen: only what the screen shows. */
export interface ListedNames {
  decks: string[]
  noteTypes: string[]
}

/** A note type as the screen needs it to draw a card. */
export interface CardType {
  isCloze: boolean
  /** Field names in the note type's own order. */
  fields: string[]
  css: string
  /** In template order; a card's position says which one it uses. */
  templates: { question: string; answer: string }[]
}

export interface Note {
  id: string
  /** Index into the list of card types. */
  type: number
  /** As stored, in the note type's order. */
  fields: string[]
  /** Position of the note's first card, absent if it has none. */
  card?: number
}

export interface Notes {
  cardTypes: CardType[]
  notes: Note[]
}

export type OpenedDeck = ListedNames & Notes

export type DeckResult = { ok: true; deck: OpenedDeck } | { ok: false; message: string }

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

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

export type DeckResult = { ok: true; deck: ListedNames } | { ok: false; message: string }

/** A failure with a message written for the screen. */
export class DeckError extends Error {}

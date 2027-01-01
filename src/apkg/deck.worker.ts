// Runs off the screen's thread: takes one file, answers with one message.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { MAX_FILE_BYTES } from './limits'
import { readDeck } from './read-deck'
import { DeckError, type DeckResult } from './types'

async function read(file: File): Promise<DeckResult> {
  try {
    // Checked before a single byte is read.
    if (file.size > MAX_FILE_BYTES) throw new DeckError('This file is too large to read.')
    const bytes = new Uint8Array(await file.arrayBuffer())
    const sqlite3 = await sqlite3InitModule().catch((error: unknown) => {
      console.error(error)
      throw new DeckError('The deck reader could not start.')
    })
    const { decks, noteTypes } = readDeck(sqlite3, bytes)
    const names = (items: { name: string }[]) => items.map((item) => item.name)
    return { ok: true, deck: { decks: names(decks), noteTypes: names(noteTypes) } }
  } catch (error) {
    console.error(error)
    const message = error instanceof DeckError ? error.message : 'This file could not be read as an Anki deck.'
    return { ok: false, message }
  }
}

self.onmessage = async (event: MessageEvent<File>) => {
  self.postMessage(await read(event.data))
}

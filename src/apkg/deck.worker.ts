// Runs off the screen's thread: takes one request, answers with one message.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { MAX_FILE_BYTES } from './limits'
import { readMedia } from './media'
import { openDeck } from './read-deck'
import { DeckError, type DeckResult, type MediaResult, type WorkerRequest } from './types'

async function bytesOf(file: File) {
  // Checked before a single byte is read.
  if (file.size > MAX_FILE_BYTES) throw new DeckError('This file is too large to read.')
  return new Uint8Array(await file.arrayBuffer())
}

function failure(error: unknown, otherwise: string) {
  console.error(error)
  return { ok: false as const, message: error instanceof DeckError ? error.message : otherwise }
}

async function open(file: File): Promise<DeckResult> {
  try {
    const bytes = await bytesOf(file)
    const sqlite3 = await sqlite3InitModule().catch((error: unknown) => {
      console.error(error)
      throw new DeckError('The deck reader could not start.')
    })
    return { ok: true, deck: openDeck(sqlite3, bytes) }
  } catch (error) {
    return failure(error, 'This file could not be read as an Anki deck.')
  }
}

async function media(file: File, names: string[]): Promise<MediaResult> {
  try {
    return { ok: true, ...(await readMedia(await bytesOf(file), names)) }
  } catch (error) {
    return failure(error, "This card's pictures and sounds could not be read.")
  }
}

self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  if (data.kind === 'open') return self.postMessage(await open(data.file))
  const result = await media(data.file, data.names)
  // The bytes are handed over, not copied.
  const transfer = result.ok ? result.files.map((item) => item.bytes.buffer) : []
  self.postMessage(result, { transfer })
}

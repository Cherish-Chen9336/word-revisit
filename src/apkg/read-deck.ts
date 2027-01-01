// The whole read: a chosen file in, plain data out. Nothing is saved.
import sqlite3InitModule, { type Sqlite3Static } from '@sqlite.org/sqlite-wasm'
import { readCollection } from './collection'
import { withDatabase } from './database'
import { count, LIMITS, type Limits, MAX_ENGINE_WORK_BYTES, memoryBudget, size } from './limits'
import { mediaList, shown } from './media'
import { deckFormat, readDatabase } from './package-file'
import { willNotWork } from './report'
import { type DeckData, DeckError } from './types'
import { openZip } from './zip'

async function startEngine(): Promise<Sqlite3Static> {
  try {
    return await sqlite3InitModule()
  } catch (error) {
    console.error(error)
    throw new DeckError('The deck reader could not start.')
  }
}

/**
 * "engine" is for tests that watch it. The engine's memory cap can only be
 * lowered, so every read otherwise starts an engine of its own.
 */
export async function readApkg(file: Blob, limits: Limits = LIMITS, engine?: Sqlite3Static): Promise<DeckData> {
  // Checked before a single byte is read.
  if (file.size > limits.fileBytes) {
    throw new DeckError(`This file is too large to read (the limit for a deck file is ${size(limits.fileBytes)}).`)
  }
  if (file.size === 0) throw new DeckError('This file is empty.')
  const budget = memoryBudget(limits.memoryBytes)
  budget.reserve(file.size)
  const zip = openZip(new Uint8Array(await file.arrayBuffer()), limits.zipEntries)
  const format = deckFormat(zip)
  const sqlite3 = engine ?? (await startEngine())

  const database = readDatabase(zip, format, limits, budget)
  // The engine's own copy.
  budget.reserve(database.length)
  // What the engine needs to work with it. Half of what is left stays for the records.
  const working = Math.min(MAX_ENGINE_WORK_BYTES, Math.floor(budget.left() / 2))
  budget.reserve(working)
  const { skipped, ...collection } = withDatabase(
    sqlite3,
    database,
    (db) => readCollection(db, format, limits, budget.reserve),
    working,
  )
  budget.release(working)

  const list = mediaList(zip, format, limits, budget)
  const media = [...list.files].map(([name, item]) => ({ name, claimedBytes: item.size }))
  const claimed = new Map(media.map((item) => [item.name, item.claimedBytes]))
  const { problems, unchecked } = willNotWork(collection.noteTypes, collection.notes, collection.cards, claimed, limits)
  const large = media.filter((item) => item.claimedBytes > limits.mediaFileBytes)
  for (const item of large.slice(0, 20)) {
    problems.push(`Media file too large (more than ${size(limits.mediaFileBytes)}): ${shown(item.name)}`)
  }
  if (large.length > 20) problems.push(`${count(large.length - 20)} more media files are too large.`)
  if (media.reduce((total, item) => total + item.claimedBytes, 0) > limits.allMediaBytes) {
    problems.push(`All the media together is more than ${size(limits.allMediaBytes)}: this deck cannot be imported.`)
  }
  return { format, ...collection, media, report: { skipped: [...skipped, ...list.skipped], willNotWork: problems, unchecked } }
}

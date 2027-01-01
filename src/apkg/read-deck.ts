// Deck names, note type names and field names from a current Anki export.
// Every query orders by numeric ids, never by a name (see database.ts).
import type { Sqlite3Static, SqlValue } from '@sqlite.org/sqlite-wasm'
import { type OpenDatabase, withDatabase } from './database'
import { MAX_NAME_LENGTH, MAX_NAMES } from './limits'
import { currentDatabase } from './package-file'
import { DeckError, type DeckNames } from './types'

const SCHEMA_VERSION = 18

const TABLES = {
  col: ['ver'],
  decks: ['id', 'name'],
  notetypes: ['id', 'name'],
  fields: ['ntid', 'ord', 'name'],
}

const damaged = () => new DeckError('The deck database inside this file is damaged.')

const text = (value: SqlValue): string => {
  if (typeof value !== 'string') throw damaged()
  return value
}

/** A name from the file. Too long a one is refused, never shortened. */
const nameText = (value: SqlValue): string => {
  const name = text(value)
  if (name.length > MAX_NAME_LENGTH) throw new DeckError('This deck has a name that is too long to show.')
  return name
}

/** A view or a virtual table could run anything, so only plain tables are read. */
function checkTables(db: OpenDatabase) {
  for (const [table, columns] of Object.entries(TABLES)) {
    const kind = db.rows(`SELECT type FROM pragma_table_list WHERE schema = 'main' AND name = '${table}'`)
    if (kind.length !== 1 || kind[0][0] !== 'table') throw damaged()
    // "hidden = 0" leaves out computed columns.
    const found = db.rows(`SELECT name FROM pragma_table_xinfo('${table}') WHERE hidden = 0`).map((row) => row[0])
    if (!columns.every((column) => found.includes(column))) throw damaged()
  }
}

/** The ids and names of one table, as text. */
function named(db: OpenDatabase, table: 'decks' | 'notetypes') {
  // Ids stay text: they can be larger than an ordinary JavaScript number holds exactly.
  const rows = db.rows(`SELECT typeof(id), CAST(id AS TEXT), name FROM ${table} ORDER BY ${table}.id`)
  if (rows.length > MAX_NAMES) throw new DeckError('This deck has too many decks or note types to show.')
  return rows.map(([kind, id, name]) => {
    if (kind !== 'integer') throw damaged()
    return { id: text(id), name: nameText(name) }
  })
}

export function readNames(db: OpenDatabase): DeckNames {
  checkTables(db)
  const version = db.rows('SELECT ver FROM col')
  if (version.length !== 1 || version[0][0] !== SCHEMA_VERSION) {
    throw new DeckError('This deck uses a database version that is not supported.')
  }

  const fields = new Map<string, string[]>()
  const fieldRows = db.rows('SELECT typeof(ntid), CAST(ntid AS TEXT), name FROM fields ORDER BY ntid, ord')
  for (const [kind, ntid, name] of fieldRows) {
    if (kind !== 'integer') throw damaged()
    const names = fields.get(text(ntid)) ?? []
    names.push(nameText(name))
    fields.set(text(ntid), names)
  }

  return {
    // Inside the database the levels of a deck name are separated by the byte 1F.
    decks: named(db, 'decks').map(({ id, name }) => ({ id, name: name.replaceAll('\x1f', '::') })),
    noteTypes: named(db, 'notetypes').map((type) => ({ ...type, fields: fields.get(type.id) ?? [] })),
  }
}

/** The whole read: the bytes of a chosen file in, plain data out. */
export function readDeck(sqlite3: Sqlite3Static, file: Uint8Array): DeckNames {
  return withDatabase(sqlite3, currentDatabase(file), readNames)
}

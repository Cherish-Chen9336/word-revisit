// Deck names, note type names and field names from a current Anki export.
// Every query orders by numeric ids, never by a name (see database.ts).
import type { Sqlite3Static, SqlValue } from '@sqlite.org/sqlite-wasm'
import { type OpenDatabase, withDatabase } from './database'
import { MAX_CSS_LENGTH, MAX_NAME_LENGTH, MAX_NAMES, MAX_NOTES, MAX_TEMPLATE_LENGTH } from './limits'
import { currentDatabase } from './package-file'
import { protobufFields, protobufText } from './protobuf'
import { type CardType, DeckError, type DeckNames, type Note, type Notes, type OpenedDeck } from './types'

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

const NOTE_TABLES = {
  notes: ['id', 'mid', 'flds'],
  cards: ['nid', 'ord'],
  fields: ['ntid', 'ord', 'name'],
  notetypes: ['id', 'config'],
  templates: ['ntid', 'ord', 'config'],
}

/** A view or a virtual table could run anything, so only plain tables are read. */
function checkTables(db: OpenDatabase, tables: Record<string, string[]>) {
  for (const [table, columns] of Object.entries(tables)) {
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
  checkTables(db, TABLES)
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

const blob = (value: SqlValue): Uint8Array => {
  if (!(value instanceof Uint8Array)) throw damaged()
  return value
}

const id = (kind: SqlValue, value: SqlValue): string => {
  if (kind !== 'integer') throw damaged()
  return text(value)
}

/** Text of a template or of styling. Too long a one is refused. */
const bounded = (value: string, max: number) => {
  if (value.length > max) throw new DeckError('This deck has a card design that is too large to show.')
  return value
}

/** One note type that has notes: its styling, fields and templates. */
function cardType(db: OpenDatabase, ntid: string): CardType {
  // "ntid" is digits only: it was checked to be a whole number before.
  if (!/^-?\d+$/.test(ntid)) throw damaged()
  const types = db.rows(`SELECT config FROM notetypes WHERE id = ${ntid}`)
  if (types.length !== 1) throw damaged()
  const config = blob(types[0][0])
  const fields = db.rows(`SELECT name FROM fields WHERE ntid = ${ntid} ORDER BY ntid, ord`)
  const templates = db.rows(`SELECT ord, config FROM templates WHERE ntid = ${ntid} ORDER BY ntid, ord`)
  return {
    // Number 1 is the kind of note type: 1 means cloze.
    isCloze: protobufFields(config).some(([number, value]) => number === 1 && value === 1),
    css: bounded(protobufText(config, 3), MAX_CSS_LENGTH),
    fields: fields.map(([name]) => nameText(name)),
    templates: templates.map(([ord, template], index) => {
      if (ord !== index) throw damaged()
      return {
        question: bounded(protobufText(blob(template), 1), MAX_TEMPLATE_LENGTH),
        answer: bounded(protobufText(blob(template), 2), MAX_TEMPLATE_LENGTH),
      }
    }),
  }
}

/** Every note, with what is needed to draw its first card. */
export function readNotes(db: OpenDatabase): Notes {
  checkTables(db, NOTE_TABLES)

  const firstCards = new Map<string, number>()
  const cardRows = db.rows(
    'SELECT typeof(nid), CAST(nid AS TEXT), MIN(ord) FROM cards GROUP BY cards.nid ORDER BY cards.nid',
  )
  for (const [kind, nid, ord] of cardRows) {
    if (typeof ord !== 'number') throw damaged()
    firstCards.set(id(kind, nid), ord)
  }

  const noteRows = db.rows(
    'SELECT typeof(id), CAST(id AS TEXT), typeof(mid), CAST(mid AS TEXT), flds FROM notes ORDER BY notes.id',
  )
  if (noteRows.length > MAX_NOTES) throw new DeckError('This deck has too many notes to show.')

  const cardTypes: CardType[] = []
  const typeIndex = new Map<string, number>()
  const notes = noteRows.map(([kind, noteId, midKind, mid, flds]): Note => {
    const ntid = id(midKind, mid)
    let type = typeIndex.get(ntid)
    if (type === undefined) {
      type = cardTypes.push(cardType(db, ntid)) - 1
      typeIndex.set(ntid, type)
    }
    // Inside the database the fields of a note are separated by the byte 1F.
    const fields = text(flds).split('\x1f')
    if (fields.length !== cardTypes[type].fields.length) throw damaged()
    const note: Note = { id: id(kind, noteId), type, fields }
    const ord = firstCards.get(note.id)
    // A cloze note type has one template, whichever gap the card is for.
    if (ord !== undefined) note.card = cardTypes[type].isCloze ? 0 : ord
    if (note.card !== undefined && !cardTypes[type].templates[note.card]) throw damaged()
    return note
  })
  return { cardTypes, notes }
}

/** What the screen shows of a chosen file: its names and its notes. */
export function openDeck(sqlite3: Sqlite3Static, file: Uint8Array): OpenedDeck {
  return withDatabase(sqlite3, currentDatabase(file), (db) => {
    const { decks, noteTypes } = readNames(db)
    const names = (items: { name: string }[]) => items.map((item) => item.name)
    return { decks: names(decks), noteTypes: names(noteTypes), ...readNotes(db) }
  })
}

/** The whole read: the bytes of a chosen file in, plain data out. */
export function readDeck(sqlite3: Sqlite3Static, file: Uint8Array): DeckNames {
  return withDatabase(sqlite3, currentDatabase(file), readNames)
}

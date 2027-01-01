// The records inside a deck's database. Newer databases (schema 18) keep note
// types and decks in tables; older ones (schema 11) keep them as JSON text.
// Every query orders by numeric ids, never by a name (see database.ts).
import type { SqlValue } from '@sqlite.org/sqlite-wasm'
import type { OpenDatabase } from './database'
import { jsonShape } from './json'
import { count, type Limits, MAX_CSS_LENGTH, MAX_NAME_LENGTH, MAX_NAMES, MAX_TEMPLATE_LENGTH, size } from './limits'
import { protobufText, protobufValue, utf8 } from './protobuf'
import { type Card, type Deck, DeckError, type Format, type Note, type NoteType } from './types'

const damaged = () => new DeckError('The deck database inside this file is damaged.')

const text = (value: SqlValue): string => {
  if (typeof value !== 'string') throw damaged()
  return value
}

/**
 * A text column taken out as its stored bytes. The engine would hand over text
 * with anything that is not UTF-8 quietly replaced.
 */
const textColumn = (column: string) => `CASE WHEN typeof(${column}) = 'text' THEN CAST(${column} AS BLOB) END`

const whole = (value: SqlValue): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw damaged()
  return value
}

/** An id stays text: it can be larger than an ordinary JavaScript number holds exactly. */
const id = (kind: SqlValue, value: SqlValue): string => {
  if (kind !== 'integer') throw damaged()
  return text(value)
}

/** Two columns that give an id exactly. */
const idColumns = (column: string) => `typeof(${column}), CAST(${column} AS TEXT)`

/** A name from the file. Too long a one is refused, never shortened. */
const nameText = (value: unknown): string => {
  if (typeof value !== 'string') throw damaged()
  if (value.length > MAX_NAME_LENGTH) throw new DeckError('This deck has a name that is too long to show.')
  return value
}

/** Text of a template or of styling. Too long a one is refused. */
const bounded = (value: unknown, max: number) => {
  if (typeof value !== 'string') throw damaged()
  if (value.length > max) throw new DeckError('This deck has a card design that is too large to show.')
  return value
}

const blob = (value: SqlValue): Uint8Array => {
  if (!(value instanceof Uint8Array)) throw damaged()
  return value
}

/** What a "textColumn" gave. */
const stored = (value: SqlValue): string => utf8(blob(value))

/**
 * Asks the database how many rows and bytes a table has, and reserves room for
 * them before any is taken out.
 */
function reserveTable(
  db: OpenDatabase,
  table: string,
  columns: string[],
  maxRows: number,
  reserve: (bytes: number) => void,
) {
  const lengths = columns.map((column) => `coalesce(length(CAST(${column} AS BLOB)), 0)`).join(' + ')
  const [[rows, bytes]] = db.rows(`SELECT count(*), total(${lengths}) FROM ${table}`)
  if (Number(rows) > maxRows) throw tooManyNames()
  // The bytes as taken out, and as text (up to two bytes a character).
  reserve(Number(rows) * 300 + 3 * Number(bytes))
}

const tooManyNames = () => new DeckError('This deck has too many decks or note types to show.')

const COMMON_TABLES = {
  col: ['ver'],
  notes: ['id', 'guid', 'mid', 'mod', 'tags', 'flds'],
  cards: ['id', 'nid', 'did', 'ord'],
}
const NEW_TABLES = {
  ...COMMON_TABLES,
  decks: ['id', 'name'],
  notetypes: ['id', 'name', 'config'],
  fields: ['ntid', 'ord', 'name'],
  templates: ['ntid', 'ord', 'name', 'config'],
}
const OLD_TABLES = { ...COMMON_TABLES, col: ['ver', 'models', 'decks'] }

/**
 * The key each table is read in the order of, as Anki makes it (schema 11 and
 * 18 alike). With it the engine reads the rows in order and sorts nothing.
 */
const KEYS: Record<string, string[]> = {
  notes: ['id'],
  cards: ['id'],
  decks: ['id'],
  notetypes: ['id'],
  fields: ['ntid', 'ord'],
  templates: ['ntid', 'ord'],
}

/**
 * A view or a virtual table could run anything, so only plain tables are read.
 * A column default takes no room in the file yet appears in every row.
 */
function checkTables(db: OpenDatabase, tables: Record<string, string[]>) {
  const wrong = () => new DeckError('This file is damaged: its database does not have the expected tables.')
  for (const [table, columns] of Object.entries(tables)) {
    const kind = db.rows(`SELECT type FROM pragma_table_list WHERE schema = 'main' AND name = '${table}'`)
    if (kind.length !== 1 || kind[0][0] !== 'table') throw wrong()
    // "hidden = 0" leaves out computed columns.
    const found = db.rows(
      `SELECT name, upper(type), pk, dflt_value IS NULL FROM pragma_table_xinfo('${table}') WHERE hidden = 0`,
    )
    const plain = found.filter((row) => row[3] === 1).map((row) => row[0])
    if (!columns.every((column) => plain.includes(column))) throw wrong()
    const key = KEYS[table]
    if (!key) continue
    const actual = found.filter((row) => row[2] !== 0).sort((a, b) => Number(a[2]) - Number(b[2]))
    if (actual.length !== key.length || !key.every((column, i) => actual[i][0] === column && actual[i][1] === 'INTEGER')) {
      throw wrong()
    }
  }
}

interface Design {
  decks: Map<string, string>
  noteTypes: Map<string, NoteType>
}

const MAX_DECKS = 100_000

/** Decks and note types from their own tables. */
function newDesign(db: OpenDatabase, reserve: (bytes: number) => void): Design {
  reserveTable(db, 'decks', ['id', 'name'], MAX_DECKS, reserve)
  reserveTable(db, 'notetypes', ['id', 'name', 'config'], MAX_NAMES, reserve)
  reserveTable(db, 'fields', ['ntid', 'ord', 'name'], MAX_DECKS, reserve)
  reserveTable(db, 'templates', ['ntid', 'ord', 'name', 'config'], MAX_DECKS, reserve)
  const decks = new Map<string, string>()
  for (const [kind, deck, name] of db.rows(`SELECT ${idColumns('id')}, ${textColumn('name')} FROM decks ORDER BY decks.id`, MAX_DECKS)) {
    // Inside the database the levels of a deck name are separated by the byte 1F.
    decks.set(id(kind, deck), nameText(stored(name)).replaceAll('\x1f', '::'))
  }

  const noteTypes = new Map<string, NoteType>()
  db.each(`SELECT ${idColumns('id')}, ${textColumn('name')}, config FROM notetypes ORDER BY notetypes.id`, ([kind, ntid, name, config]) => {
    if (noteTypes.size >= MAX_NAMES) throw tooManyNames()
    const settings = blob(config)
    const key = id(kind, ntid)
    if (noteTypes.has(key)) throw damaged()
    noteTypes.set(key, {
      id: key,
      name: nameText(stored(name)),
      // Number 1 is the kind of note type: 1 means cloze.
      isCloze: protobufValue(settings, 1) === 1,
      css: bounded(protobufText(settings, 3), MAX_CSS_LENGTH),
      fields: [],
      templates: [],
    })
  })
  const owner = (kind: SqlValue, ntid: SqlValue) => noteTypes.get(id(kind, ntid))
  db.each(`SELECT ${idColumns('ntid')}, ${textColumn('name')} FROM fields ORDER BY ntid, ord`, ([kind, ntid, name]) => {
    const type = owner(kind, ntid)
    if (!type) return
    if (type.fields.length >= MAX_NAMES) throw tooManyNames()
    type.fields.push(nameText(stored(name)))
  })
  db.each(`SELECT ${idColumns('ntid')}, ord, ${textColumn('name')}, config FROM templates ORDER BY ntid, ord`, ([kind, ntid, ord, name, config]) => {
    const type = owner(kind, ntid)
    if (!type) return
    if (ord !== type.templates.length || type.templates.length >= MAX_NAMES) throw damaged()
    type.templates.push({
      name: nameText(stored(name)),
      question: bounded(protobufText(blob(config), 1), MAX_TEMPLATE_LENGTH),
      answer: bounded(protobufText(blob(config), 2), MAX_TEMPLATE_LENGTH),
    })
  })
  return { decks, noteTypes }
}

/**
 * Decks and note types from JSON text. The keys of the JSON are the ids; they
 * are kept as the text they are, in a Map, and only the parts named here are
 * copied out.
 */
function oldDesign(db: OpenDatabase, reserve: (bytes: number) => void): Design {
  reserveTable(db, 'col', ['models', 'decks'], 1, reserve)
  const [row] = db.rows(`SELECT ${textColumn('models')}, ${textColumn('decks')} FROM col`)
  const invalid = (what: string) => new DeckError(`This file is damaged: its list of ${what} is not valid.`)
  const object = (value: unknown, what: string): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(what)
    return value as Record<string, unknown>
  }
  const byId = (value: SqlValue, what: string, max: number): [string, Record<string, unknown>][] => {
    const source = stored(value)
    // Found out before parsing, which is when the memory is taken.
    const shape = jsonShape(source, max)
    if (shape.entries > max) throw tooManyNames()
    reserve(shape.bytes)
    let json: unknown
    try {
      json = JSON.parse(source)
    } catch {
      throw invalid(what)
    }
    const entries = Object.entries(object(json, what))
    return entries.map(([key, entry]) => {
      if (!/^-?\d+$/.test(key)) throw invalid(what)
      return [key, object(entry, what)]
    })
  }
  /** A list of fields or templates, in the order its numbers give. */
  const ordered = (value: unknown) => {
    if (!Array.isArray(value) || value.length > MAX_NAMES) throw invalid('note types')
    const items = value.map((item) => object(item, 'note types')).sort((a, b) => Number(a.ord) - Number(b.ord))
    if (items.some((item, index) => item.ord !== index)) throw invalid('note types')
    return items
  }

  const noteTypes = new Map<string, NoteType>()
  for (const [key, type] of byId(row[0], 'note types', MAX_NAMES)) {
    noteTypes.set(key, {
      id: key,
      name: nameText(type.name),
      isCloze: type.type === 1,
      css: bounded(type.css, MAX_CSS_LENGTH),
      fields: ordered(type.flds).map((field) => nameText(field.name)),
      templates: ordered(type.tmpls).map((template) => ({
        name: nameText(template.name),
        question: bounded(template.qfmt, MAX_TEMPLATE_LENGTH),
        answer: bounded(template.afmt, MAX_TEMPLATE_LENGTH),
      })),
    })
  }
  const decks = new Map(byId(row[1], 'decks', MAX_DECKS).map(([key, deck]) => [key, nameText(deck.name)]))
  return { decks, noteTypes }
}

export interface Collection {
  decks: Deck[]
  noteTypes: NoteType[]
  notes: Note[]
  cards: Card[]
  skipped: string[]
}

export function readCollection(
  db: OpenDatabase,
  format: Format,
  limits: Limits,
  reserve: (bytes: number) => void,
): Collection {
  const current = format === 'anki21b'
  checkTables(db, current ? NEW_TABLES : OLD_TABLES)
  const version = db.rows('SELECT ver FROM col')
  if (version.length !== 1 || version[0][0] !== (current ? 18 : 11)) {
    throw new DeckError('This deck uses a database version that is not supported.')
  }
  const design = current ? newDesign(db, reserve) : oldDesign(db, reserve)

  // Asked of the database first, so that an oversized note is never taken out of it.
  const oversized = db.rows(`SELECT 1 FROM notes WHERE length(CAST(flds AS BLOB)) > ${Math.floor(limits.noteFieldsBytes)} LIMIT 1`)
  if (oversized.length > 0) {
    throw new DeckError(`This deck has a note whose fields are larger than ${size(limits.noteFieldsBytes)}.`)
  }

  const notes: Note[] = []
  const noteTypeOf = new Map<string, NoteType>()
  db.each(
    `SELECT ${idColumns('id')}, ${idColumns('mid')}, ${textColumn('guid')}, mod, ${textColumn('tags')}, ${textColumn('flds')} FROM notes ORDER BY notes.id`,
    ([kind, noteId, typeKind, typeId, guid, mod, tags, flds]) => {
      if (notes.length >= limits.notes) {
        throw new DeckError(`This deck has too many notes (more than ${count(limits.notes)}).`)
      }
      const key = id(kind, noteId)
      const type = design.noteTypes.get(id(typeKind, typeId))
      if (!type || noteTypeOf.has(key)) throw damaged()
      const [guidBytes, tagBytes, fieldBytes] = [blob(guid), blob(tags), blob(flds)]
      // Each tag and field becomes a string of its own, so their separators are counted first.
      let parts = 0
      for (const byte of tagBytes) if (byte === 0x20) parts++
      for (const byte of fieldBytes) if (byte === 0x1f) parts++
      reserve(2 * (guidBytes.length + tagBytes.length + fieldBytes.length) + 56 * parts + 200)
      // Inside the database the fields of a note are separated by the byte 1F.
      const fields = utf8(fieldBytes).split('\x1f')
      if (fields.length !== type.fields.length) throw damaged()
      noteTypeOf.set(key, type)
      notes.push({
        id: key,
        guid: utf8(guidBytes),
        noteType: type.id,
        modified: whole(mod),
        tags: utf8(tagBytes).split(' ').filter(Boolean),
        fields,
      })
    },
  )

  const cards: Card[] = []
  const cardIds = new Set<string>()
  const cardsPerDeck = new Map<string, number>()
  let read = 0
  let orphans = 0
  db.each(
    `SELECT ${idColumns('id')}, ${idColumns('nid')}, ${idColumns('did')}, ord FROM cards ORDER BY cards.id`,
    ([kind, cardId, noteKind, noteId, deckKind, deckId, ord]) => {
      if (++read > limits.cards) {
        throw new DeckError(`This deck has too many cards (more than ${count(limits.cards)}).`)
      }
      reserve(160)
      const card = { id: id(kind, cardId), note: id(noteKind, noteId), deck: id(deckKind, deckId), position: whole(ord) }
      if (cardIds.has(card.id)) throw damaged()
      cardIds.add(card.id)
      const type = noteTypeOf.get(card.note)
      // A cloze note type has one template, whichever gap the card is for.
      const drawable = type && card.position >= 0 && (type.isCloze || card.position < type.templates.length)
      if (!drawable || !design.decks.has(card.deck)) {
        orphans++
        return
      }
      cards.push(card)
      cardsPerDeck.set(card.deck, (cardsPerDeck.get(card.deck) ?? 0) + 1)
    },
  )

  // Decks with no cards are not listed.
  const decks = [...design.decks].filter(([key]) => cardsPerDeck.has(key)).map(([key, name]) => ({ id: key, name }))
  if (decks.length > MAX_NAMES) throw tooManyNames()
  const skipped = orphans
    ? [`${count(orphans)} card(s) left out: their note, deck or card design is missing from the file.`]
    : []
  return { decks, noteTypes: [...design.noteTypes.values()], notes, cards, skipped }
}

import { readFileSync } from 'node:fs'
import { constants, crc32, zstdCompressSync } from 'node:zlib'
import sqlite3InitModule, { type Sqlite3Static } from '@sqlite.org/sqlite-wasm'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { beforeAll, describe, expect, it } from 'vitest'
import { prepareDatabase, withDatabase } from './database'
import { MAX_DATABASE_BYTES } from './limits'
import { currentDatabase } from './package-file'
import { readDeck, readNames } from './read-deck'
import { DeckError } from './types'
import { decompressBounded } from './zstd'

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url)))
const expected = JSON.parse(readFileSync(new URL('../../tests/fixtures/expected.json', import.meta.url), 'utf8')) as {
  decks: { id: string; name: string }[]
  noteTypes: { id: string; name: string; fields: string[] }[]
}
const expectedNames = {
  decks: expected.decks.map(({ id, name }) => ({ id, name })),
  noteTypes: expected.noteTypes.map(({ id, name, fields }) => ({ id, name, fields })),
}

let sqlite3: Sqlite3Static
beforeAll(async () => {
  sqlite3 = await sqlite3InitModule()
})

const modern = fixture('wr-modern.apkg')
const withBytes = (database: Uint8Array, at: number, ...values: number[]) => {
  const copy = new Uint8Array(database)
  copy.set(values, at)
  return copy
}
/** The modern export with its real database swapped for another. */
const repackaged = (database: Uint8Array) =>
  zipSync({ ...unzipSync(modern), 'collection.anki21b': new Uint8Array(zstdCompressSync(database)) })

describe('a current Anki export', () => {
  it('gives the deck, note type and field names Anki reports', () => {
    expect(readDeck(sqlite3, modern)).toEqual(expectedNames)
  })

  it('never calls the stand-in "unicase" rule', () => {
    withDatabase(sqlite3, currentDatabase(modern), (db) => {
      readNames(db)
      expect(db.unicaseCalls()).toBe(0)
    })
  })

  it('fails a read that sorts by name, which the counter notices', () => {
    let calls = 0
    const read = () =>
      withDatabase(sqlite3, currentDatabase(modern), (db) => {
        // "+name" stops the engine from taking the order ready-made from an index,
        // so it has to compare the names itself.
        db.rows('SELECT name FROM decks ORDER BY +name COLLATE unicase')
        calls = db.unicaseCalls()
      })
    expect(read).toThrow('a name was compared')
    expect(calls).toBeGreaterThan(0)
  })
})

describe('write-ahead-log bytes', () => {
  const database = currentDatabase(modern)

  it('is exported by Anki with both set to 2', () => {
    expect([...database.subarray(18, 20)]).toEqual([2, 2])
  })

  it.each([1, 2])('reads with both set to %i, leaving the input alone', (value) => {
    const input = withBytes(database, 18, value, value)
    const before = new Uint8Array(input)
    expect(withDatabase(sqlite3, input, readNames)).toEqual(expectedNames)
    expect(input).toEqual(before)
  })

  it('leaves the bytes of the chosen file alone', () => {
    const file = fixture('wr-modern.apkg')
    readDeck(sqlite3, file)
    expect(file).toEqual(fixture('wr-modern.apkg'))
  })

  it.each([
    ['mixed 1 and 2', withBytes(database, 18, 1, 2), 'not supported'],
    ['mixed 2 and 1', withBytes(database, 18, 2, 1), 'not supported'],
    ['both 0', withBytes(database, 18, 0, 0), 'not supported'],
    ['both 3', withBytes(database, 18, 3, 3), 'not supported'],
    ['a file shorter than its header', database.subarray(0, 99), 'too short'],
    ['a wrong signature', withBytes(database, 0, 0), 'not a SQLite database'],
  ])('refuses %s with a plain message', (_, input, message) => {
    expect(() => prepareDatabase(input)).toThrow(message)
    expect(() => readDeck(sqlite3, repackaged(input))).toThrow(message)
  })
})

describe('files that must be refused', () => {
  it.each(['wr-legacy.apkg', 'wr-old.apkg'])('%s, without falling back to another database', (name) => {
    expect(() => readDeck(sqlite3, fixture(name))).toThrow('current version of Anki')
  })

  it('a current export whose database is missing, although the decoy is there', () => {
    const parts = unzipSync(modern)
    delete parts['collection.anki21b']
    expect(() => readDeck(sqlite3, zipSync(parts))).toThrow('database is missing')
  })

  it('a database where a needed table is a view', () => {
    const db = new sqlite3.oo1.DB(':memory:', 'c')
    db.exec(`CREATE TABLE col (ver integer); INSERT INTO col VALUES (18);
      CREATE VIEW decks AS SELECT 1 AS id, 'x' AS name;
      CREATE TABLE notetypes (id integer, name text); CREATE TABLE fields (ntid integer, ord integer, name text)`)
    const bytes = sqlite3.capi.sqlite3_js_db_export(db)
    db.close()
    expect(() => withDatabase(sqlite3, bytes, readNames)).toThrow('damaged')
  })

  it('a file that is not a zip', () => {
    expect(() => readDeck(sqlite3, strToU8('not a deck'))).toThrow()
  })
})

describe('bounded decompression', () => {
  const zeros = fixture('zeros-5mb.zst')

  it('gives back everything within the limit', () => {
    expect(decompressBounded(zeros, MAX_DATABASE_BYTES)).toHaveLength(5 * 1024 * 1024)
  })

  it('stops at the limit', () => {
    expect(() => decompressBounded(zeros, 1024 * 1024)).toThrow(new DeckError('This deck is too large to read.'))
  })

  it.each([
    ['cut short', zeros.subarray(0, zeros.length - 1)],
    ['followed by more data', new Uint8Array([...zeros, ...zeros])],
  ])('refuses a stream %s', (_, input) => {
    expect(() => decompressBounded(input, MAX_DATABASE_BYTES)).toThrow('damaged')
  })
})

/** Overwrites one 4-byte number in the zip's directory record for an entry. */
function misdeclare(zip: Uint8Array, name: string, field: 'crc' | 'size' | 'packedSize', value: number) {
  const copy = Buffer.from(zip)
  const record = copy.lastIndexOf(name) - 46
  expect(copy.readUInt32LE(record)).toBe(0x02014b50)
  copy.writeUInt32LE(value >>> 0, record + { crc: 16, packedSize: 20, size: 24 }[field])
  return new Uint8Array(copy)
}

describe('zip entries that are not what they claim', () => {
  const parts = unzipSync(modern)
  const database = parts['collection.anki21b']
  const deflated = zipSync(parts, { level: 6 })

  it('still reads a zip whose entries are compressed', () => {
    expect(readDeck(sqlite3, deflated)).toEqual(expectedNames)
  })

  it('refuses a "meta" that is longer than declared, although it begins correctly', () => {
    const zip = zipSync({ ...parts, meta: new Uint8Array([8, 3, ...new Array<number>(100).fill(0)]) }, { level: 6 })
    const start = new Uint8Array([8, 3])
    const lying = misdeclare(misdeclare(zip, 'meta', 'size', 2), 'meta', 'crc', crc32(start))
    expect(() => readDeck(sqlite3, lying)).toThrow('does not match')
  })

  it.each([
    ['meta', 'crc', 0],
    ['collection.anki21b', 'crc', 0],
    ['collection.anki21b', 'size', database.length - 1],
    ['collection.anki21b', 'size', database.length + 1],
    ['collection.anki21b', 'packedSize', 40],
  ] as const)('refuses %s with a wrong %s (%i)', (name, field, value) => {
    expect(() => readDeck(sqlite3, misdeclare(deflated, name, field, value))).toThrow(DeckError)
  })
})

/** A small database in the shape of a deck's, filled by the given statements. */
function madeDatabase(sql: string) {
  const db = new sqlite3.oo1.DB(':memory:', 'c')
  db.exec(`CREATE TABLE col (ver integer); INSERT INTO col VALUES (18);
    CREATE TABLE decks (id integer, name text); CREATE TABLE notetypes (id integer, name text);
    CREATE TABLE fields (ntid, ord integer, name text); ${sql}`)
  const bytes = sqlite3.capi.sqlite3_js_db_export(db)
  db.close()
  return bytes
}
const read = (sql: string) => () => withDatabase(sqlite3, madeDatabase(sql), readNames)
const manyRows = (table: string, count: number, length: number) =>
  `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})
   INSERT INTO ${table} SELECT i, printf('%.${length}c', 'x') FROM n`

describe('how much is handed on', () => {
  it.each(['decks', 'notetypes'])('takes 2000 %s and refuses 2001', (table) => {
    expect(read(manyRows(table, 2000, 5))).not.toThrow()
    expect(read(manyRows(table, 2001, 5))).toThrow('too many')
  })

  it('takes a name of 500 characters and refuses 501', () => {
    expect(read(manyRows('decks', 1, 500))).not.toThrow()
    expect(read(manyRows('decks', 1, 501))).toThrow('too long')
    expect(read(`INSERT INTO fields VALUES (1, 0, printf('%.501c', 'x'))`)).toThrow('too long')
  })

  it('refuses names that add up to too much before collecting them all', () => {
    expect(read(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 9000)
      INSERT INTO fields SELECT 1, i, printf('%.500c', 'x') FROM n`)).toThrow('too large')
  })
})

describe('field names', () => {
  it('stay with their own note type, for neighbouring ids above 2^53', () => {
    const names = read(`INSERT INTO notetypes VALUES (9007199254740992, 'a'), (9007199254740993, 'b');
      INSERT INTO fields VALUES (9007199254740993, 0, 'of b'), (9007199254740992, 0, 'of a')`)()
    expect(names.noteTypes).toEqual([
      { id: '9007199254740992', name: 'a', fields: ['of a'] },
      { id: '9007199254740993', name: 'b', fields: ['of b'] },
    ])
  })

  it('are refused when the note type id is not a whole number', () => {
    expect(read(`INSERT INTO notetypes VALUES (1, 'a'); INSERT INTO fields VALUES ('1', 0, 'x')`)).toThrow('damaged')
  })
})

describe('zstd frames that cannot be checked', () => {
  const plain = new Uint8Array(1000)

  it('refuses a checksum, which the decompressor would skip over', () => {
    const packed = zstdCompressSync(plain, { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
    packed[packed.length - 1] ^= 0xff
    expect(() => decompressBounded(new Uint8Array(packed), MAX_DATABASE_BYTES)).toThrow('checksum')
  })

  it('refuses the reserved block type', () => {
    // Magic, a one-byte content size of 0, then one last block of type 3.
    const frame = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x20, 0, 0b111, 0, 0])
    expect(() => decompressBounded(frame, MAX_DATABASE_BYTES)).toThrow('database inside this file is damaged')
  })
})

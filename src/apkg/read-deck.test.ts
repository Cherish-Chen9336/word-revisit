import { readFileSync } from 'node:fs'
import { constants, crc32, zstdCompressSync } from 'node:zlib'
import sqlite3InitModule, { type Sqlite3Static } from '@sqlite.org/sqlite-wasm'
import { unzipSync, zipSync } from 'fflate'
import { beforeAll, describe, expect, it } from 'vitest'
import { misdeclare, unpack } from '../../tests/helpers/make-deck'
import { readCollection } from './collection'
import { type OpenDatabase, withDatabase } from './database'
import { LIMITS } from './limits'
import { readApkg } from './read-deck'
import { DeckError } from './types'
import { decompressBounded } from './zstd'

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url)))
let sqlite3: Sqlite3Static
beforeAll(async () => {
  sqlite3 = await sqlite3InitModule()
})

const modern = fixture('wr-modern.apkg')
const realDatabase = () => unpack(unzipSync(modern)['collection.anki21b'])
const readBytes = (bytes: Uint8Array) => readApkg(new Blob([new Uint8Array(bytes)]), LIMITS)
const collection = (db: OpenDatabase) => readCollection(db, 'anki21b', LIMITS, () => {})
const withBytes = (database: Uint8Array, at: number, ...values: number[]) => {
  const copy = new Uint8Array(database)
  copy.set(values, at)
  return copy
}
/** The modern export with its real database swapped for another. */
const repackaged = (database: Uint8Array) =>
  zipSync({ ...unzipSync(modern), 'collection.anki21b': new Uint8Array(zstdCompressSync(database)) })

describe('the stand-in "unicase" rule', () => {
  it('is never called by a read', () => {
    withDatabase(sqlite3, realDatabase(), (db) => {
      collection(db)
      expect(db.unicaseCalls()).toBe(0)
    })
  })

  it('fails a read that sorts by name, which the counter notices', () => {
    let calls = 0
    const read = () =>
      withDatabase(sqlite3, realDatabase(), (db) => {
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
  const ids = (input: Uint8Array) => withDatabase(sqlite3, input, (db) => collection(db).notes.map((note) => note.id))

  it('is exported by Anki with both set to 2', () => {
    expect([...realDatabase().subarray(18, 20)]).toEqual([2, 2])
  })

  it.each([1, 2])('reads with both set to %i, leaving the input alone', (value) => {
    const input = withBytes(realDatabase(), 18, value, value)
    const before = new Uint8Array(input)
    expect(ids(input)).toHaveLength(9)
    expect(input).toEqual(before)
  })

  it('leaves the bytes of the chosen file alone', async () => {
    const file = fixture('wr-modern.apkg')
    await readBytes(file)
    expect(file).toEqual(fixture('wr-modern.apkg'))
  })

  it.each([
    ['mixed 1 and 2', () => withBytes(realDatabase(), 18, 1, 2), 'not supported'],
    ['mixed 2 and 1', () => withBytes(realDatabase(), 18, 2, 1), 'not supported'],
    ['both 0', () => withBytes(realDatabase(), 18, 0, 0), 'not supported'],
    ['both 3', () => withBytes(realDatabase(), 18, 3, 3), 'not supported'],
    ['a file shorter than its header', () => realDatabase().subarray(0, 99), 'too short'],
    ['a wrong signature', () => withBytes(realDatabase(), 0, 0), 'not a SQLite database'],
  ])('refuses %s with a plain message', async (_, input, message) => {
    expect(() => ids(input())).toThrow(message)
    await expect(readBytes(repackaged(input()))).rejects.toThrow(message)
  })
})

describe('zip entries that are not what they claim', () => {
  const parts = unzipSync(modern)
  const database = parts['collection.anki21b']
  const deflated = zipSync(parts, { level: 6 })

  it('still reads a zip whose entries are compressed', async () => {
    expect((await readBytes(deflated)).notes).toHaveLength(9)
  })

  it('refuses a "meta" that is longer than declared, although it begins correctly', async () => {
    const zip = zipSync({ ...parts, meta: new Uint8Array([8, 3, ...new Array<number>(40).fill(0)]) }, { level: 6 })
    const start = new Uint8Array([8, 3])
    const lying = misdeclare(misdeclare(zip, 'meta', 'size', 2), 'meta', 'crc', crc32(start))
    await expect(readBytes(lying)).rejects.toThrow('does not match its own description')
  })

  it.each([
    ['meta', 'crc', 0],
    ['collection.anki21b', 'crc', 0],
    ['collection.anki21b', 'size', database.length - 1],
    ['collection.anki21b', 'size', database.length + 1],
    ['collection.anki21b', 'packedSize', 40],
  ] as const)('refuses %s with a wrong %s (%i)', async (name, field, value) => {
    await expect(readBytes(misdeclare(deflated, name, field, value))).rejects.toThrow(DeckError)
  })
})

describe('names and ids', () => {
  const read = (sql: string) => async () => {
    const db = new sqlite3.oo1.DB(':memory:', 'c')
    db.exec(`CREATE TABLE col (ver integer); INSERT INTO col VALUES (18);
      CREATE TABLE decks (id integer PRIMARY KEY, name text);
      CREATE TABLE notetypes (id integer PRIMARY KEY, name text, config blob);
      CREATE TABLE fields (ntid integer, ord integer, name text, PRIMARY KEY (ntid, ord)) WITHOUT ROWID;
      CREATE TABLE templates (ntid integer, ord integer, name text, config blob, PRIMARY KEY (ntid, ord)) WITHOUT ROWID;
      CREATE TABLE notes (id integer PRIMARY KEY, guid text, mid integer, mod integer, tags text, flds text);
      CREATE TABLE cards (id integer PRIMARY KEY, nid integer, did integer, ord integer); ${sql}`)
    const bytes = sqlite3.capi.sqlite3_js_db_export(db)
    db.close()
    return withDatabase(sqlite3, bytes, collection)
  }
  const types = (count: number, length: number) =>
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})
     INSERT INTO notetypes SELECT i, printf('%.${length}c', 'x'), x'' FROM n`

  it('takes 2000 note types and refuses 2001', async () => {
    await expect(read(types(2000, 5))()).resolves.toBeDefined()
    await expect(read(types(2001, 5))()).rejects.toThrow('too many')
  })

  it('takes a name of 500 characters and refuses 501', async () => {
    await expect(read(types(1, 500))()).resolves.toBeDefined()
    await expect(read(types(1, 501))()).rejects.toThrow('too long')
  })

  it('keeps field names with their own note type, for neighbouring ids above 2^53', async () => {
    const found = await read(`INSERT INTO notetypes VALUES (9007199254740992, 'a', x''), (9007199254740993, 'b', x'');
      INSERT INTO fields VALUES (9007199254740993, 0, 'of b'), (9007199254740992, 0, 'of a')`)()
    expect(found.noteTypes.map(({ id, fields }) => [id, fields])).toEqual([
      ['9007199254740992', ['of a']],
      ['9007199254740993', ['of b']],
    ])
  })

  it('refuses a note type id that is not a whole number', async () => {
    await expect(read(`INSERT INTO notetypes VALUES (1, 'a', x''); INSERT INTO fields VALUES ('one', 0, 'x')`)()).rejects.toThrow('damaged')
  })
})

describe('zstd frames that cannot be checked', () => {
  const plain = new Uint8Array(1000)
  const options = { maxBytes: 1024 * 1024 }

  it('refuses a checksum, which the decompressor would skip over', () => {
    const packed = zstdCompressSync(plain, { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
    packed[packed.length - 1] ^= 0xff
    expect(() => decompressBounded(new Uint8Array(packed), options)).toThrow('checksum')
  })

  it('refuses the reserved block type', () => {
    // Magic, a one-byte content size of 0, then one last block of type 3.
    const frame = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x20, 0, 0b111, 0, 0])
    expect(() => decompressBounded(frame, options)).toThrow('database inside this file is damaged')
  })

  it('refuses a stream followed by something that is not one', () => {
    const packed = new Uint8Array([...zstdCompressSync(plain), 1, 2, 3, 4, 5])
    expect(() => decompressBounded(packed, options)).toThrow('damaged')
  })
})

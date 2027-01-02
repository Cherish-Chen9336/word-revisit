// Builds decks for the tests out of Anki's own exports: the database changed by
// SQL, the media list rewritten, the zip put together again.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { crc32, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import sqlite3InitModule, { type Database, type Sqlite3Static } from '@sqlite.org/sqlite-wasm'
import { unzipSync, zipSync } from 'fflate'

export const fixture = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/${name}`))
export const partsOf = (name: string) => unzipSync(fixture(name))
export const pack = (bytes: Uint8Array) => new Uint8Array(zstdCompressSync(bytes))
export const unpack = (bytes: Uint8Array) => new Uint8Array(zstdDecompressSync(bytes))

let engine: Promise<Sqlite3Static> | undefined
export const sqlite = () => (engine ??= sqlite3InitModule())

/** A database changed by the given function, ready to be put back. */
export async function changed(database: Uint8Array, change: (db: Database) => void): Promise<Uint8Array> {
  const { capi, wasm, oo1 } = await sqlite()
  const copy = new Uint8Array(database)
  copy[18] = copy[19] = 1
  const db = new oo1.DB(':memory:', 'c')
  db.checkRc(
    capi.sqlite3_deserialize(
      db.pointer!, 'main', wasm.allocFromTypedArray(copy), copy.length, copy.length,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE,
    ),
  )
  db.checkRc(capi.sqlite3_create_collation_v2(db.pointer!, 'unicase', capi.SQLITE_UTF8, 0, () => 0, 0))
  change(db)
  const out = capi.sqlite3_js_db_export(db)
  db.close()
  return out
}

/** The current export with its real database changed. The decoy stays. */
export async function modernDeck(change: (db: Database) => void, extra: Record<string, Uint8Array> = {}) {
  const parts = partsOf('wr-modern.apkg')
  const database = await changed(unpack(parts['collection.anki21b']), change)
  return zipSync({ ...parts, 'collection.anki21b': pack(database), ...extra })
}

/** The "older versions" export with its database changed. */
export async function legacyDeck(change: (db: Database) => void, extra: Record<string, Uint8Array> = {}) {
  const parts = partsOf('wr-legacy.apkg')
  const database = await changed(parts['collection.anki21'], change)
  return zipSync({ ...parts, 'collection.anki21': database, ...extra })
}

/** "protocol buffers": one numbered value, a whole number or bytes. */
export function protobuf(number: number, value: number | string | Uint8Array): Buffer {
  const varint = (left: number) => {
    const out = []
    for (; left > 127; left = Math.floor(left / 128)) out.push((left % 128) + 128)
    return [...out, left]
  }
  if (typeof value === 'number') return Buffer.from([...varint(number * 8), ...varint(value)])
  const bytes = Buffer.from(value)
  return Buffer.concat([Buffer.from([...varint(number * 8 + 2), ...varint(bytes.length)]), bytes])
}

/** A current export's media list with these names; entry n is the n-th one. */
export function mediaListOf(names: string[]): Uint8Array {
  const entry = (name: string) => protobuf(1, Buffer.concat([protobuf(1, name), protobuf(2, 5), protobuf(3, new Uint8Array(20))]))
  return pack(Buffer.concat(names.map(entry)))
}

/** Where an entry's record in the zip's directory starts. */
export function record(zip: Buffer, name: string): number {
  const at = zip.lastIndexOf(name) - 46
  if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error(`no directory record for ${name}`)
  return at
}

/** Overwrites one 4-byte number in the zip's directory record for an entry. */
export function misdeclare(zip: Uint8Array, name: string, field: 'crc' | 'size' | 'packedSize', value: number) {
  const copy = Buffer.from(zip)
  copy.writeUInt32LE(value >>> 0, record(copy, name) + { crc: 16, packedSize: 20, size: 24 }[field])
  return new Uint8Array(copy)
}

/** A zip of one deflated entry whose compressed bytes are exactly those given. */
export function rawZip(name: string, packed: Uint8Array, plain: Uint8Array): Uint8Array {
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(8, 8)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(8, 10)
  central.writeUInt32LE(crc32(plain), 16)
  central.writeUInt32LE(packed.length, 20)
  central.writeUInt32LE(plain.length, 24)
  central.writeUInt16LE(name.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(46 + name.length, 12)
  end.writeUInt32LE(30 + name.length + packed.length, 16)
  return new Uint8Array(Buffer.concat([local, Buffer.from(name), packed, central, Buffer.from(name), end]))
}

/** The same zip with the larger "zip64" end record that very many entries need. */
export function asZip64(zip: Uint8Array): Uint8Array {
  const source = Buffer.from(zip)
  const end = source.length - 22
  const [entries, length, offset] = [source.readUInt16LE(end + 10), source.readUInt32LE(end + 12), source.readUInt32LE(end + 16)]
  const wide = Buffer.alloc(56)
  wide.writeUInt32LE(0x06064b50, 0)
  wide.writeBigUInt64LE(44n, 4)
  wide.writeBigUInt64LE(BigInt(entries), 24)
  wide.writeBigUInt64LE(BigInt(entries), 32)
  wide.writeBigUInt64LE(BigInt(length), 40)
  wide.writeBigUInt64LE(BigInt(offset), 48)
  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50, 0)
  locator.writeBigUInt64LE(BigInt(end), 8)
  locator.writeUInt32LE(1, 16)
  const tail = Buffer.from(source.subarray(end))
  tail.writeUInt16LE(0xffff, 8)
  tail.writeUInt16LE(0xffff, 10)
  tail.writeUInt32LE(0xffffffff, 12)
  tail.writeUInt32LE(0xffffffff, 16)
  return new Uint8Array(Buffer.concat([source.subarray(0, end), wide, locator, tail]))
}

/**
 * 21 notes. Only the last has a picture from another website; the template they
 * all share has a script and asks for a typed answer.
 */
export function twentyOneNotes() {
  return modernDeck((db) => {
    const basic = "(SELECT mid FROM notes WHERE guid = 'wr-en-0001')"
    db.exec(`DELETE FROM cards WHERE nid IN (SELECT id FROM notes WHERE guid <> 'wr-en-0001');
      DELETE FROM notes WHERE guid <> 'wr-en-0001'`)
    for (let i = 1; i <= 20; i++) {
      db.exec(`INSERT INTO notes SELECT id + ${i}, 'many-${i}', mid, mod, usn, tags,
          'word ${i + 1}' || char(31) || 'meaning', sfld, csum, flags, data FROM notes WHERE guid = 'wr-en-0001';
        INSERT INTO cards SELECT id + ${i}, nid + ${i}, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses,
          left, odue, odid, flags, data FROM cards WHERE nid = (SELECT id FROM notes WHERE guid = 'wr-en-0001') LIMIT 1`)
    }
    db.exec({
      sql: "UPDATE notes SET flds = ? WHERE guid = 'many-20'",
      bind: ['word 21\x1f<img src="https://example.invalid/far.png">'],
    })
    // No styling, so that note 21 is the only thing naming another website.
    const design = db.selectValue(`SELECT config FROM notetypes WHERE id = ${basic}`) as Uint8Array
    db.exec({
      sql: `UPDATE notetypes SET config = ? WHERE id = ${basic}`,
      bind: [new Uint8Array(Buffer.concat([design, protobuf(3, '')]))],
    })
    const template = db.selectValue(`SELECT config FROM templates WHERE ntid = ${basic}`) as Uint8Array
    // The text stored last under a number counts.
    const question = protobuf(1, '{{Front}}<script>window.__wr_pwned=1</script>{{type:Back}}')
    db.exec({
      sql: `UPDATE templates SET config = ? WHERE ntid = ${basic}`,
      bind: [new Uint8Array(Buffer.concat([template, question]))],
    })
  })
}

/**
 * The same zip with one entry's sizes or position stated the "zip64" way: "all
 * ones" in the usual place and the real number in an extra field.
 */
export function zip64Entry(zip: Uint8Array, name: string, fields: ('size' | 'packedSize' | 'local')[]): Uint8Array {
  const source = Buffer.from(zip)
  const at = record(source, name)
  const end = source.length - 22
  const head = 46 + source.readUInt16LE(at + 28) + source.readUInt16LE(at + 30)
  const offsets = { size: 24, packedSize: 20, local: 42 }
  // In the extra field they come in this order, whichever of them are there.
  const wanted = (['size', 'packedSize', 'local'] as const).filter((field) => fields.includes(field))
  const extra = Buffer.alloc(4 + 8 * wanted.length)
  extra.writeUInt16LE(1, 0)
  extra.writeUInt16LE(8 * wanted.length, 2)
  const entry = Buffer.from(source.subarray(at, at + head))
  wanted.forEach((field, i) => {
    extra.writeBigUInt64LE(BigInt(entry.readUInt32LE(offsets[field])), 4 + 8 * i)
    entry.writeUInt32LE(0xffffffff, offsets[field])
  })
  entry.writeUInt16LE(entry.readUInt16LE(30) + extra.length, 30)
  const tail = Buffer.from(source.subarray(end))
  tail.writeUInt32LE(tail.readUInt32LE(12) + extra.length, 12)
  return new Uint8Array(
    Buffer.concat([source.subarray(0, at), entry, extra, source.subarray(at + head, end), tail]),
  )
}

/**
 * A few hundred kilobytes that the engine needs well over 100 MB to open: views
 * take no table pages, and each is read into memory column by column.
 */
export function hugeListOfContents() {
  return modernDeck((db) => {
    const columns = '1,'.repeat(999)
    db.exec('BEGIN')
    for (let i = 0; i < 2000; i++) db.exec(`CREATE VIEW extra_${i} AS SELECT ${columns}1`)
    db.exec('COMMIT')
  })
}

/**
 * The current export with the first note and its note type ("WR Basic", fields
 * Front and Back) made into the card a test needs. Each sound name is given a
 * copy of the test tone, unless it comes with its own bytes; "picture" replaces the test picture.
 */
export function cardDeck({
  css = '',
  question = '{{Front}}',
  answer = '{{FrontSide}}<hr id=answer>{{Back}}',
  front = 'word',
  back = 'meaning',
  sounds = [] as (string | [string, Uint8Array])[],
  deckName = undefined as string | undefined,
} = {}) {
  const parts = partsOf('wr-modern.apkg')
  const tone = unpack(parts['0'])
  const media = [
    ['wr-taberu.wav', tone],
    ['wr-taberu.png', unpack(parts['1'])],
    ...sounds.map((sound) => (typeof sound === 'string' ? [sound, tone] : sound)),
  ] as [string, Uint8Array][]
  const list = media.map(([name, bytes]) =>
    protobuf(1, Buffer.concat([protobuf(1, name), protobuf(2, bytes.length), protobuf(3, createHash('sha1').update(bytes).digest())])),
  )
  const extra = Object.fromEntries(media.map(([, bytes], index) => [String(index), pack(bytes)]))
  return modernDeck(
    (db) => {
      const basic = "(SELECT mid FROM notes WHERE guid = 'wr-en-0001')"
      db.exec({ sql: "UPDATE notes SET flds = ? WHERE guid = 'wr-en-0001'", bind: [`${front}\x1f${back}`] })
      // The value stored last under a number counts.
      const append = (table: string, where: string, ...values: Buffer[]) => {
        const config = db.selectValue(`SELECT config FROM ${table} WHERE ${where}`) as Uint8Array
        db.exec({
          sql: `UPDATE ${table} SET config = ? WHERE ${where}`,
          bind: [new Uint8Array(Buffer.concat([config, ...values]))],
        })
      }
      append('notetypes', `id = ${basic}`, protobuf(3, css))
      append('templates', `ntid = ${basic}`, protobuf(1, question), protobuf(2, answer))
      if (deckName) {
        // The index on names needs Anki's own sorting rule, which is only stood in for here.
        db.exec('DROP INDEX IF EXISTS idx_decks_name')
        db.exec({ sql: 'UPDATE decks SET name = ? WHERE id IN (SELECT did FROM cards)', bind: [deckName] })
      }
    },
    { ...extra, media: pack(Buffer.concat(list)) },
  )
}

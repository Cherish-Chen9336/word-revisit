// Files built to exhaust the device or to slip past the preview.
import { constants, deflateRawSync, zstdCompressSync } from 'node:zlib'
import type { Database } from '@sqlite.org/sqlite-wasm'
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { strToU8, zipSync } from 'fflate'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fixture, hugeListOfContents, legacyDeck, mediaListOf, modernDeck, pack, partsOf, protobuf, rawZip, record, unpack, zip64Entry,
} from '../../tests/helpers/make-deck'
import { withDatabase } from './database'
import { LIMITS, type Limits } from './limits'
import { readMedia } from './media'
import { toPreview } from './preview'
import { readApkg } from './read-deck'
import { openZip } from './zip'
import { decompressBounded } from './zstd'

// Counts what each decompressor is started on and gives back.
const work = vi.hoisted(() => ({ zstd: 0, inflate: 0, inflated: 0 }))
vi.mock('fzstd', async (load) => {
  const real = await load<typeof import('fzstd')>()
  class Counted extends real.Decompress {
    constructor(ondata: (chunk: Uint8Array, final?: boolean) => void) {
      work.zstd++
      super(ondata)
    }
  }
  return { ...real, Decompress: Counted }
})
vi.mock('fflate', async (load) => {
  const real = await load<typeof import('fflate')>()
  class Counted extends real.Inflate {
    constructor(ondata: (chunk: Uint8Array, final: boolean) => void) {
      work.inflate++
      super((chunk, final) => {
        work.inflated += chunk.length
        ondata(chunk, final)
      })
    }
  }
  return { ...real, Inflate: Counted }
})
beforeEach(() => {
  work.zstd = work.inflate = work.inflated = 0
})

const MB = 1024 * 1024
const read = (bytes: Uint8Array, changes: Partial<Limits> = {}) =>
  readApkg(new Blob([new Uint8Array(bytes)]), { ...LIMITS, ...changes })
const modern = () => partsOf('wr-modern.apkg')
const noTimeToWaste = (start: number) => expect(performance.now() - start).toBeLessThan(1500)

describe('the memory budget', () => {
  it('stops a media list at the count limit while reading it', async () => {
    const good = unpack(mediaListOf(['a.png', 'b.png', 'c.png']))
    // What follows the third entry cannot be decoded: a reader must not get that far.
    const media = pack(new Uint8Array([...good, 0x0b]))
    await expect(read(zipSync({ ...modern(), media }), { mediaFiles: 1 })).rejects.toThrow('too many media files')
    const list = strToU8('{"0":"a.png","1":"b.png",oops}')
    const legacy = zipSync({ ...partsOf('wr-legacy.apkg'), media: list })
    await expect(read(legacy, { mediaFiles: 1 })).rejects.toThrow('too many media files')
  })

  it.each([
    ['current', () => zipSync({ ...modern(), media: mediaListOf(Array.from({ length: 20_000 }, (_, i) => `${i}.png`)) })],
    ['older', () => zipSync({
      ...partsOf('wr-legacy.apkg'),
      media: strToU8(JSON.stringify(Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [i, `${i}.png`])))),
    })],
  ])('is charged for the entries of a %s media list', async (_, make) => {
    const zip = make()
    await expect(read(zip, { memoryBytes: zip.length + 3 * MB })).rejects.toThrow('of memory at once')
  })

  it("is charged for a note type's settings before they are taken out", async () => {
    // 4 million tiny values: small in the file, huge if each became an object.
    const zip = await modernDeck((db) =>
      db.exec({
        sql: `UPDATE notetypes SET config = CAST(config || ? AS BLOB)
          WHERE id = (SELECT mid FROM notes WHERE guid = 'wr-en-0001')`,
        bind: [new Uint8Array(8 * MB).map((_, i) => (i % 2 ? 0 : 0x10))],
      }),
    )
    await expect(read(zip, { memoryBytes: zip.length + 56 * MB })).rejects.toThrow('of memory at once')
  })

  it('is charged for an old list of note types before it is parsed', async () => {
    const zip = await legacyDeck((db) => {
      const models = db.selectValue('SELECT models FROM col') as string
      const padding = `{"x":[${'[],'.repeat(200_000)}[]],`
      db.exec({ sql: 'UPDATE col SET models = ?', bind: [models.replace('{', padding)] })
    })
    await expect(read(zip, { memoryBytes: zip.length + 8 * MB })).rejects.toThrow('of memory at once')
  })

  it('is reserved before a deflated current database is taken out of the zip', async () => {
    const zip = zipSync(modern(), { level: 6 })
    const meta = 2
    await expect(read(zip, { memoryBytes: zip.length + meta + 100 })).rejects.toThrow('of memory at once')
    // Only "meta" was unpacked.
    expect(work.inflate).toBe(1)
    expect(work.zstd).toBe(0)
  })

  it('never starts on a stored current database that does not fit', async () => {
    const zip = fixture('wr-modern.apkg')
    await expect(read(zip, { memoryBytes: zip.length + 100 })).rejects.toThrow('of memory at once')
    expect(work).toEqual({ zstd: 0, inflate: 0, inflated: 0 })
  })

  it("covers the decompressor's own window, before it starts", () => {
    const stream = new Uint8Array(
      zstdCompressSync(new Uint8Array(9 * MB), { params: { [constants.ZSTD_c_windowLog]: 26 } }),
    )
    const log: [string, number, number][] = []
    const budget = {
      reserve: (bytes: number) => void log.push(['reserve', bytes, work.zstd]),
      release: (bytes: number) => void log.push(['release', bytes, work.zstd]),
      left: () => Infinity,
    }
    decompressBounded(stream, { maxBytes: 100 * MB, budget })
    expect(log).toEqual([
      ['reserve', 9 * MB, 0],
      ['reserve', 9 * MB, 0],
      ['release', 9 * MB, 1],
    ])
  })
})

describe('a zip entry that expands beyond what it claims', () => {
  it('is stopped while it is being unpacked, not afterwards', () => {
    const plain = new Uint8Array(5 * MB)
    const zip = Buffer.from(rawZip('a', new Uint8Array(deflateRawSync(plain)), plain))
    zip.writeUInt32LE(10, record(zip, 'a') + 24)
    expect(() => openZip(new Uint8Array(zip), 10).read('a', 100 * MB, 'it')).toThrow('does not match')
    // At most what one piece of 1 KB can unpack to.
    expect(work.inflated).toBeLessThan(1.1 * MB)
  })
})

describe('patterns that must stay linear', () => {
  const run = ' '.repeat(100_000)
  it.each([
    ['src=', `src=${run}x`],
    ['src="', `src="${run}x`],
    ['url(', `url(${run}x`],
    ['url("', `url("${run}x`],
    ['<img src=', `<img src=${run}`],
    ['<img ', `<img ${run}`],
    ['an event attribute', `<a onx${run}y`],
  ])('reads a long run of spaces after %s quickly', async (_, field) => {
    const zip = await modernDeck((db) => {
      db.exec({ sql: "UPDATE notes SET flds = ? WHERE guid = 'wr-en-0001'", bind: [`${field}\x1f`] })
    })
    const start = performance.now()
    await read(zip)
    noTimeToWaste(start)
  }, 60_000)

  // Marks of two kinds in turn: putting them in order takes quadratic time.
  const marks = `a${'\u0301\u0316'.repeat(40_000)}`

  it('does not normalise an over-long name in a media list, a field or a request', async () => {
    const list = zipSync({ ...modern(), media: mediaListOf([marks]) })
    const field = await modernDeck((db) =>
      db.exec({ sql: "UPDATE notes SET flds = ? WHERE guid = 'wr-en-0001'", bind: [`[sound:${marks}]\x1f`] }),
    )
    const start = performance.now()
    expect((await read(list)).report.skipped.join()).toContain('longer than 255 bytes')
    expect((await read(field)).report.willNotWork.join()).toContain('missing from the deck')
    await expect(readMedia(fixture('wr-modern.apkg'), [marks])).resolves.toMatchObject({ files: [] })
    noTimeToWaste(start)
  }, 60_000)
})

describe('what "will not work" takes from the notes themselves', () => {
  /** One note type with the given templates, and one note's Back. */
  const deck = (answer: string, back: string, question = '{{Front}}') =>
    modernDeck((db: Database) => {
      const basic = "(SELECT mid FROM notes WHERE guid = 'wr-en-0001')"
      db.exec(`DELETE FROM cards WHERE nid <> (SELECT id FROM notes WHERE guid = 'wr-en-0001');
        DELETE FROM notes WHERE guid <> 'wr-en-0001'`)
      for (const [table, id, number, text] of [['notetypes', 'id', 3, ''], ['templates', 'ntid', 2, answer], ['templates', 'ntid', 1, question]] as const) {
        const config = db.selectValue(`SELECT config FROM ${table} WHERE ${id} = ${basic}`) as Uint8Array
        db.exec({
          sql: `UPDATE ${table} SET config = ? WHERE ${id} = ${basic}`,
          bind: [new Uint8Array(Buffer.concat([config, protobuf(number, text)]))],
        })
      }
      db.exec({ sql: 'UPDATE notes SET flds = ?', bind: [`word\x1f${back}`] })
    })
  const report = async (answer: string, back: string, question?: string) =>
    (await read(await deck(answer, back, question))).report

  it('finds a web picture put together by a template', async () => {
    const { willNotWork } = await report('<img src="{{Back}}">', 'https://example.invalid/a.png')
    expect(willNotWork).toContain('Pictures, styles and links from other websites will not load or open.')
  })

  it('finds a missing picture put together by a template', async () => {
    const { willNotWork } = await report('<img src="{{Back}}.png">', 'gone')
    expect(willNotWork).toContain('1 picture or sound is missing from the deck.')
  })

  it.each([
    ['too long a field', '{{Back}}', 'x'.repeat(300_000), 'This card is too large to show.'],
    ['too many pictures', '{{Back}}', '<img src="wr-taberu.png">'.repeat(11), 'This card has too many pictures to show.'],
    ['too many sounds', '{{Back}}', Array.from({ length: 11 }, (_, i) => `[sound:${i}.mp3]`).join(''), 'This card has too many sounds to show.'],
    [
      'too many media files',
      '{{Back}}',
      // Ten sounds and ten pictures on the answer; the question adds one more picture.
      Array.from({ length: 10 }, (_, i) => `[sound:${i}.mp3]<img src="${i}.png">`).join(''),
      'This card has too much media to load.',
    ],
  ])('counts a card with %s', async (what, answer, back, reason) => {
    const question = what === 'too many media files' ? '<img src="last.png">' : undefined
    const { willNotWork } = await report(answer, back, question)
    expect(willNotWork.join('\n')).toContain(`1 card will not be shown in full: ${reason}`)
  })

  it('says what it does not check', async () => {
    const { unchecked } = (await read(fixture('wr-modern.apkg'))).report
    expect(unchecked.join()).toContain('inside pictures and sounds')
  })

  it('says when there are too many cards to try them all', async () => {
    const zip = await modernDeck((db) => {
      db.exec({ sql: "UPDATE notes SET flds = ? WHERE guid LIKE 'wr-en-000%'", bind: [`w\x1f${'y'.repeat(190_000)}`] })
    })
    const { unchecked } = (await read(zip)).report
    expect(unchecked.join()).not.toContain('cards were tried')
    const many = await modernDeck((db) => {
      db.exec({
        sql: `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400)
          INSERT INTO notes SELECT notes.id + 1000 + i, 'g' || i, mid, mod, usn, tags, 'w' || char(31) || ?,
            sfld, csum, flags, data FROM notes, n WHERE guid = 'wr-en-0001'`,
        bind: ['y'.repeat(190_000)],
      })
      db.exec(`INSERT INTO cards SELECT notes.id, notes.id, c.did, 0, c.mod, c.usn, c.type, c.queue, c.due, c.ivl, c.factor,
        c.reps, c.lapses, c.left, c.odue, c.odid, c.flags, c.data FROM notes, (SELECT * FROM cards LIMIT 1) c WHERE guid LIKE 'g%'`)
    })
    expect((await read(many)).report.unchecked.join()).toMatch(/Only \d+ of 413 cards were tried/)
  }, 60_000)
})

describe('text that is not valid UTF-8', () => {
  const bad = "CAST(x'61ff62' AS TEXT)"
  it.each([
    ["UPDATE notes SET flds = CAST(x'611fff' AS TEXT) WHERE guid = 'wr-en-0001'"],
    [`UPDATE notes SET guid = ${bad} WHERE guid = 'wr-en-0001'`],
    [`UPDATE notes SET tags = ${bad} WHERE guid = 'wr-en-0001'`],
  ])('is damage, not silently replaced: %s', async (sql) => {
    for (const make of [modernDeck, legacyDeck]) {
      await expect(read(await make((db) => db.exec(sql)))).rejects.toThrow('not valid UTF-8')
    }
  })

  it('cannot hide in a database that says its text is UTF-16', async () => {
    const parts = modern()
    const database = unpack(parts['collection.anki21b'])
    database[59] = 2
    await expect(read(zipSync({ ...parts, 'collection.anki21b': pack(database) }))).rejects.toThrow('not supported')
  })

  it('is damage in a name or an old list too', async () => {
    const names = await modernDeck((db) => db.exec(`DROP INDEX IF EXISTS idx_decks_name; UPDATE decks SET name = ${bad} WHERE id = (SELECT did FROM cards ORDER BY id LIMIT 1)`))
    await expect(read(names)).rejects.toThrow('not valid UTF-8')
    const list = await legacyDeck((db) => db.exec("UPDATE col SET decks = CAST(replace(CAST(decks AS BLOB), 'Test', x'ff') AS TEXT)"))
    await expect(read(list)).rejects.toThrow('not valid UTF-8')
  })

  it.each([modernDeck, legacyDeck])('keeps a real replacement character and a leading byte order mark (%o)', async (make) => {
    const field = '\ufeffa\ufffdb'
    const zip = await make((db) => db.exec({ sql: "UPDATE notes SET flds = ? WHERE guid = 'wr-en-0001'", bind: [`${field}\x1f`] }))
    expect((await read(zip)).notes[0].fields).toEqual([field, ''])
  })
})

describe('a zip entry described in the zip64 way', () => {
  const plain = fixture('wr-modern.apkg')

  it.each([
    ['collection.anki2', ['local']],
    ['collection.anki21b', ['size', 'packedSize', 'local']],
    ['media', ['size']],
  ] as const)('is read: %s, %j', async (name, fields) => {
    const deck = await read(zip64Entry(plain, name, [...fields]))
    expect(deck.notes).toHaveLength(9)
    expect(deck.media).toHaveLength(2)
  })

  it('still counts against the limits', async () => {
    const zip = zip64Entry(plain, 'collection.anki21b', ['size', 'packedSize'])
    await expect(read(zip, { databaseBytes: 1024 })).rejects.toThrow('larger than 1 KB')
  })

  it.each([
    ['has no extra field', (zip: Buffer, at: number) => zip.writeUInt32LE(0xffffffff, at + 24)],
    ['has too short an extra field', (zip: Buffer, at: number) => zip.writeUInt32LE(0xffffffff, at + 20)],
    ['points outside the file', (zip: Buffer, at: number) => zip.writeBigUInt64LE(2n ** 60n, at + 46 + 5 + 4)],
    ['has an extra field that runs over', (zip: Buffer, at: number) => zip.writeUInt16LE(900, at + 46 + 5 + 2)],
  ])('is refused as damaged when it %s', (what, spoil) => {
    const source = what === 'has no extra field' ? plain : zip64Entry(plain, 'media', ['size'])
    const zip = Buffer.from(source)
    spoil(zip, record(zip, 'media'))
    expect(() => openZip(new Uint8Array(zip), 100)).toThrow('list of contents does not add up')
  })
})

describe("the database engine's own memory", () => {
  /** Rebuilds a table without its primary key, as "CREATE TABLE ... AS" does. */
  const keyless = (table: string) =>
    `ALTER TABLE ${table} RENAME TO old_; CREATE TABLE ${table} AS SELECT * FROM old_; DROP TABLE old_`

  it.each(['decks', 'notetypes', 'fields', 'templates', 'notes', 'cards'])(
    'is never spent sorting a "%s" table without its primary key',
    async (table) => {
      const zip = await modernDeck((db) => db.exec(keyless(table)))
      await expect(read(zip)).rejects.toThrow('does not have the expected tables')
    },
  )

  it.each(['notes', 'cards'])('nor an older "%s" table', async (table) => {
    const zip = await legacyDeck((db) => db.exec(keyless(table)))
    await expect(read(zip)).rejects.toThrow('does not have the expected tables')
  })

  it.each([
    ['notes', 'flds'],
    ['decks', 'name'],
  ])('refuses a column default, which repeats in every row: %s.%s', async (table, column) => {
    const zip = await modernDeck((db) => {
      db.exec(`DROP INDEX IF EXISTS idx_decks_name; ALTER TABLE ${table} DROP COLUMN ${column};
        ALTER TABLE ${table} ADD COLUMN ${column} text DEFAULT '${'a'.repeat(1000)}'`)
    })
    await expect(read(zip)).rejects.toThrow('does not have the expected tables')
  })

  it('charges for ids as well as names, which need not be numbers', async () => {
    const zip = await modernDeck((db) => {
      db.exec(`DROP TABLE decks;
        CREATE TABLE decks (id integer PRIMARY KEY, name text, mtime_secs, usn, common, kind) WITHOUT ROWID;
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30)
          INSERT INTO decks (id, name) SELECT printf('%.500000c', 'x') || i, 'd' FROM n`)
    })
    await expect(read(zip, { memoryBytes: zip.length + 60 * MB })).rejects.toThrow('of memory at once')
  })

  it('is capped, so a sort cannot grow past it', async () => {
    const engine = await sqlite3InitModule()
    const db = new engine.oo1.DB(':memory:', 'c')
    db.exec(`CREATE TABLE t (x); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
      INSERT INTO t SELECT i FROM n; ALTER TABLE t ADD COLUMN big DEFAULT '${'a'.repeat(200_000)}'`)
    const bytes = engine.capi.sqlite3_js_db_export(db)
    db.close()
    const fresh = await sqlite3InitModule()
    const sort = () =>
      withDatabase(fresh, bytes, (open) => open.each('SELECT big, x FROM t ORDER BY x DESC', () => {}), 16 * MB)
    expect(sort).toThrow('too large to read: its database needs more than 16 MB of working memory')
    // 400 MB of rows were asked for.
    expect(fresh.wasm.heap8u().length).toBeLessThan(48 * MB)
  })

  it('is capped under the usual limits too, whatever makes it grow', async () => {
    const zip = await hugeListOfContents()
    expect(zip.length).toBeLessThan(MB)
    await expect(read(zip)).rejects.toThrow('its database needs more than 64 MB of working memory')
  }, 60_000)

  it('is capped for every read, out of the same budget', async () => {
    // Thousands of tables: the engine's list of them alone takes megabytes.
    const zip = await modernDeck((db) => {
      for (let i = 0; i < 4000; i++) db.exec(`CREATE TABLE extra_${i} (a, b, c, d, e, f, g, h)`)
    })
    const size = unpack(partsOf('wr-modern.apkg')['collection.anki21b']).length + 4000 * 4096
    await expect(read(zip, { memoryBytes: zip.length + 2 * size + 2 * MB })).rejects.toThrow('of working memory')
    expect((await read(zip)).notes).toHaveLength(9)
  }, 30_000)
})

describe('very large styling, such as built-in fonts', () => {
  const font = `@font-face { font-family: wr; src: url(data:font/woff2;base64,${'A'.repeat(1_500_000)}) }`
  const styled = (css: string) =>
    modernDeck((db: Database) => {
      const basic = "(SELECT mid FROM notes WHERE guid = 'wr-en-0001')"
      const config = db.selectValue(`SELECT config FROM notetypes WHERE id = ${basic}`) as Uint8Array
      db.exec({
        sql: `UPDATE notetypes SET config = ? WHERE id = ${basic}`,
        bind: [new Uint8Array(Buffer.concat([config, protobuf(3, css)]))],
      })
    })
  const basic = (deck: Awaited<ReturnType<typeof read>>) => toPreview(deck).cardTypes[0].css

  it('is kept as stored, and shown without the fonts, with a line saying so', async () => {
    const css = `.card { color: red }\n${font}\n.card b { color: blue }`
    const deck = await read(await styled(css))
    expect(deck.noteTypes[0].css).toBe(css)
    expect(basic(deck)).toBe('.card { color: red }\n\n.card b { color: blue }')
    expect(deck.report.willNotWork).toContain('Fonts built into very large deck styling are left out.')
  })

  it('is left out altogether if it is still too large without them', async () => {
    const deck = await read(await styled(`.card { color: red }\n${'.a { color: red }\n'.repeat(10_000)}`))
    expect(basic(deck)).toBe('')
    expect(deck.report.willNotWork.join()).toContain('Styling too large to show is left out')
  })

  it('is looked through in linear time', async () => {
    const deck = await styled('@font-face'.repeat(200_000))
    const start = performance.now()
    expect(basic(await read(deck))).toBe('')
    noTimeToWaste(start)
  })
})

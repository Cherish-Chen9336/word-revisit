// The full reader, check by check (plan, Step 1a).
import { readFileSync } from 'node:fs'
import { constants, deflateRawSync, zstdCompressSync } from 'node:zlib'
import type { Database } from '@sqlite.org/sqlite-wasm'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  asZip64, fixture, legacyDeck, mediaListOf, misdeclare, modernDeck, pack, partsOf, rawZip, record, sqlite, twentyOneNotes,
} from '../../tests/helpers/make-deck'
import { LIMITS, type Limits } from './limits'
import { toPreview } from './preview'
import { readApkg } from './read-deck'
import { DeckError, type DeckData } from './types'
import { openZip } from './zip'
import { decompressBounded } from './zstd'

// Counts what the decompressor is given and gives back.
const zstd = vi.hoisted(() => ({ calls: 0, produced: 0 }))
vi.mock('fzstd', async (load) => {
  const real = await load<typeof import('fzstd')>()
  class Counted extends real.Decompress {
    constructor(ondata: (chunk: Uint8Array, final?: boolean) => void) {
      zstd.calls++
      super((chunk, final) => {
        zstd.produced += chunk.length
        ondata(chunk, final)
      })
    }
  }
  return { ...real, Decompress: Counted }
})
// Notes down which entries of a zip are unpacked.
const unpacked = vi.hoisted(() => [] as string[])
vi.mock('./zip', async (load) => {
  const real = await load<typeof import('./zip')>()
  return {
    openZip: (file: Uint8Array, max: number) => {
      const zip = real.openZip(file, max)
      return {
        ...zip,
        read: (name: string, maxBytes: number, what: string, reserve?: (bytes: number) => void) => {
          const bytes = zip.read(name, maxBytes, what, reserve)
          unpacked.push(name)
          return bytes
        },
      }
    },
  }
})
beforeEach(() => {
  zstd.calls = zstd.produced = 0
  unpacked.length = 0
})

interface Expected {
  decks: { id: string; name: string; directCards: number }[]
  noteTypes: { id: string; name: string; isCloze: boolean; fields: string[]; css: string; templates: object[] }[]
  notes: { id: string; guid: string; tags: string[]; noteType: string; fields: string[] }[]
  cards: { id: string; note: string; deck: string; ord: number }[]
  media: { name: string; size: number }[]
}
const expected = JSON.parse(readFileSync('tests/fixtures/expected.json', 'utf8')) as Expected
const FIXTURES = [
  ['wr-modern.apkg', 'anki21b'],
  ['wr-legacy.apkg', 'anki21'],
  ['wr-old.apkg', 'anki2'],
] as const
const byId = <T extends { id: string }>(items: T[]) => [...items].sort((a, b) => a.id.localeCompare(b.id))

const blob = (bytes: Uint8Array) => new Blob([new Uint8Array(bytes)])
const small = (changes: Partial<Limits>): Limits => ({ ...LIMITS, ...changes })
const read = (bytes: Uint8Array, changes: Partial<Limits> = {}) => readApkg(blob(bytes), small(changes))
/** The message of the read that has to fail. */
async function refusal(bytes: Uint8Array, changes: Partial<Limits> = {}): Promise<string> {
  const error = await read(bytes, changes).then(
    () => {
      throw new Error('the file was read')
    },
    (failed: unknown) => failed,
  )
  expect(error).toBeInstanceOf(DeckError)
  return (error as Error).message
}
const guids = (deck: DeckData) => deck.notes.map((note) => note.guid)
const expectedGuids = expected.notes.map((note) => note.guid)

describe('1. exact contents', () => {
  it.each(FIXTURES)('%s is read as %s, exactly as Anki reports it', async (name, format) => {
    const deck = await read(fixture(name))
    expect(deck.format).toBe(format)
    expect(deck.notes.map(({ id, guid, tags, noteType, fields }) => ({ id, guid, tags, noteType, fields }))).toEqual(expected.notes)
    expect(deck.cards).toEqual(expected.cards.map(({ id, note, deck: owner, ord }) => ({ id, note, deck: owner, position: ord })))
    expect(byId(deck.noteTypes)).toEqual(
      byId(expected.noteTypes).map(({ id, name: title, isCloze, fields, css, templates }) => ({
        id, name: title, isCloze, fields, css, templates,
      })),
    )
    expect(byId(deck.decks)).toEqual(
      byId(expected.decks.filter((item) => item.directCards > 0)).map(({ id, name: title }) => ({ id, name: title })),
    )
    expect(deck.report.skipped).toEqual([])
  })
})

describe('2. the decoy', () => {
  it.each(['wr-modern.apkg', 'wr-legacy.apkg'])('%s gives its 9 real notes', async (name) => {
    expect(guids(await read(fixture(name)))).toEqual(expectedGuids)
  })

  it('is what a reader that picked it would show: one note', async () => {
    const parts = partsOf('wr-modern.apkg')
    const decoy = await read(zipSync({ 'collection.anki2': parts['collection.anki2'], media: strToU8('{}') }))
    expect(decoy.notes).toHaveLength(1)
  })
})

describe('3. chosen by the table, with no fallback', () => {
  const modern = () => partsOf('wr-modern.apkg')
  const database = () => modern()['collection.anki21b']

  it('fails each damaged or unknown file with its own message', async () => {
    const without = modern()
    delete without['collection.anki21b']
    const messages = [
      await refusal(zipSync(without)),
      await refusal(zipSync({ ...modern(), 'collection.anki21b': database().subarray(0, database().length / 2) })),
      await refusal(zipSync({ ...modern(), meta: new Uint8Array([8, 9]) })),
      await refusal(zipSync({ ...modern(), meta: strToU8('junk junk') })),
    ]
    expect(messages).toEqual([
      'This file is damaged: its deck database is missing.',
      'The deck database inside this file is damaged.',
      'This deck was made in a newer format (version 9), which is not supported yet.',
      'This file is damaged: its format note ("meta") cannot be read.',
    ])
  })

  /** Two good databases that differ in one note, so the reader's choice shows. */
  async function both(meta: number[] | undefined) {
    const mark = (guid: string) => (db: Database) => db.exec(`UPDATE notes SET guid = '${guid}' WHERE guid = 'wr-en-0001'`)
    const first = await legacyDeck(mark('from-anki21'))
    const second = await legacyDeck(mark('from-anki2'))
    const parts = unzipSync(first)
    if (meta) parts.meta = new Uint8Array(meta)
    else delete parts.meta
    parts['collection.anki2'] = unzipSync(second)['collection.anki21']
    return guids(await read(zipSync(parts)))[0]
  }

  it.each([
    ['meta version 1', [8, 1], 'from-anki2'],
    ['no meta', undefined, 'from-anki21'],
    ['meta version 2', [8, 2], 'from-anki21'],
  ] as const)('with %s takes the right one of two', async (_, meta, guid) => {
    expect(await both(meta && [...meta])).toBe(guid)
  })

  it('does not take the other database when the named one is missing', async () => {
    const parts = partsOf('wr-legacy.apkg')
    delete parts['collection.anki21']
    expect(await refusal(zipSync(parts))).toBe('This file is damaged: its deck database is missing.')
  })
})

describe('4. fields and ids', () => {
  it.each(FIXTURES)('%s keeps every field as stored', async (name) => {
    const deck = await read(fixture(name))
    const japanese = deck.notes.find((note) => note.guid === 'wr-ja-0002')!
    expect(japanese.fields).toEqual(['日本語', ' 日本語[にほんご]', 'Japanese language', '', ''])
    const hostile = deck.notes.find((note) => note.guid === 'wr-en-0004')!
    expect(hostile.fields[1]).toBe('<img src=x onerror="window.__wr_pwned=1"><script>window.__wr_pwned=1</script>')
  })

  it.each([modernDeck, legacyDeck])('keeps an id too large for an ordinary number (%o)', async (make) => {
    const zip = await make((db) =>
      db.exec(`UPDATE cards SET nid = 9007199254740993 WHERE nid = (SELECT id FROM notes WHERE guid = 'wr-en-0001');
        UPDATE notes SET id = 9007199254740993 WHERE guid = 'wr-en-0001'`),
    )
    const deck = await read(zip)
    const note = deck.notes.find((item) => item.guid === 'wr-en-0001')!
    expect(note.id).toBe('9007199254740993')
    expect(deck.cards.filter((card) => card.note === note.id)).toHaveLength(1)
  })
})

describe('5. deck names and counts', () => {
  it.each(FIXTURES)('%s lists the two decks that have cards', async (name) => {
    const preview = toPreview(await read(fixture(name)))
    expect([...preview.decks].sort((a, b) => a.cards - b.cards)).toEqual([
      { name: 'WR Test::English', cards: 6 },
      { name: 'WR Test::日本語', cards: 7 },
    ])
  })
})

describe('6. cards, not notes', () => {
  it.each(FIXTURES)('%s has every card, each with its note and deck', async (name) => {
    const deck = await read(fixture(name))
    const positions = (guid: string) => {
      const note = deck.notes.find((item) => item.guid === guid)!
      return deck.cards.filter((card) => card.note === note.id).map((card) => card.position).sort()
    }
    for (const guid of ['wr-ja-0001', 'wr-ja-0002', 'wr-ja-0003', 'wr-cl-0001']) expect(positions(guid)).toEqual([0, 1])
    const notes = new Set(deck.notes.map((note) => note.id))
    const decks = new Set(deck.decks.map((item) => item.id))
    expect(deck.cards.filter((card) => !notes.has(card.note) || !decks.has(card.deck))).toEqual([])
  })

  it('leaves out, and says so, a card whose note or deck is not there', async () => {
    const deck = await read(
      await modernDeck((db) =>
        db.exec(`UPDATE cards SET nid = 5 WHERE id = (SELECT MIN(id) FROM cards);
          UPDATE cards SET did = 5 WHERE id = (SELECT MAX(id) FROM cards)`),
      ),
    )
    expect(deck.cards).toHaveLength(11)
    expect(deck.report.skipped).toEqual(['2 card(s) left out: their note, deck or card design is missing from the file.'])
  })
})

describe('7. too big: compressed streams', () => {
  const MB = 1024 * 1024
  const zeros = fixture('zeros-5mb.zst')
  /** zstd that does not state its size, as Anki writes it. */
  const silent = (bytes: Uint8Array) =>
    new Uint8Array(zstdCompressSync(bytes, { params: { [constants.ZSTD_c_contentSizeFlag]: 0 } }))
  const tooLarge = /too large to read: a part of it is larger than 1 MB/

  it.each([
    ['that states its size', zeros],
    ['that does not', silent(new Uint8Array(5 * MB))],
  ])('stops a stream %s near the limit', (_, input) => {
    expect(() => decompressBounded(input, { maxBytes: MB })).toThrow(tooLarge)
    expect(zstd.produced).toBeLessThanOrEqual(MB + 128 * 1024)
  })

  it('refuses a header that asks for 1 GiB without calling the decompressor', () => {
    const stream = new Uint8Array(20)
    // No stated size; window byte 20 << 3 means 2^30.
    stream.set([0x28, 0xb5, 0x2f, 0xfd, 0, 20 << 3, 1, 0, 0])
    expect(() => decompressBounded(stream, { maxBytes: MB })).toThrow('more than 32 MB of memory')
    expect(zstd.calls).toBe(0)
  })

  it('accepts a window of up to 32 MiB, and no more', () => {
    // A window log above the size makes the window the whole content.
    const wide = (length: number) =>
      new Uint8Array(zstdCompressSync(new Uint8Array(length), { params: { [constants.ZSTD_c_windowLog]: 26 } }))
    expect(decompressBounded(wide(9 * MB), { maxBytes: 100 * MB })).toHaveLength(9 * MB)
    expect(() => decompressBounded(wide(33 * MB), { maxBytes: 100 * MB })).toThrow('more than 32 MB of memory')
  })

  it.each([pack, silent])('counts two streams glued together as one (%o)', (compress) => {
    const half = compress(new Uint8Array(600 * 1024))
    expect(() => decompressBounded(half, { maxBytes: MB })).not.toThrow()
    expect(() => decompressBounded(new Uint8Array([...half, ...half]), { maxBytes: MB })).toThrow(tooLarge)
    expect(decompressBounded(new Uint8Array([...half, ...half]), { maxBytes: 2 * MB })).toHaveLength(1200 * 1024)
  })

  it('calls a stream that is cut short damaged', () => {
    expect(() => decompressBounded(zeros.subarray(0, zeros.length - 1), { maxBytes: 100 * MB })).toThrow('damaged')
  })
})

describe('8. too big: everything else, and the total', () => {
  const modern = fixture('wr-modern.apkg')
  const legacy = fixture('wr-legacy.apkg')
  const databaseSize = partsOf('wr-legacy.apkg')['collection.anki21'].length

  it('refuses a file by its size before reading a byte', async () => {
    const arrayBuffer = vi.fn()
    const file = { size: LIMITS.fileBytes + 1, arrayBuffer } as unknown as Blob
    await expect(readApkg(file)).rejects.toThrow('limit for a deck file is 150 MB')
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it.each([
    [{ databaseBytes: 1024 }, 'the database inside it is larger than 1 KB'],
    [{ zipEntries: 3 }, 'more than 3 zip entries'],
    [{ notes: 3 }, 'too many notes (more than 3)'],
    [{ cards: 3 }, 'too many cards (more than 3)'],
    [{ noteFieldsBytes: 10 }, 'fields are larger than 10 bytes'],
    [{ mediaListBytes: 10 }, 'its media list is larger than 10 bytes'],
    [{ mediaFiles: 1 }, 'too many media files (more than 1)'],
  ])('with %o names the limit', async (limit, words) => {
    for (const bytes of [modern, legacy]) expect(await refusal(bytes, limit)).toContain(words)
  })

  it('counts the bytes of a field, not its characters', async () => {
    const zip = await modernDeck((db) => db.exec(`UPDATE notes SET flds = '${'あ'.repeat(200)}' || char(31) WHERE guid = 'wr-en-0001'`))
    expect(await refusal(zip, { noteFieldsBytes: 500 })).toContain('larger than 500 bytes')
  })

  it('stops a zip entry that expands beyond what it claims', async () => {
    const lying = misdeclare(legacy, 'collection.anki21', 'size', 10)
    expect(await refusal(lying)).toContain('does not match its own description')
  })

  it.each([
    ['wr-modern.apkg', modern],
    ['wr-legacy.apkg', legacy],
  ])('%s: refuses file plus database before unpacking the database', async (_, bytes) => {
    const message = await refusal(bytes, { memoryBytes: bytes.length + 100 })
    expect(message).toContain('of memory at once')
    expect(zstd.calls).toBe(0)
    // An older file's database is a zip entry itself: it is not unpacked at all.
    expect(unpacked).not.toContain('collection.anki21')
  })

  it("refuses the engine's copy before the engine opens it", async () => {
    const engine = await sqlite()
    const copy = vi.spyOn(engine.wasm, 'allocFromTypedArray')
    const limits = small({ memoryBytes: legacy.length + databaseSize + 1024 })
    await expect(readApkg(blob(legacy), limits, engine)).rejects.toThrow('of memory at once')
    expect(unpacked).toContain('collection.anki21')
    expect(copy).not.toHaveBeenCalled()
    copy.mockRestore()
  })

  it('counts the records too', async () => {
    const zip = await legacyDeck((db) =>
      db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30000)
        INSERT INTO notes SELECT notes.id + 1000 + i, 'g' || i, mid, mod, usn, tags, flds, sfld, csum, flags, data
        FROM notes, n WHERE guid = 'wr-en-0002'`),
    )
    const memoryBytes = zip.length + 2 * unzipSync(zip)['collection.anki21'].length + 8 * 1024 * 1024
    expect(await refusal(zip, { memoryBytes })).toContain('of memory at once')
    expect((await read(zip, { memoryBytes: memoryBytes + 64 * 1024 * 1024 })).notes).toHaveLength(30_009)
  })

  it('reports media over its own limits without opening it', async () => {
    const one = await read(modern, { mediaFileBytes: 1000 })
    expect(one.report.willNotWork.join()).toContain('Media file too large (more than 1,000 bytes): wr-taberu.wav')
    const all = await read(modern, { allMediaBytes: 16_000 })
    expect(all.report.willNotWork.join()).toContain('this deck cannot be imported')
  })
})

describe('9. a hostile database', () => {
  const tables = 'does not have the expected tables'
  const changes: [string, string, string][] = [
    ['notes is a view', 'ALTER TABLE notes RENAME TO real; CREATE VIEW notes AS SELECT * FROM real', tables],
    ['notes is a virtual table', 'DROP TABLE notes; CREATE VIRTUAL TABLE notes USING fts5(id, guid, mid, mod, tags, flds)', tables],
    ['a table is missing', 'DROP TABLE cards', tables],
    ['a column is missing', 'ALTER TABLE notes DROP COLUMN tags', tables],
    ['the schema is 99', 'UPDATE col SET ver = 99', 'database version that is not supported'],
  ]
  it.each(changes)('fails when %s', async (_, sql, words) => {
    for (const make of [modernDeck, legacyDeck]) {
      expect(await refusal(await make((db) => db.exec(sql)))).toContain(words)
    }
  })

  it('fails on a "__proto__" key among the note types, and pollutes nothing', async () => {
    const zip = await legacyDeck((db) =>
      db.exec(`UPDATE col SET models = '{"__proto__":{"polluted":true},' || substr(models, 2)`),
    )
    expect(await refusal(zip)).toBe('This file is damaged: its list of note types is not valid.')
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined()
  })
})

describe('10. not a deck', () => {
  it('gives each its own message', async () => {
    expect([
      await refusal(strToU8('just some text, renamed to .apkg')),
      await refusal(zipSync({ 'readme.txt': strToU8('hello') })),
      await refusal(new Uint8Array()),
    ]).toEqual([
      'This file is not an Anki deck (.apkg), or it was cut short.',
      'This zip file holds no Anki deck.',
      'This file is empty.',
    ])
  })
})

describe('12. the media list, both styles', () => {
  it.each(FIXTURES)('%s lists both files and opens neither', async (name, format) => {
    const deck = await read(fixture(name))
    expect([...deck.media].sort((a, b) => a.name.localeCompare(b.name))).toEqual(
      expected.media.map((item) => ({ name: item.name, claimedBytes: item.size })),
    )
    expect(unpacked).toEqual([...(name === 'wr-old.apkg' ? [] : ['meta']), `collection.${format}`, 'media'])
    // A current export: the database and the list are zstd, and nothing else.
    expect(zstd.calls).toBe(format === 'anki21b' ? 2 : 0)
  })

  const BAD = ['../evil.png', 'a/b.png', 'line\nbreak.png', 'caf\u00e9.png', 'cafe\u0301.png', `${'n'.repeat(296)}.png`]
  const names = ['good.png', ...BAD]
  const entries = Object.fromEntries(names.map((_, i) => [String(i), new Uint8Array(5)]))
  const lists = {
    'wr-legacy.apkg': strToU8(JSON.stringify(Object.fromEntries(names.map((name, i) => [i, name])))),
    'wr-modern.apkg': mediaListOf(names),
  }

  it.each(Object.entries(lists))('%s: skips and reports each bad name', async (name, media) => {
    const deck = await read(zipSync({ ...partsOf(name), ...entries, media }))
    expect(deck.media.map((item) => item.name)).toEqual(['good.png'])
    const skipped = deck.report.skipped.join('\n')
    expect(skipped).toContain('"../evil.png" left out: its name is a path')
    expect(skipped).toContain('"a/b.png" left out: its name is a path')
    expect(skipped).toContain('"line?break.png" left out: its name has a control character')
    expect(skipped).toContain('same name "caf\u00e9.png"')
    expect(skipped).toContain('longer than 255 bytes')
    expect(deck.report.skipped).toHaveLength(5)
  })

  it('reads a list with gaps, and reports a listed file that is not there', async () => {
    const parts = partsOf('wr-legacy.apkg')
    const media = strToU8('{"0":"wr-taberu.png","5":"five.png","7":"gone.png"}')
    const deck = await read(zipSync({ ...parts, '5': new Uint8Array(3), media }))
    expect(deck.media).toEqual([
      { name: 'wr-taberu.png', claimedBytes: 146 },
      { name: 'five.png', claimedBytes: 3 },
    ])
    expect(deck.report.skipped).toEqual(['Media file "gone.png" is listed but is not in the file.'])
    expect(deck.report.willNotWork).toEqual(expect.arrayContaining(['Missing from the deck: x, wr-taberu.wav']))
  })
})

describe('13. an honest preview', () => {
  it('looks at the whole deck, and shows 20 notes', async () => {
    const preview = toPreview(await read(await twentyOneNotes()))
    expect(preview.counts.notes).toBe(21)
    expect(preview.notes).toHaveLength(20)
    expect(preview.report.willNotWork).toEqual([
      'Scripts (small programs inside cards) will not run.',
      'Not supported yet: the "type" filter.',
      'Pictures, styles and links from other websites will not load or open.',
    ])
  })

  it('does not stall on hostile text', async () => {
    const fields = ['<a on'.repeat(50_000), '<img src="'.repeat(20_000), `<a ${'on'.repeat(100_000)}`, '[sound:'.repeat(20_000)]
    const zip = await modernDeck((db) => db.exec({ sql: 'UPDATE notes SET flds = ? WHERE guid = \'wr-en-0001\'', bind: [`${fields.join('')}\x1f`] }))
    const start = performance.now()
    await read(zip)
    expect(performance.now() - start).toBeLessThan(3000)
  })
})

describe('a zip that is not what it says', () => {
  const plain = strToU8('abcdefgh'.repeat(20))
  const good = new Uint8Array(deflateRawSync(plain))
  const unzip = (packed: Uint8Array) => () => openZip(rawZip('a', packed, plain), 10).read('a', 1000, 'it')

  it('reads a whole deflate stream', () => {
    expect(unzip(good)()).toEqual(plain)
  })

  it.each([
    ['bytes after its end', new Uint8Array([...good, 1, 2, 3])],
    ['no end mark', new Uint8Array([good[0] & ~1, ...good.subarray(1)])],
    ['its last byte missing', good.subarray(0, good.length - 1)],
  ])('refuses a stream with %s', (_, packed) => {
    expect(unzip(packed)).toThrow('does not match')
  })

  const modern = () => Buffer.from(fixture('wr-modern.apkg'))

  it('refuses an entry whose own header names another', async () => {
    const zip = modern()
    zip.write('metb', zip.indexOf('meta'))
    expect(await refusal(new Uint8Array(zip))).toContain('does not match its own description')
  })

  it.each([-1, 1])('refuses a directory whose count is off by %i', async (by) => {
    const zip = modern()
    const end = zip.length - 22
    for (const at of [end + 8, end + 10]) zip.writeUInt16LE(zip.readUInt16LE(at) + by, at)
    expect(await refusal(new Uint8Array(zip))).toContain('list of contents does not add up')
  })

  it('refuses a directory record that runs past the directory', async () => {
    const zip = modern()
    zip.writeUInt16LE(500, record(zip, 'media') + 30)
    expect(await refusal(new Uint8Array(zip))).toContain('list of contents does not add up')
  })

  it('reads the zip64 end record that very many entries need', async () => {
    expect(guids(await read(asZip64(fixture('wr-modern.apkg'))))).toEqual(expectedGuids)
  })
})

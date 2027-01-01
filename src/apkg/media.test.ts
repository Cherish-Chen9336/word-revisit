import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { MAX_CARD_MEDIA_FILES } from './limits'
import { readMedia } from './media'
import { openDeck } from './read-deck'

const fixtures = new URL('../../tests/fixtures/', import.meta.url)
const modern = new Uint8Array(readFileSync(new URL('wr-modern.apkg', fixtures)))
const expected = JSON.parse(readFileSync(new URL('expected.json', fixtures), 'utf8')) as {
  media: { name: string; size: number; sha256: string }[]
  notes: { id: string; noteType: string; fields: string[] }[]
  cards: { note: string; ord: number }[]
  noteTypes: { id: string; isCloze: boolean; fields: string[]; css: string; templates: { question: string; answer: string }[] }[]
}
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('the notes of a current export', () => {
  it('are the ones Anki reports, with their note types', async () => {
    const { notes, cardTypes } = openDeck(await sqlite3InitModule(), modern)
    const found = notes.map((note) => ({ id: note.id, fields: note.fields, card: note.card, type: cardTypes[note.type] }))
    expect(found).toEqual(
      expected.notes.map((note) => {
        const type = expected.noteTypes.find((item) => item.id === note.noteType)!
        const { isCloze, fields, css } = type
        const templates = type.templates.map(({ question, answer }) => ({ question, answer }))
        const ords = expected.cards.filter((card) => card.note === note.id).map((card) => card.ord)
        return { id: note.id, fields: note.fields, card: Math.min(...ords), type: { isCloze, fields, css, templates } }
      }),
    )
  })
})

describe('the media of a card', () => {
  it('gives the files asked for, as Anki stored them, and names the missing', async () => {
    const { files, missing } = await readMedia(modern, ['wr-taberu.wav', 'no.png', 'wr-taberu.png'])
    expect(missing).toEqual(['no.png'])
    expect(files.map(({ name, bytes }) => ({ name, size: bytes.length, sha256: sha256(bytes) }))).toEqual(
      ['wr-taberu.wav', 'wr-taberu.png'].map((name) => expected.media.find((item) => item.name === name)),
    )
  })

  it('refuses a file that is not the one the list describes', async () => {
    const parts = unzipSync(modern)
    for (const size of [16044, 10]) {
      const zip = zipSync({ ...parts, '0': new Uint8Array(zstdCompressSync(new Uint8Array(size))) })
      await expect(readMedia(zip, ['wr-taberu.wav'])).rejects.toThrow('does not match')
    }
  })

  /** The export with a media list of one entry, "a.wav", built by hand. */
  function listing(entry: number[], sha1: number[], first: Uint8Array) {
    const name = [...new TextEncoder().encode('a.wav')]
    const size = [0x10, 0xac, 0x7d] // 16044
    const body = [0x0a, name.length, ...name, ...size, 0x1a, sha1.length, ...sha1, ...entry]
    const media = new Uint8Array(zstdCompressSync(new Uint8Array([0x0a, body.length, ...body])))
    return zipSync({ ...unzipSync(modern), media, '0': first })
  }
  const wav = unzipSync(modern)['0']
  const wavSha1 = [...createHash('sha1').update(zstdDecompressSync(wav)).digest()]
  // Number 255 (the zip entry's number) as one byte of text, not as a whole number.
  const entryAsBytes = [0xfa, 0x0f, 1, 0]

  it('builds a list the reader takes', async () => {
    await expect(readMedia(listing([], wavSha1, wav), ['a.wav'])).resolves.toMatchObject({ missing: [] })
  })

  it('refuses an entry number that is not a whole number', async () => {
    await expect(readMedia(listing(entryAsBytes, wavSha1, wav), ['a.wav'])).rejects.toThrow('media list is not valid')
  })

  it('refuses a checksum of the wrong length before unpacking the file', async () => {
    const notZstd = new Uint8Array([1, 2, 3, 4])
    const zip = listing([], wavSha1.slice(1), notZstd)
    await expect(readMedia(zip, ['a.wav'])).rejects.toThrow('media list is not valid')
  })

  it('refuses a file larger than the limit', async () => {
    const parts = unzipSync(modern)
    const zip = zipSync({ ...parts, '0': new Uint8Array(zstdCompressSync(new Uint8Array(11 * 1024 * 1024))) })
    await expect(readMedia(zip, ['wr-taberu.wav'])).rejects.toThrow('too large')
  })

  it('refuses more files than one card may have', async () => {
    const names = Array.from({ length: MAX_CARD_MEDIA_FILES + 1 }, (_, i) => `${i}.png`)
    await expect(readMedia(modern, names)).rejects.toThrow('too much media')
  })
})

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { LIMITS, MAX_CARD_MEDIA_FILES } from './limits'
import { readMedia } from './media'

const fixtures = new URL('../../tests/fixtures/', import.meta.url)
const modern = new Uint8Array(readFileSync(new URL('wr-modern.apkg', fixtures)))
const expected = JSON.parse(readFileSync(new URL('expected.json', fixtures), 'utf8')) as {
  media: { name: string; size: number; sha256: string }[]
}
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('the media of a card', () => {
  it('gives the files asked for, as Anki stored them, and names the missing', async () => {
    const { files, missing } = await readMedia(modern, ['wr-taberu.wav', 'no.png', 'wr-taberu.png'])
    expect(missing).toEqual(['no.png'])
    expect(files.map(({ name, bytes }) => ({ name, size: bytes.length, sha256: sha256(bytes) }))).toEqual(
      ['wr-taberu.wav', 'wr-taberu.png'].map((name) => expected.media.find((item) => item.name === name)),
    )
  })

  it.each(['wr-legacy.apkg', 'wr-old.apkg'])('gives them from %s too', async (name) => {
    const bytes = new Uint8Array(readFileSync(new URL(name, fixtures)))
    const { files, missing } = await readMedia(bytes, ['wr-taberu.wav', 'wr-taberu.png'])
    expect(missing).toEqual([])
    expect(files.map(({ name: found, bytes: content }) => ({ name: found, size: content.length, sha256: sha256(content) }))).toEqual(
      ['wr-taberu.wav', 'wr-taberu.png'].map((wanted) => expected.media.find((item) => item.name === wanted)),
    )
    // Each has a buffer of its own, which the worker can hand over.
    expect(files.every((file) => file.bytes.buffer.byteLength === file.bytes.length)).toBe(true)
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
    const zip = zipSync({ ...parts, '0': new Uint8Array(zstdCompressSync(new Uint8Array(2048))) })
    const limits = { ...LIMITS, mediaFileBytes: 1024 }
    await expect(readMedia(zip, ['wr-taberu.wav'], limits)).rejects.toThrow('larger than 1 KB')
  })

  it('refuses more files than one card may have', async () => {
    const names = Array.from({ length: MAX_CARD_MEDIA_FILES + 1 }, (_, i) => `${i}.png`)
    await expect(readMedia(modern, names)).rejects.toThrow('too much media')
  })
})

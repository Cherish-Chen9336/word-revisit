import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readMedia } from '../apkg/media'
import { MAX_CARD_PIXELS, pictureSize, refusedPictures } from './pictures'

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((part) => (typeof part === 'string' ? [...part].map((char) => char.charCodeAt(0)) : part)))
const png = (width: number, height: number) => {
  const out = Buffer.from(bytes([0x89], 'PNG\r\n\x1a\n', [0, 0, 0, 13], 'IHDR', [0, 0, 0, 0, 0, 0, 0, 0]))
  out.writeUInt32BE(width, 16)
  out.writeUInt32BE(height, 20)
  return new Uint8Array(out)
}
// The parts of a JPEG. "frame" states a size, "scan" starts the picture data.
const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body]
const frame = (width: number, height: number, marker = 0xc0) =>
  segment(marker, [8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0])
const scan = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]
const jpegOf = (...parts: number[][]) => bytes([0xff, 0xd8], ...parts, [0xff, 0xd9])

/**
 * An 8000 by 8000 JPEG with a 1 by 1 frame header inside an application
 * segment, where a reader that takes a length after "stray" would land.
 */
function hiddenSize(stray: number) {
  const body = new Array<number>(65_533).fill(0)
  // A length read from "FF E0", the two bytes after the stray marker, is 65504.
  const landing = 2 + 2 + 0xffe0
  body.splice(landing - 8, 11, ...frame(1, 1).slice(0, 11))
  return jpegOf([0xff, stray], segment(0xe0, body), frame(8000, 8000), scan)
}

// 300 wide and 200 high in each format.
const jpeg = jpegOf(segment(0xe0, [0, 0]), [0xff, 0xff], frame(300, 200), scan)
const gif = (frameWidth: number, control = [4, 0, 0, 0, 0, 0]) =>
  bytes('GIF89a', [44, 1, 200, 0, 0, 0, 0], [0x21, 0xf9, ...control], [0x2c, 0, 0, 0, 0, frameWidth & 255, frameWidth >> 8, 200, 0, 0], [2, 1, 0, 0], [0x3b])
const little = (value: number, length: number) => Array.from({ length }, (_, i) => (value >> (8 * i)) & 255)
const chunk = (kind: string, body: number[]) => [...bytes(kind, little(body.length, 4), body, body.length % 2 ? [0] : [])]
const riff = (...chunks: number[][]) => bytes('RIFF', [0, 0, 0, 0], 'WEBP', ...chunks)
const extended = (width: number, height: number) => chunk('VP8X', [0, 0, 0, 0, ...little(width - 1, 3), ...little(height - 1, 3)])
const lossy = (width: number, height: number) => chunk('VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, ...little(width, 2), ...little(height, 2)])
const lossless = (width: number, height: number) =>
  chunk('VP8L', [0x2f, ...little((width - 1) | ((height - 1) << 14), 4)])
const animated = (width: number, height: number, inner: number[]) =>
  chunk('ANMF', [0, 0, 0, 0, 0, 0, ...little(width - 1, 3), ...little(height - 1, 3), 0, 0, 0, 0, ...inner])

describe('the size of a picture', () => {
  it.each([
    ['PNG', png(300, 200)],
    ['JPEG', jpeg],
    ['GIF', gif(300)],
    ['WebP, extended', riff(extended(300, 200), lossy(300, 200))],
    ['WebP, lossy', riff(lossy(300, 200))],
    ['WebP, lossless', riff(lossless(300, 200))],
    ['WebP, animated', riff(extended(300, 200), animated(300, 200, lossy(300, 200)))],
    ['progressive JPEG', jpegOf(frame(300, 200, 0xc2), scan, segment(0xc4, [0, 0]), scan)],
  ])('is read from a %s file', (_, file) => expect(pictureSize(file)).toBe(60_000))

  it('is that of a GIF frame larger than the stated screen', () => expect(pictureSize(gif(900))).toBe(180_000))

  it.each([
    ['a marker without a length (01)', 0x01],
    ['a restart marker (D0)', 0xd0],
    ['a stray "FF 00"', 0x00],
  ])('is not taken from a frame header hidden behind %s', (_, stray) => {
    expect(pictureSize(hiddenSize(stray))).toBeUndefined()
  })

  it.each([
    ['a second frame header', jpegOf(frame(1, 1), frame(8000, 8000), scan)],
    ['a frame header after the picture data began', jpegOf(frame(1, 1), scan, frame(8000, 8000), scan)],
    // The first header is 13 bytes and a checksum long; the helper gives 8 of them.
    ['a second PNG header', bytes([...png(1, 1)], [0, 0, 0, 0, 0, 0, 0, 0, 0], [...png(8000, 8000).subarray(8)])],
    ['a GIF control block of the wrong length', gif(300, [1, 0, 0])],
  ])('is not trusted with %s', (_, file) => expect(pictureSize(file)).toBeUndefined())

  it.each([
    ['its stated canvas', riff(extended(1, 1), lossy(8000, 8000))],
    ['a lossless picture', riff(extended(1, 1), lossless(8000, 8000))],
    ['a frame of an animation', riff(extended(1, 1), animated(8000, 8000, lossy(1, 1)))],
    ['the picture inside a frame', riff(extended(1, 1), animated(1, 1, lossy(8000, 8000)))],
  ])('takes the larger where a WebP differs: %s', (_, file) => expect(pictureSize(file)).toBe(64_000_000))

  it('allows an ordinary iPhone photo', () => {
    const { refused } = refusedPictures(new Set(['photo']), [{ name: 'photo', bytes: png(5712, 4284) }])
    expect([...refused]).toEqual([])
  })

  it('is read from the picture Anki stored', () => {
    const deck = new Uint8Array(readFileSync(new URL('../../tests/fixtures/wr-modern.apkg', import.meta.url)))
    return readMedia(deck, ['wr-taberu.png']).then(({ files }) => expect(pictureSize(files[0].bytes)).toBe(64 * 64))
  })

  it.each([
    ['SVG', bytes('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['BMP', bytes('BM', [0, 0, 0, 0])],
    ['a PNG cut short', png(300, 200).subarray(0, 20)],
    ['a PNG of no width', png(0, 200)],
    ['a JPEG without a frame', bytes([0xff, 0xd8, 0xff, 0xd9])],
    ['nothing', new Uint8Array()],
  ])('is unknown for %s', (_, file) => expect(pictureSize(file)).toBeUndefined())

  it('is capped for a card as a whole, not for each picture', () => {
    const half = png(MAX_CARD_PIXELS / 4000, 2000)
    const files = ['a', 'b', 'c', 'sound'].map((name) => ({ name, bytes: half }))
    const { refused, notes } = refusedPictures(new Set(['a', 'b', 'c']), files)
    expect([...refused]).toEqual(['c'])
    expect(notes).toEqual(['1 picture is too large to show.'])
  })
})

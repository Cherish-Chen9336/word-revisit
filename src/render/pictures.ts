// A picture's file can be tiny and still ask for a huge amount of memory once
// opened. Its size in pixels is read from its first bytes, before the browser
// gets an address for it. A format that cannot be measured is not shown.

/** All the pictures of one card together. Opened, a pixel takes about 4 bytes. */
export const MAX_CARD_PIXELS = 30_000_000

/**
 * Width times height of a PNG, JPEG, GIF or WebP file, or undefined for anything
 * else. Wherever the browser's decoder might read the file differently than
 * this does, the answer is the larger size or undefined, never the smaller one.
 */
export function pictureSize(bytes: Uint8Array): number | undefined {
  const byte = (at: number) => bytes[at] ?? 0
  const big = (at: number, length: number) => {
    let value = 0
    for (let i = 0; i < length; i++) value = value * 256 + byte(at + i)
    return value
  }
  const little = (at: number, length: number) => {
    let value = 0
    for (let i = length - 1; i >= 0; i--) value = value * 256 + byte(at + i)
    return value
  }
  const text = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length))
  const area = (width: number, height: number) => (width > 0 && height > 0 ? width * height : undefined)

  if (big(0, 4) === 0x89504e47 && big(4, 4) === 0x0d0a1a0a && big(8, 4) === 13 && text(12, 4) === 'IHDR') return png()
  if (big(0, 2) === 0xffd8) return jpeg()
  if (text(0, 6) === 'GIF87a' || text(0, 6) === 'GIF89a') return gif()
  if (text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') return webp()
  return undefined

  /** The size is in the first part, and no later part may state another. */
  function png() {
    for (let at = 33; at + 8 <= bytes.length && text(at + 4, 4) !== 'IEND'; at += 12 + big(at, 4)) {
      if (text(at + 4, 4) === 'IHDR') return undefined
    }
    return area(big(16, 4), big(20, 4))
  }

  /**
   * Walks the whole of the first picture in the file. Only markers known to be
   * followed by a length are stepped over, and there must be exactly one "start
   * of frame", before the picture data: that one states the size.
   */
  function jpeg() {
    let at = 2
    let size: number | undefined
    let scanned = false
    while (at + 1 < bytes.length) {
      if (byte(at) !== 0xff) {
        // Only picture data, after a "start of scan", may be other bytes.
        if (!scanned) return undefined
        at++
        continue
      }
      const marker = byte(at + 1)
      // Extra "FF" bytes may pad a marker.
      if (marker === 0xff) at++
      // Inside picture data these are part of it and have no length.
      else if (scanned && (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd7))) at += 2
      // The end. What follows, such as a phone's second picture, is not decoded.
      else if (scanned && marker === 0xd9) break
      else {
        const length = big(at + 2, 2)
        const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
        const other =
          marker === 0xc4 || marker === 0xcc || marker === 0xda || marker === 0xdb || marker === 0xdd ||
          (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe
        if (length < 2 || !(frame || other)) return undefined
        if (frame) {
          if (size !== undefined || scanned) return undefined
          size = area(big(at + 7, 2), big(at + 5, 2))
          if (size === undefined) return undefined
        }
        if (marker === 0xda) {
          if (size === undefined) return undefined
          scanned = true
        }
        at += 2 + length
      }
    }
    return scanned ? size : undefined
  }

  /** A frame may be larger than the screen size the file states, so all are looked at. */
  function gif() {
    let width = little(6, 2)
    let height = little(8, 2)
    const colours = (flags: number) => (flags & 128 ? 3 << ((flags & 7) + 1) : 0)
    let at = 13 + colours(byte(10))
    const skipBlocks = () => {
      while (at < bytes.length && byte(at) !== 0) at += byte(at) + 1
      at++
    }
    while (at < bytes.length) {
      if (byte(at) === 0x3b) break
      if (byte(at) === 0x21) {
        // Some decoders read a frame's control block as 4 bytes whatever it says.
        if (byte(at + 1) === 0xf9 && (byte(at + 2) !== 4 || byte(at + 7) !== 0)) return undefined
        at += 2
        skipBlocks()
      } else if (byte(at) === 0x2c && at + 10 <= bytes.length) {
        width = Math.max(width, little(at + 1, 2) + little(at + 5, 2))
        height = Math.max(height, little(at + 3, 2) + little(at + 7, 2))
        at += 11 + colours(byte(at + 9))
        skipBlocks()
      } else return undefined
    }
    return area(width, height)
  }

  /**
   * The canvas, every animation frame and every picture inside may each state a
   * size. The largest counts, and there has to be a picture to read.
   */
  function webp() {
    let largest = 0
    let pictures = 0
    const measure = (width: number, height: number) => {
      largest = Math.max(largest, width * height)
    }
    for (let at = 12; at + 8 <= bytes.length; ) {
      const kind = text(at, 4)
      const length = little(at + 4, 4)
      const body = at + 8
      if (kind === 'VP8X') {
        if (body + 10 > bytes.length) return undefined
        measure(little(body + 4, 3) + 1, little(body + 7, 3) + 1)
      } else if (kind === 'ANMF') {
        if (body + 16 > bytes.length) return undefined
        measure(little(body + 6, 3) + 1, little(body + 9, 3) + 1)
        // The frame's own parts follow its 16 bytes, and are read like the others.
        at = body + 16
        continue
      } else if (kind === 'VP8 ') {
        const [width, height] = [little(body + 6, 2) & 0x3fff, little(body + 8, 2) & 0x3fff]
        if (big(body + 3, 3) !== 0x9d012a || !width || !height) return undefined
        measure(width, height)
        pictures++
      } else if (kind === 'VP8L') {
        if (byte(body) !== 0x2f || body + 5 > bytes.length) return undefined
        const both = little(body + 1, 4)
        measure((both & 0x3fff) + 1, ((both >>> 14) & 0x3fff) + 1)
        pictures++
      }
      // Parts are padded to an even length.
      at = body + length + (length % 2)
    }
    return pictures ? largest : undefined
  }
}

/** Which of a card's media must not be shown, and what to say about each. */
export function refusedPictures(pictures: Set<string>, files: { name: string; bytes: Uint8Array }[]) {
  const refused = new Set<string>()
  let unknown = 0
  let large = 0
  let total = 0
  for (const { name, bytes } of files) {
    if (!pictures.has(name)) continue
    const size = pictureSize(bytes)
    if (size !== undefined && total + size <= MAX_CARD_PIXELS) {
      total += size
      continue
    }
    refused.add(name)
    if (size === undefined) unknown++
    else large++
  }
  // Counted, not named: a deck's file names are long and say nothing to a reader.
  const notes: string[] = []
  const say = (count: number, what: string) =>
    count && notes.push(`${count} ${count === 1 ? 'picture is' : 'pictures are'} ${what}.`)
  say(unknown, 'in a format that is not recognised')
  say(large, 'too large to show')
  return { refused, notes }
}

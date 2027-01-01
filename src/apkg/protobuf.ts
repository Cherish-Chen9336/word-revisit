// Just enough of Google's "protocol buffers" format, which Anki uses for the
// settings and the media list inside a current deck: a run of numbered values.
// They are handed out one at a time and nothing is collected: a few megabytes
// can hold millions of values, and the caller keeps only what it wants.
import { DeckError } from './types'

const damaged = () => new DeckError('This file is damaged: a part of it cannot be decoded.')

/** Calls "field" with each number and its value: a whole number or bytes. Fixed-size values are skipped. */
export function protobufEach(data: Uint8Array, field: (number: number, value: number | Uint8Array) => void): void {
  let at = 0
  const varint = () => {
    let value = 0
    // A value is at most 10 bytes. Large ones lose precision, and none used here is large.
    for (let i = 0; i < 10; i++) {
      if (at >= data.length) throw damaged()
      const byte = data[at++]
      value += (byte & 127) * 2 ** (7 * i)
      if (byte < 128) return value
    }
    throw damaged()
  }
  const take = (length: number) => {
    if (length > data.length - at) throw damaged()
    at += length
    return data.subarray(at - length, at)
  }
  while (at < data.length) {
    const key = varint()
    const number = Math.floor(key / 8)
    const wire = key % 8
    if (wire === 0) field(number, varint())
    else if (wire === 2) field(number, take(varint()))
    else if (wire === 1) take(8)
    else if (wire === 5) take(4)
    else throw damaged()
  }
}

/** The value stored under a number (the last one counts). */
export function protobufValue(data: Uint8Array, wanted: number): number | Uint8Array | undefined {
  let found: number | Uint8Array | undefined
  protobufEach(data, (number, value) => {
    if (number === wanted) found = value
  })
  return found
}

// A leading byte order mark is part of the text, and is kept.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** Bytes that have to be text. Anything else is damage, never quietly replaced. */
export function utf8(bytes: Uint8Array): string {
  try {
    return decoder.decode(bytes)
  } catch {
    throw new DeckError('This file is damaged: some of its text is not valid UTF-8.')
  }
}

/** The text stored under a number, or "" if there is none. */
export function protobufText(data: Uint8Array, wanted: number): string {
  const value = protobufValue(data, wanted)
  if (value === undefined) return ''
  if (typeof value === 'number') throw damaged()
  return utf8(value)
}

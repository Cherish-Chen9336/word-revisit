// Just enough of Google's "protocol buffers" format, which Anki uses for the
// settings and the media list inside a current deck: a run of numbered values.
import { DeckError } from './types'

const damaged = () => new DeckError('This file is damaged: a part of it cannot be decoded.')

/** Each number with its value: a whole number or bytes. Fixed-size values are skipped. */
export function protobufFields(data: Uint8Array): [number, number | Uint8Array][] {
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
  const found: [number, number | Uint8Array][] = []
  while (at < data.length) {
    const key = varint()
    const number = Math.floor(key / 8)
    const wire = key % 8
    if (wire === 0) found.push([number, varint()])
    else if (wire === 2) found.push([number, take(varint())])
    else if (wire === 1) take(8)
    else if (wire === 5) take(4)
    else throw damaged()
  }
  return found
}

const decoder = new TextDecoder('utf-8', { fatal: true })

/** The text stored under a number (the last one counts), or "" if there is none. */
export function protobufText(data: Uint8Array, wanted: number): string {
  const value = protobufFields(data).findLast(([number]) => number === wanted)?.[1]
  if (value === undefined) return ''
  if (typeof value === 'number') throw damaged()
  try {
    return decoder.decode(value)
  } catch {
    throw damaged()
  }
}

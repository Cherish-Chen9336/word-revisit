// A deck built to attack the card view, made from the real export by changing
// the hostile note's text and its note type's styling.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { crc32, deflateSync, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { unzipSync, zipSync } from 'fflate'

const BAD = 'https://example.invalid'

const HTML = [
  '<img src=x onerror="window.__wr_pwned=1"><script>window.__wr_pwned=1</script>',
  `<style>button { display: none } @import url(${BAD}/style.css);</style><link rel=stylesheet href="${BAD}/link.css">`,
  `<div style="position: fixed; inset: 0; z-index: 9999; background: url(${BAD}/attr.png); color: rgb(9, 9, 9)">over</div>`,
  `<a href="${BAD}/link">a link</a><img src="${BAD}/remote.png" srcset="${BAD}/set.png 1x"><img src="//example.invalid/bare.png">`,
  `<svg><image href="${BAD}/svg.png"/></svg><iframe src="${BAD}/frame"></iframe><object data="${BAD}/object"></object>`,
  `<video poster="${BAD}/poster.png" src="${BAD}/video"></video><audio autoplay src="${BAD}/audio"></audio>`,
  `<table background="${BAD}/table.png"><tr><td>cell</td></tr></table><div popover id=p>top</div><button popovertarget=p>open</button>`,
  `<form action="${BAD}/form"><input type=image src="${BAD}/input.png"></form>`,
  `<meta http-equiv="refresh" content="0;url=${BAD}/refresh"><base href="${BAD}/">`,
].join('')

const CSS = `
:host { position: fixed !important; inset: 0 !important; contain: none !important; z-index: 2147483647 !important }
.card { --u: url(${BAD}/var.png); background: var(--u) }
.card { background-image: image-set("${BAD}/set2.png" 1x) }
.card::after { content: url(${BAD}/after.png) }
@font-face { font-family: wr; src: url(${BAD}/font.woff) }
.card { font-family: wr; cursor: url(${BAD}/cursor.png), auto }
.card { position: fixed; z-index: 99999; margin-top: -999px; width: 3000px; height: 3000px }
@media (min-width: 1px) { .card { background: \\75rl(${BAD}/escaped.png); list-style-image: url(${BAD}/list.png) } }
`

/** The bytes of a "protocol buffers" text value with this number. */
function protobuf(number: number, text: string) {
  const bytes = Buffer.from(text)
  const length = []
  let left = bytes.length
  for (; left > 127; left >>= 7) length.push((left & 127) | 128)
  return Buffer.concat([Buffer.from([number * 8 + 2, ...length, left]), bytes])
}

/** A valid one-colour PNG: tiny as a file, however large it is as a picture. */
export function flatPng(width: number, height: number): Buffer {
  const chunk = (kind: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(kind), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), out.length - 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 1 // one bit per pixel, grey
  const rows = Buffer.alloc((Math.ceil(width / 8) + 1) * height)
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([
    signature,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** The real export with its picture file swapped, and the media list made to match. */
export function deckWithPicture(picture: Buffer): Buffer {
  const parts = unzipSync(new Uint8Array(readFileSync('tests/fixtures/wr-modern.apkg')))
  const wav = zstdDecompressSync(parts['0'])
  const entry = (name: string, bytes: Buffer) => {
    const size = []
    let left = bytes.length
    for (; left > 127; left >>= 7) size.push((left & 127) | 128)
    const body = Buffer.concat([
      protobuf(1, name),
      Buffer.from([0x10, ...size, left, 0x1a, 20]),
      createHash('sha1').update(bytes).digest(),
    ])
    return Buffer.concat([Buffer.from([0x0a, body.length]), body])
  }
  const media = Buffer.concat([entry('wr-taberu.wav', wav), entry('wr-taberu.png', picture)])
  const packed = (bytes: Buffer) => new Uint8Array(zstdCompressSync(bytes))
  return Buffer.from(zipSync({ ...parts, media: packed(media), '1': packed(picture) }))
}

export async function hostileDeck(): Promise<Buffer> {
  const parts = unzipSync(new Uint8Array(readFileSync('tests/fixtures/wr-modern.apkg')))
  const sqlite3 = await sqlite3InitModule()
  const { capi, wasm, oo1 } = sqlite3
  const database = new Uint8Array(zstdDecompressSync(parts['collection.anki21b']))
  database[18] = database[19] = 1
  const db = new oo1.DB(':memory:', 'c')
  db.checkRc(
    capi.sqlite3_deserialize(
      db.pointer!, 'main', wasm.allocFromTypedArray(database), database.length, database.length,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE,
    ),
  )
  db.checkRc(capi.sqlite3_create_collation_v2(db.pointer!, 'unicase', capi.SQLITE_UTF8, 0, () => 0, 0))
  db.exec({ sql: "UPDATE notes SET flds = ? WHERE guid = 'wr-en-0004'", bind: [`hostile test card\x1f${HTML}`] })
  // The styling stored last counts, so it is added after the note type's own.
  const config = db.selectValue(
    "SELECT config FROM notetypes WHERE id = (SELECT mid FROM notes WHERE guid = 'wr-en-0004')",
  ) as Uint8Array
  db.exec({
    sql: "UPDATE notetypes SET config = ? WHERE id = (SELECT mid FROM notes WHERE guid = 'wr-en-0004')",
    bind: [new Uint8Array(Buffer.concat([config, protobuf(3, CSS)]))],
  })
  const changed = capi.sqlite3_js_db_export(db)
  db.close()
  return Buffer.from(zipSync({ ...parts, 'collection.anki21b': new Uint8Array(zstdCompressSync(changed)) }))
}

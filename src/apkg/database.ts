// Opens a deck's database with the official SQLite engine, read-only.
import type { Database, Sqlite3Static, SqlValue } from '@sqlite.org/sqlite-wasm'
import { MAX_VALUE_BYTES, size } from './limits'
import { DeckError } from './types'

const HEADER_BYTES = 100
const SIGNATURE = 'SQLite format 3\0'

/**
 * Refuses what is not a database we can open. Bytes 18 and 19 say whether it
 * uses a "write-ahead log" (2) or not (1). Bytes 56 to 59 say how its text is
 * stored: 1 is UTF-8, the only kind read here.
 */
function checkHeader(bytes: Uint8Array) {
  if (bytes.length < HEADER_BYTES) throw new DeckError('This deck database is too short to be one.')
  if ([...SIGNATURE].some((char, i) => bytes[i] !== char.charCodeAt(0))) {
    throw new DeckError('This deck database is not a SQLite database.')
  }
  const [write, read] = [bytes[18], bytes[19]]
  const utf8Text = bytes[56] === 0 && bytes[57] === 0 && bytes[58] === 0 && bytes[59] === 1
  if (write !== read || (write !== 1 && write !== 2) || !utf8Text) {
    throw new DeckError('This deck database is stored in a way that is not supported.')
  }
}

export interface OpenDatabase {
  /** Runs one of the reader's own fixed queries. Never text from a file. */
  each(sql: string, row: (row: SqlValue[]) => void): void
  /** The same, collected. For answers that are known to be short. */
  rows(sql: string, max?: number): SqlValue[][]
  /** How often the engine asked the stand-in "unicase" rule to compare two names. */
  unicaseCalls(): number
}

/**
 * Newer Anki databases sort names with a rule, "unicase", that only Anki has.
 * The stand-in lets the engine open them. Its order is not Anki's, so a read
 * that used it at all is not trusted and fails.
 */
export function withDatabase<T>(
  sqlite3: Sqlite3Static,
  bytes: Uint8Array,
  read: (db: OpenDatabase) => T,
  /**
   * Caps everything the engine holds at the database plus this. The cap belongs
   * to the engine, not to this database, and can only ever be lowered: give a
   * capped read an engine of its own.
   */
  workingBytes?: number,
): T {
  const { capi, wasm, oo1 } = sqlite3
  checkHeader(bytes)
  const db: Database = new oo1.DB(':memory:', 'c')
  try {
    if (workingBytes !== undefined) {
      // A hostile database can make one query sort or copy without end. Nothing
      // is put on disk, so all of it counts towards the cap.
      db.exec(`PRAGMA temp_store = MEMORY; PRAGMA cache_size = -2000;
        PRAGMA hard_heap_limit = ${bytes.length + Math.floor(workingBytes)}`)
    }
    // The engine's own copy. A database in memory cannot use a write-ahead log,
    // so the copy says it has none; the bytes given to us are left as they are.
    const pointer = wasm.allocFromTypedArray(bytes)
    wasm.heap8u().fill(1, Number(pointer) + 18, Number(pointer) + 20)
    // The engine frees the copy when the database closes, or now if this fails.
    db.checkRc(
      capi.sqlite3_deserialize(
        db.pointer!, 'main', pointer, bytes.length, bytes.length,
        capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_READONLY,
      ),
    )
    let calls = 0
    db.checkRc(
      capi.sqlite3_create_collation_v2(
        db.pointer!, 'unicase', capi.SQLITE_UTF8, 0,
        (_, length1, _text1, length2) => {
          calls++
          return length1 - length2
        },
        0,
      ),
    )
    capi.sqlite3_limit(db.pointer!, capi.SQLITE_LIMIT_LENGTH, MAX_VALUE_BYTES)
    db.exec('PRAGMA trusted_schema = OFF')

    const each: OpenDatabase['each'] = (sql, row) => {
      db.exec({ sql, rowMode: 'array', callback: (values) => void row(values) })
    }
    const result = read({
      each,
      rows(sql, max = 10_000) {
        const rows: SqlValue[][] = []
        each(sql, (row) => {
          if (rows.length >= max) throw new DeckError('This deck is too large to read: a list in it is too long.')
          rows.push(row)
        })
        return rows
      },
      unicaseCalls: () => calls,
    })
    if (calls > 0) throw new DeckError('This deck could not be read safely (a name was compared).')
    return result
  } catch (error) {
    if (error instanceof DeckError) throw error
    console.error(error)
    if (error instanceof Error && (error.name === 'WasmAllocError' || /out of memory|SQLITE_NOMEM/i.test(error.message))) {
      const working = Math.ceil((workingBytes ?? 0) / (1024 * 1024))
      throw new DeckError(`This deck is too large to read: its database needs more than ${working} MB of working memory.`)
    }
    if (error instanceof Error && /too big/i.test(error.message)) {
      throw new DeckError(`This deck is too large to read: one value in it is larger than ${size(MAX_VALUE_BYTES)}.`)
    }
    throw new DeckError('The deck database inside this file is damaged.')
  } finally {
    db.close()
  }
}

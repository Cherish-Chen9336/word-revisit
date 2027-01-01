// Opens a deck's database with the official SQLite engine, read-only.
import type { Database, Sqlite3Static, SqlValue } from '@sqlite.org/sqlite-wasm'
import { MAX_QUERY_CHARS, MAX_ROWS, MAX_VALUE_BYTES } from './limits'
import { DeckError } from './types'

const HEADER_BYTES = 100
const SIGNATURE = 'SQLite format 3\0'

/**
 * A copy of the database ready for the engine. Bytes 18 and 19 say whether it
 * uses a "write-ahead log" (2) or not (1); a database in memory cannot use one.
 */
export function prepareDatabase(bytes: Uint8Array): Uint8Array {
  if (bytes.length < HEADER_BYTES) throw new DeckError('This deck database is too short to be one.')
  if ([...SIGNATURE].some((char, i) => bytes[i] !== char.charCodeAt(0))) {
    throw new DeckError('This deck database is not a SQLite database.')
  }
  const [write, read] = [bytes[18], bytes[19]]
  if (write !== read || (write !== 1 && write !== 2)) {
    throw new DeckError('This deck database is stored in a way that is not supported.')
  }
  const copy = new Uint8Array(bytes)
  copy[18] = copy[19] = 1
  return copy
}

export interface OpenDatabase {
  /** Runs one of the reader's own fixed queries. Never text from a file. */
  rows(sql: string): SqlValue[][]
  /** How often the engine asked the stand-in "unicase" rule to compare two names. */
  unicaseCalls(): number
}

/**
 * Newer Anki databases sort names with a rule, "unicase", that only Anki has.
 * The stand-in lets the engine open them. Its order is not Anki's, so a read
 * that used it at all is not trusted and fails.
 */
export function withDatabase<T>(sqlite3: Sqlite3Static, bytes: Uint8Array, read: (db: OpenDatabase) => T): T {
  const { capi, wasm, oo1 } = sqlite3
  const copy = prepareDatabase(bytes)
  const db: Database = new oo1.DB(':memory:', 'c')
  try {
    const pointer = wasm.allocFromTypedArray(copy)
    // The engine frees the copy when the database closes, or now if this fails.
    db.checkRc(
      capi.sqlite3_deserialize(
        db.pointer!, 'main', pointer, copy.length, copy.length,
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

    const result = read({
      rows(sql) {
        const rows: SqlValue[][] = []
        let chars = 0
        db.exec({
          sql,
          rowMode: 'array',
          callback: (row) => {
            for (const value of row) {
              if (typeof value === 'string' || value instanceof Uint8Array) chars += value.length
            }
            if (rows.length >= MAX_ROWS || chars > MAX_QUERY_CHARS) throw new DeckError('This deck is too large to read.')
            rows.push(row)
          },
        })
        return rows
      },
      unicaseCalls: () => calls,
    })
    if (calls > 0) throw new DeckError('This deck could not be read safely (a name was compared).')
    return result
  } finally {
    db.close()
  }
}

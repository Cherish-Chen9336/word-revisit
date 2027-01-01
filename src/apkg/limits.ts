// A deck file is untrusted: these stop a read before it can exhaust the device.
export const MAX_FILE_BYTES = 200 * 1024 * 1024
export const MAX_DATABASE_BYTES = 100 * 1024 * 1024
/** How much earlier output a zstd stream may ask the decompressor to keep. */
export const MAX_ZSTD_WINDOW_BYTES = 8 * 1024 * 1024
export const MAX_ROWS = 10_000
export const MAX_VALUE_BYTES = 1024 * 1024
/** Decks, and note types, one file may list: the screen shows all of them at once. */
export const MAX_NAMES = 2000
export const MAX_NAME_LENGTH = 500
/** All the text one database query may give back. */
export const MAX_QUERY_CHARS = 2 * 1024 * 1024
export const TIME_LIMIT_MS = 60_000

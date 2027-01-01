// How big JSON text is, found out before it is parsed: a few bytes of "[],"
// become an object each.

/** Memory one parsed value may take, beyond its text. A generous guess. */
const VALUE_BYTES = 100

export interface JsonShape {
  /** What parsing it may take. */
  bytes: number
  /** Entries of the outermost object or list, if it has any. */
  entries: number
  /** How deeply objects and lists sit inside each other. */
  depth: number
}

/**
 * One pass over the text. Stops, with the number so far, as soon as there are
 * more than maxEntries entries.
 */
export function jsonShape(text: string, maxEntries: number): JsonShape {
  let values = 1
  let entries = 1
  let depth = 0
  let deepest = 0
  for (let at = 0; at < text.length && entries <= maxEntries; at++) {
    const char = text[at]
    if (char === '"') {
      // Nothing inside quoted text counts.
      for (at++; at < text.length && text[at] !== '"'; at++) if (text[at] === '\\') at++
    } else if (char === '{' || char === '[') {
      values++
      deepest = Math.max(deepest, ++depth)
    } else if (char === '}' || char === ']') depth--
    else if (char === ',') {
      values++
      if (depth === 1) entries++
    }
  }
  return { bytes: values * VALUE_BYTES + 2 * text.length, entries, depth: deepest }
}

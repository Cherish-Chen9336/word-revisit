// Runs off the screen's thread: takes one request, answers with one message.
import { LIMITS, size } from './limits'
import { readMedia } from './media'
import { toPreview } from './preview'
import { readApkg } from './read-deck'
import { DeckError, type DeckResult, type MediaResult, type WorkerRequest } from './types'

function failure(error: unknown, otherwise: string) {
  console.error(error)
  return { ok: false as const, message: error instanceof DeckError ? error.message : otherwise }
}

async function open(file: File): Promise<DeckResult> {
  try {
    return { ok: true, deck: toPreview(await readApkg(file)) }
  } catch (error) {
    return failure(error, 'This file could not be read as an Anki deck.')
  }
}

async function media(file: File, names: string[]): Promise<MediaResult> {
  try {
    if (file.size > LIMITS.fileBytes) throw new DeckError(`This file is larger than ${size(LIMITS.fileBytes)}.`)
    return { ok: true, ...(await readMedia(new Uint8Array(await file.arrayBuffer()), names)) }
  } catch (error) {
    return failure(error, "This card's pictures and sounds could not be read.")
  }
}

self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  if (data.kind === 'open') return self.postMessage(await open(data.file))
  const result = await media(data.file, data.names)
  // The bytes are handed over, not copied.
  const transfer = result.ok ? result.files.map((item) => item.bytes.buffer) : []
  self.postMessage(result, { transfer })
}

// Listens to what the app's sound player does, and can hold it to an iPhone's rule.
import type { Page } from '@playwright/test'

export interface Heard {
  what: 'play' | 'unlocked' | 'playing' | 'ended' | 'refused'
  /** Size in bytes of the file, which tells one test sound from another. */
  size: number
  /** Which player: 0 is the first one the app used. */
  player: number
  /** Where in the file it was, in seconds. */
  at: number
}

export interface Sounds {
  log: Heard[]
  players: HTMLAudioElement[]
  /** Every "blob:" address made, with its size, and those given up again. */
  made: Map<string, number>
  revoked: Set<string>
}

/**
 * Call before the page is opened. With "iphone", a player may only play outside a
 * tap once it has been started inside one: a start that fails does not count, one
 * that was cut off by another does. With "taps only", never outside a tap.
 */
export async function listen(page: Page, rule?: 'iphone' | 'taps only') {
  await page.addInitScript((held) => {
    const sounds: Sounds = { log: [], players: [], made: new Map(), revoked: new Set() }
    Object.assign(window, { sounds })
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (object) => {
      const url = create(object)
      sounds.made.set(url, (object as Blob).size)
      return url
    }
    const revoke = URL.revokeObjectURL.bind(URL)
    URL.revokeObjectURL = (url) => {
      sounds.revoked.add(url)
      revoke(url)
    }
    const unlocked = new WeakSet<HTMLMediaElement>()
    // WebKit can say "playing" twice for one start, so one is counted for each play().
    // It can also say it late, for the file just replaced, before the new one has
    // loaded (readyState 0): that one is not counted.
    const awaited = new WeakSet<HTMLMediaElement>()
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function (this: HTMLAudioElement) {
      const note = (what: Heard['what']) =>
        sounds.log.push({
          what,
          size: sounds.made.get(this.src) ?? 0,
          player: sounds.players.indexOf(this),
          at: this.currentTime,
        })
      if (!sounds.players.includes(this)) {
        sounds.players.push(this)
        this.addEventListener('playing', () => {
          if (this.readyState > 0 && awaited.delete(this)) note('playing')
        })
        this.addEventListener('ended', () => note('ended'))
      }
      // The event being handled right now, if any: gone once its handlers have returned.
      const event = window.event
      const inTap = event?.isTrusted === true && (event.type === 'click' || event.type === 'keydown')
      if (!inTap && (held === 'taps only' || (held === 'iphone' && !unlocked.has(this)))) {
        note('refused')
        return Promise.reject(new DOMException('Not allowed', 'NotAllowedError'))
      }
      note('play')
      awaited.add(this)
      const started = play.call(this)
      if (inTap) {
        // Counted from the tap on, and taken back if this start turns out to fail.
        const before = unlocked.has(this)
        unlocked.add(this)
        started.then(
          () => note('unlocked'),
          (error: Error) => {
            if (!before && error.name !== 'AbortError') unlocked.delete(this)
          },
        )
      }
      return started
    }
  }, rule)
}

/** The app's own clip of silence, used to unlock the player. */
const SILENCE = 444

export const heard = (page: Page) => page.evaluate(() => (window as unknown as { sounds: Sounds }).sounds.log)

/** What was heard of the card's own sounds, such as "playing 3244". */
export const cardSounds = async (page: Page, ...what: Heard['what'][]) =>
  (await heard(page))
    .filter((entry) => entry.size !== SILENCE && (what.length ? what : ['playing', 'ended']).includes(entry.what))
    .map((entry) => `${entry.what} ${entry.size}`)

/** A WAV file of silence that lasts this long. Its size is 44 + 8000 for each second. */
export function wav(seconds: number): Uint8Array {
  const samples = Math.round(seconds * 8000)
  const file = Buffer.alloc(44 + samples, 128)
  file.write('RIFF', 0)
  file.writeUInt32LE(36 + samples, 4)
  file.write('WAVEfmt ', 8)
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(1, 22)
  file.writeUInt32LE(8000, 24)
  file.writeUInt32LE(8000, 28)
  file.writeUInt16LE(1, 32)
  file.writeUInt16LE(8, 34)
  file.write('data', 36)
  file.writeUInt32LE(samples, 40)
  return new Uint8Array(file)
}

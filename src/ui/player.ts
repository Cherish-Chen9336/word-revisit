// The app's one sound player. An iPhone lets a player start a sound by itself only
// if that same player was first started by a tap, so there is one, kept for as long
// as the app runs, and every sound goes through it.

let player: HTMLAudioElement | undefined
let silence: string | undefined
/** Goes up at every stop: what was started before it may not carry on. */
let turn = 0
/** Says that nothing is playing any more, to whoever was told what is. */
let quiet: (() => void) | undefined

/** A twentieth of a second of nothing, as a WAV file: something to play at once. */
function silentClip() {
  const samples = 400
  const bytes = new Uint8Array(44 + samples).fill(128, 44)
  const view = new DataView(bytes.buffer)
  const text = (at: number, value: string) => [...value].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)))
  text(0, 'RIFF')
  view.setUint32(4, 36 + samples, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true) // Length of this part.
  view.setUint16(20, 1, true) // Plain samples,
  view.setUint16(22, 1, true) // one channel,
  view.setUint32(24, 8000, true) // 8000 of them a second,
  view.setUint32(28, 8000, true) // which is as many bytes,
  view.setUint16(32, 1, true) // one byte each:
  view.setUint16(34, 8, true) // 8 bits.
  text(36, 'data')
  view.setUint32(40, samples, true)
  return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }))
}

/** Stops whatever is playing or waiting to play, and lets go of its file. */
export function stopSounds() {
  turn++
  quiet?.()
  quiet = undefined
  if (!player) return
  player.onplaying = player.onpause = player.onended = player.onerror = null
  player.pause()
  player.removeAttribute('src')
  player.load()
}

/**
 * To be called inside a tap, when the sounds themselves are not ready yet: the
 * player may then start them later.
 */
export function unlockSounds() {
  stopSounds()
  player ??= new Audio()
  player.src = silence ??= silentClip()
  // Nothing to say if it fails: the card's own sound is what matters.
  player.play().catch(() => {})
}

/**
 * Plays the files one after another, in place of anything playing. The first one
 * starts before this returns, so a tap that calls this counts for it. "failed"
 * hears of each file that could not be played. "playing" hears which one is
 * sounding now, by its place in the list, or that none is.
 */
export function playSounds(
  urls: string[],
  failed: (error: unknown) => void,
  playing: (index: number | undefined) => void = () => {},
) {
  stopSounds()
  const mine = turn
  quiet = () => playing(undefined)
  function play(index: number) {
    if (mine !== turn || index >= urls.length) return
    const audio = (player ??= new Audio())
    let over = false
    // A file ends once, however often the browser says so, and not after a stop.
    const end = () => {
      if (over || mine !== turn) return false
      over = true
      playing(undefined)
      return true
    }
    // A file can fail before it starts, which refuses play(), or later, or both.
    const fail = (error: unknown) => {
      if (!end()) return
      failed(error)
      // Not allowed to play at all: the ones after it would be refused too.
      if ((error as Error | null)?.name !== 'NotAllowedError') play(index + 1)
    }
    audio.onended = () => {
      if (end()) play(index + 1)
    }
    audio.onerror = () => fail(audio.error)
    // "paused" is asked too: an event may arrive late, for the file just replaced.
    audio.onplaying = () => {
      if (!over && mine === turn && !audio.paused) playing(index)
    }
    // Paused by the phone itself: a call, or another app's sound.
    audio.onpause = () => {
      if (mine === turn && audio.paused) playing(undefined)
    }
    audio.src = urls[index]
    audio.play().catch((error: unknown) => {
      // Stopped before it started: by another tap, or by leaving the card.
      if ((error as Error).name !== 'AbortError') fail(error)
    })
  }
  play(0)
}

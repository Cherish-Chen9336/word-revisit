// The first card of one note: its question, then its answer.
import { useEffect, useRef, useState } from 'react'
import { startMediaRead } from '../apkg/start-read'
import type { CardType, PreviewNote } from '../apkg/types'
import { CardError, checkPictures, drawSide, mediaKind, mediaNames, type PreparedCard, prepareCard } from '../render/card'

/** Fills and cleans the note's first card, or says why there is none to show. */
function prepare(type: CardType, note: PreviewNote): { card?: PreparedCard; problem?: string } {
  if (note.card === undefined) return { problem: 'This note has no card.' }
  try {
    return { card: prepareCard(type, note.card, note.fields) }
  } catch (error) {
    console.error(error)
    const known = error instanceof CardError
    return { problem: known ? error.message : 'This card could not be shown.' }
  }
}

interface Media {
  /** Address on this device of each media file that was found. */
  urls: Map<string, string>
  /** What is missing or was left out. */
  notes: string[]
  problem?: string
}

const NO_MEDIA: Media = { urls: new Map(), notes: [] }

/**
 * Gives a player its sound, and takes it back when the page drops the player:
 * one that is only removed can go on playing.
 */
function holdPlayer(player: HTMLAudioElement | null) {
  if (!player) return
  player.src = player.dataset.source!
  return () => {
    player.pause()
    player.removeAttribute('src')
    player.load()
  }
}

// The parent makes a new CardView for each note, so all of this is for one card.
export function CardView({ file, type, note }: { file: File; type: CardType; note: PreviewNote }) {
  const host = useRef<HTMLDivElement>(null)
  const [{ card, problem }] = useState(() => prepare(type, note))
  const [media, setMedia] = useState<Media | undefined>(() => (card && mediaNames(card).length ? undefined : NO_MEDIA))
  const [playProblem, setPlayProblem] = useState<string>()
  const [answered, setAnswered] = useState(false)

  useEffect(() => {
    const names = card ? mediaNames(card) : []
    if (names.length === 0) return
    const urls = new Map<string, string>()
    const stop = startMediaRead(file, names, (result) => {
      // The card is still shown, without what could not be read.
      if (!result.ok) return setMedia({ urls, notes: [], problem: result.message })
      const { refused, notes } = checkPictures(card!, result.files)
      for (const { name, bytes } of result.files) {
        if (refused.has(name)) continue
        urls.set(name, URL.createObjectURL(new Blob([bytes], { type: mediaKind(name) })))
      }
      setMedia({ urls, notes: [...result.missing.map((name) => `Missing from the deck: ${name}`), ...notes] })
    })
    return () => {
      stop()
      urls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [file, card])

  const side = card && (answered ? card.answer : card.question)

  useEffect(() => {
    if (card && side && media) drawSide(host.current!, card, side, media.urls)
  }, [card, side, media])

  /** Called straight from the tap: an iPhone only lets a tap start a sound. */
  function replay(button: HTMLButtonElement) {
    button.closest('section')!.querySelectorAll('audio').forEach((other) => other.pause())
    const player = button.previousElementSibling as HTMLAudioElement
    // From the beginning, wherever it had got to.
    player.currentTime = 0
    player.play().catch((error: unknown) => {
      // Stopped again before it started: by another tap, or by leaving the card.
      if ((error as Error).name === 'AbortError') return
      console.error(error)
      setPlayProblem('This sound could not be played.')
    })
  }

  const sounds = side?.sounds.filter((name) => media?.urls.has(name)) ?? []
  const alert = problem ?? media?.problem ?? playProblem
  const notes = [...(card?.notes ?? []), ...(media?.notes ?? [])]

  return (
    <section aria-label="Card">
      {alert && <p role="alert">{alert}</p>}
      {!media && <p role="status">Loading the card...</p>}
      {/* The outer box does the clipping: deck styling cannot reach it. */}
      <div className="card-clip">
        <div ref={host} data-testid="card" />
      </div>
      <button type="button" disabled={!card || !media || answered} onClick={() => setAnswered(true)}>
        Show answer
      </button>
      <div>
        {sounds.map((name, index) => (
          <span key={name}>
            <audio data-source={media!.urls.get(name)} preload="auto" ref={holdPlayer} />
            <button type="button" onClick={(event) => replay(event.currentTarget)}>
              {sounds.length > 1 ? `Replay audio ${index + 1}` : 'Replay audio'}
            </button>
          </span>
        ))}
      </div>
      {notes.length > 0 && (
        <ul aria-label="Card notes">
          {notes.map((text, index) => (
            <li key={index}>{text}</li>
          ))}
        </ul>
      )}
    </section>
  )
}

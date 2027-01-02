// The first card of one note: its question, then its answer.
import { useEffect, useRef, useState } from 'react'
import { startMediaRead } from '../apkg/start-read'
import type { CardType, PreviewNote } from '../apkg/types'
import { CardError, checkPictures, drawSide, mediaKind, mediaNames, type PreparedCard, prepareCard } from '../render/card'
import type { SoundButtons } from '../render/sound-button'
import { Message } from './pieces'
import { playSounds, stopSounds, unlockSounds } from './player'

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

// The parent makes a new CardView for each note, so all of this is for one card.
export function CardView({ file, type, note }: { file: File; type: CardType; note: PreviewNote }) {
  const host = useRef<HTMLDivElement>(null)
  const [{ card, problem }] = useState(() => prepare(type, note))
  const [media, setMedia] = useState<Media | undefined>(() => (card && mediaNames(card).length ? undefined : NO_MEDIA))
  const [playProblem, setPlayProblem] = useState<string>()
  const [answered, setAnswered] = useState(false)
  const [closed, setClosed] = useState(false)
  const [issuesOpen, setIssuesOpen] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const issuesButton = useRef<HTMLButtonElement>(null)
  /** The speaker buttons inside the card as it is drawn now. */
  const buttons = useRef<SoundButtons>(undefined)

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
      const lost = result.missing.length
      if (lost) notes.unshift(`${lost} ${lost === 1 ? 'picture or sound is' : 'pictures or sounds are'} missing from the deck.`)
      setMedia({ urls, notes })
    })
    return () => {
      stop()
      urls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [file, card])

  const side = card && (answered ? card.answer : card.question)

  useEffect(() => {
    if (!card || !side || !media) return
    /** Called straight from the tap: an iPhone only lets a tap start a sound. */
    function replay(name: string) {
      // A new try: what was said about the last one goes.
      setClosed(true)
      setPlayProblem(undefined)
      // From the beginning, wherever it had got to.
      playSounds(
        [media!.urls.get(name)!],
        (error) => {
          console.error(error)
          setPlayProblem('This sound could not be played.')
        },
        (index) => buttons.current?.playing(index === undefined ? undefined : name),
      )
    }
    const drawn = drawSide(host.current!, card, side, media.urls, replay)
    buttons.current = drawn
    return drawn.release
  }, [card, side, media])

  // The side's sounds start by themselves, when its card and their files are there.
  useEffect(() => {
    if (!card || !media) return
    const names = answered ? card.answerAutoplay : card.question.sounds
    const found = names.filter((name) => media.urls.has(name))
    // Refused or unreadable, nothing is said: the speaker button is there, and says why.
    playSounds(
      found.map((name) => media.urls.get(name)!),
      (error) => console.warn(error),
      (index) => buttons.current?.playing(index === undefined ? undefined : found[index]),
    )
  }, [card, media, answered])

  // Nothing goes on playing once the card is left.
  useEffect(() => stopSounds, [])

  function closeProblem() {
    setClosed(true)
    setPlayProblem(undefined)
  }

  /** The button is greyed out by this tap, so the focus goes to the card it changed. */
  function showAnswer() {
    scroller.current!.focus({ preventScroll: true })
    // The question's sound ends here; the answer's starts after this tap.
    if (card!.answerAutoplay.length) unlockSounds()
    else stopSounds()
    setAnswered(true)
  }

  function closeIssues() {
    setIssuesOpen(false)
    issuesButton.current!.focus({ preventScroll: true })
  }

  // Why there is no card stays on screen: closed, it would leave an empty card.
  const alert = problem ?? playProblem ?? (closed ? undefined : media?.problem)
  const notes = [...(card?.notes ?? []), ...(media?.notes ?? [])]

  return (
    <section aria-label="Card" className="card-screen">
      <div className="stage">
        {/* A message has its own room above the card, which gets shorter: it never lies on the text. */}
        {alert && (
          <Message problem>
            <span role="alert" className="grow">
              {alert}
            </span>
            {alert !== problem && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  closeProblem()
                  scroller.current!.focus({ preventScroll: true })
                }}
              >
                Close
              </button>
            )}
          </Message>
        )}
        {/* The frame, and the clipping: deck styling cannot reach this box. It can be
            reached with the keyboard, to scroll a long card. */}
        <div
          ref={scroller}
          className="card-clip"
          role="group"
          aria-label="Card text"
          tabIndex={0}
          // Whoever is on the card has to see it: the list of issues closes.
          onFocus={() => setIssuesOpen(false)}
        >
          {/* Also the app's own box: it stops the app's text styling passing into the card. */}
          <div ref={host} className="card-host" data-testid="card" />
        </div>
        {!media && (
          <div className="loading">
            <Message>
              <span role="status">Loading the card...</span>
            </Message>
          </div>
        )}
        {/* Over the card only while she has it open. */}
        {issuesOpen && (
          <div className="issues">
            <ul aria-label="Card notes">
              {notes.map((text, index) => (
                <li key={index}>{text}</li>
              ))}
            </ul>
            <button type="button" className="link" onClick={closeIssues} autoFocus>
              Close
            </button>
          </div>
        )}
      </div>
      {/* The row is there with or without issues, so that the card's size does not change. */}
      <div className="tools">
        {notes.length > 0 && (
          <button
            ref={issuesButton}
            type="button"
            className="tool badge"
            aria-expanded={issuesOpen}
            onClick={() => setIssuesOpen(!issuesOpen)}
          >
            {notes.length === 1 ? '1 issue' : `${notes.length} issues`}
          </button>
        )}
      </div>
      <div className="actions">
        <button
          type="button"
          className="button primary"
          disabled={!card || !media || answered}
          onClick={showAnswer}
        >
          Show answer
        </button>
      </div>
    </section>
  )
}

// What a chosen deck holds, before anything is saved. Everything from the file
// is written as plain text (React never reads it as HTML).
import { type ReactNode, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Preview as PreviewData } from '../apkg/types'
import { questionHasSound } from '../render/card'
import { CardView } from './CardView'
import { Screen } from './pieces'
import { unlockSounds } from './player'

/** Characters of one field the preview shows. */
const SHOWN = 300
const short = (text: string) => (text.length > SHOWN ? `${text.slice(0, SHOWN)}...` : text)
const plural = (value: number, one: string) => (value === 1 ? one : `${one}s`)
const number = (value: number) => value.toLocaleString('en-US')
const amount = (value: number, one: string) => `${number(value)} ${plural(value, one)}`

export function Preview({ file, deck, onBack }: { file: File; deck: PreviewData; onBack: () => void }) {
  const [chosen, setChosen] = useState<number>()
  const note = chosen === undefined ? undefined : deck.notes[chosen]
  const { counts, report } = deck
  const middle = useRef<HTMLElement>(null)
  const left = useRef<{ at: number; note: HTMLButtonElement }>(undefined)

  function open(index: number, button: HTMLButtonElement) {
    left.current = { at: middle.current!.scrollTop, note: button }
    // Here, inside the tap: the card's sounds are only unpacked after it. Not for a
    // silent question, which has no reason to interrupt whatever else is playing.
    const { card, type, fields } = deck.notes[index]
    if (card !== undefined && questionHasSound(deck.cardTypes[type], card, fields)) unlockSounds()
    setChosen(index)
  }

  /** Back to the same place in the list. */
  function close() {
    flushSync(() => setChosen(undefined))
    middle.current!.scrollTop = left.current!.at
    left.current!.note.focus({ preventScroll: true })
  }

  return (
    <>
      {/* Kept while a card is shown, so that it comes back as it was left. */}
      <Screen title="Import preview" onBack={onBack} hidden={note !== undefined}>
        <main className="body" ref={middle}>
          <section aria-label="Preview" className="column">
            <p className="quiet">
              {file.name} · Nothing is saved yet.
            </p>
            <ul className="stats" aria-label="Counts">
              {(
                [
                  [counts.notes, 'note'],
                  [counts.cards, 'card'],
                  [counts.media, 'media file'],
                ] as const
              ).map(([value, what]) => (
                <li key={what}>
                  <b>{number(value)}</b> <span>{plural(value, what)}</span>
                </li>
              ))}
            </ul>
            <section aria-label="Decks">
              <h2>Decks</h2>
              <ul className="list">
                {deck.decks.map(({ name, cards }, index) => (
                  // The list never changes order, and two names may be the same.
                  <li key={index} className="row">
                    <span className="name">{name}</span> <span className="count">({amount(cards, 'card')})</span>
                  </li>
                ))}
              </ul>
            </section>
            {report.willNotWork.length > 0 && (
              <section aria-label="Will not work">
                <h2>Will not work · {number(report.totals.willNotWork)}</h2>
                <Texts className="list warning" items={report.willNotWork} />
                <details className="more">
                  <summary>Learn more</summary>
                  <p>
                    The app never runs a deck&apos;s own scripts and never loads anything from other websites. Those parts
                    are left out; the card&apos;s text is still shown.
                  </p>
                </details>
              </section>
            )}
            <h2>Details</h2>
            <div className="list">
              <Fold
                label="Notes"
                title="Sample cards"
                count={counts.notes > deck.notes.length ? `first ${deck.notes.length}` : number(deck.notes.length)}
              >
                {counts.notes > deck.notes.length && (
                  <p className="quiet">
                    The first {deck.notes.length} of {amount(counts.notes, 'note')}.
                  </p>
                )}
                <ul className="notes">
                  {deck.notes.map((item, index) => (
                    <li key={item.id}>
                      <button type="button" onClick={(event) => open(index, event.currentTarget)}>
                        <span className="cut">
                          {/* The first field without its tags. */}
                          {short(item.fields[0]?.replace(/<[^<>]*>/g, ' ') ?? '').trim() || `Note ${index + 1}`}
                        </span>
                      </button>
                      {/* The other fields exactly as stored. */}
                      {item.fields.slice(1).map((field, at) => (
                        // The fields of a note never change order, and two may be the same.
                        <div key={at} className="field">
                          {short(field)}
                        </div>
                      ))}
                    </li>
                  ))}
                </ul>
              </Fold>
              <Fold label="Note types" count={number(deck.noteTypes.length)}>
                <Texts items={deck.noteTypes} />
              </Fold>
              {deck.media.length > 0 && (
                <Fold label="Media" count={number(counts.media)}>
                  <Texts
                    items={deck.media.map(
                      ({ name, claimedBytes }) => `${name}: ${number(claimedBytes)} bytes, as claimed by the file`,
                    )}
                  />
                  {counts.media > deck.media.length && (
                    <p className="quiet">...and {number(counts.media - deck.media.length)} more.</p>
                  )}
                </Fold>
              )}
              {report.skipped.length > 0 && (
                <Fold label="Left out" count={number(report.totals.skipped)}>
                  <Texts items={report.skipped} />
                </Fold>
              )}
              {report.unchecked.length > 0 && (
                <Fold label="Not checked" count={number(report.unchecked.length)}>
                  <Texts items={report.unchecked} />
                </Fold>
              )}
            </div>
          </section>
        </main>
      </Screen>
      {note && (
        <Screen title="Sample card" onBack={close} focusBack>
          <main className="study">
            <CardView key={note.id} file={file} type={deck.cardTypes[note.type]} note={note} />
          </main>
        </Screen>
      )}
    </>
  )
}

function Texts({ items, className }: { items: string[]; className?: string }) {
  return (
    <ul className={className}>
      {items.map((text, index) => (
        // The list never changes order, and two entries may be the same.
        <li key={index} className="row">
          {text}
        </li>
      ))}
    </ul>
  )
}

/** A row that opens to show what it counts. */
function Fold({ label, title = label, count, children }: FoldProps) {
  return (
    <section aria-label={label}>
      <details>
        <summary className="row">
          <b>{title}</b>
          <span className="count">{count}</span>
        </summary>
        {children}
      </details>
    </section>
  )
}

interface FoldProps {
  label: string
  title?: string
  count: string
  children: ReactNode
}

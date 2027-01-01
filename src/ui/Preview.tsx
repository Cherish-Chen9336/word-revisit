// What a chosen deck holds, before anything is saved. Everything from the file
// is written as plain text (React never reads it as HTML).
import { useState } from 'react'
import type { Preview as PreviewData } from '../apkg/types'
import { CardView } from './CardView'

/** Characters of one field the preview shows. */
const SHOWN = 300
const short = (text: string) => (text.length > SHOWN ? `${text.slice(0, SHOWN)}...` : text)
const amount = (value: number, one: string) => `${value.toLocaleString('en-US')} ${value === 1 ? one : `${one}s`}`

export function Preview({ file, deck }: { file: File; deck: PreviewData }) {
  const [chosen, setChosen] = useState<number>()
  const note = chosen === undefined ? undefined : deck.notes[chosen]
  const { counts, report } = deck
  return (
    <section aria-label="Preview">
      <ul className="plain" aria-label="Counts">
        <li>{amount(counts.notes, 'note')}</li>
        <li>{amount(counts.cards, 'card')}</li>
        <li>{amount(counts.media, 'media file')}</li>
      </ul>
      <p>Nothing is saved yet.</p>
      <TextList title="Decks" items={deck.decks.map(({ name, cards }) => `${name} (${amount(cards, 'card')})`)} />
      <TextList title="Note types" items={deck.noteTypes} />
      {report.willNotWork.length > 0 && <TextList title="Will not work" items={report.willNotWork} />}
      {report.skipped.length > 0 && <TextList title="Left out" items={report.skipped} />}
      {report.unchecked.length > 0 && <TextList title="Not checked" items={report.unchecked} />}
      {deck.media.length > 0 && (
        <TextList
          title="Media"
          items={deck.media.map(
            ({ name, claimedBytes }) => `${name}: ${claimedBytes.toLocaleString('en-US')} bytes, as claimed by the file`,
          )}
          more={counts.media - deck.media.length}
        />
      )}
      {note && <CardView key={note.id} file={file} type={deck.cardTypes[note.type]} note={note} />}
      <section aria-label="Notes">
        <h2>Notes</h2>
        {counts.notes > deck.notes.length && (
          <p>
            The first {deck.notes.length} of {amount(counts.notes, 'note')}.
          </p>
        )}
        <ul className="notes">
          {deck.notes.map((item, index) => (
            <li key={item.id}>
              <button type="button" aria-pressed={index === chosen} onClick={() => setChosen(index)}>
                {/* The first field without its tags. */}
                {short(item.fields[0]?.replace(/<[^<>]*>/g, ' ') ?? '').trim() || `Note ${index + 1}`}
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
      </section>
    </section>
  )
}

function TextList({ title, items, more = 0 }: { title: string; items: string[]; more?: number }) {
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      <ul>
        {items.map((text, index) => (
          // The list never changes order, and two entries may be the same.
          <li key={index}>{text}</li>
        ))}
      </ul>
      {more > 0 && <p>...and {more.toLocaleString('en-US')} more.</p>}
    </section>
  )
}

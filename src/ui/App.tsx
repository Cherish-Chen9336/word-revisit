import { useEffect, useRef, useState } from 'react'
import { startDeckRead } from '../apkg/start-read'
import type { DeckResult } from '../apkg/types'

export function App() {
  const chooser = useRef<HTMLInputElement>(null)
  const stopRead = useRef<() => void>(undefined)
  const [reading, setReading] = useState(false)
  const [result, setResult] = useState<DeckResult>()

  useEffect(() => () => stopRead.current?.(), [])

  function read(file: File) {
    stopRead.current?.()
    setResult(undefined)
    setReading(true)
    stopRead.current = startDeckRead(file, (answer) => {
      setReading(false)
      setResult(answer)
    })
  }

  return (
    <main>
      <h1>Word Revisit</h1>
      <button type="button" onClick={() => chooser.current?.click()}>
        Choose a deck file
      </button>
      {/* Takes any file: a chooser limited to ".apkg" can grey the file out on an iPhone. */}
      <input
        ref={chooser}
        type="file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          // Emptied, so that choosing the same file again reads it again.
          event.target.value = ''
          if (file) read(file)
        }}
      />
      {reading && <p role="status">Reading the file...</p>}
      {result && !result.ok && <p role="alert">{result.message}</p>}
      {result?.ok && (
        <>
          <NameList title="Decks" names={result.deck.decks} />
          <NameList title="Note types" names={result.deck.noteTypes} />
        </>
      )}
    </main>
  )
}

// Names come from the file: React writes them as text, never as HTML.
function NameList({ title, names }: { title: string; names: string[] }) {
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      <ul>
        {names.map((name, index) => (
          // The list never changes order, and two names may be the same.
          <li key={index}>{name}</li>
        ))}
      </ul>
    </section>
  )
}

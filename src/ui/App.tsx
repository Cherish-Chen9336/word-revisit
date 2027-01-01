import { useEffect, useRef, useState } from 'react'
// Our own made-up deck, offered for trying the app; the build copies it into the site.
import testDeck from '../../tests/fixtures/wr-modern.apkg?url'
import { startDeckRead } from '../apkg/start-read'
import type { DeckResult } from '../apkg/types'
import { Preview } from './Preview'

// Filled in by vite.config.ts: the package version and the commit it was built from.
declare const APP_VERSION: string

export function App() {
  const chooser = useRef<HTMLInputElement>(null)
  const stopRead = useRef<() => void>(undefined)
  const [reading, setReading] = useState(false)
  const [result, setResult] = useState<DeckResult>()
  const [chosenFile, setChosenFile] = useState<File>()

  useEffect(() => () => stopRead.current?.(), [])

  function cancel() {
    stopRead.current?.()
    setReading(false)
  }

  function read(file: File) {
    stopRead.current?.()
    setResult(undefined)
    setChosenFile(file)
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
      {reading && (
        <>
          <p role="status">Reading the file...</p>
          <button type="button" onClick={cancel}>
            Cancel
          </button>
        </>
      )}
      {result && !result.ok && <p role="alert">{result.message}</p>}
      {result?.ok && <Preview file={chosenFile!} deck={result.deck} />}
      <footer>
        <p>
          {/* "download" makes Safari on iPhone save the file to Files. */}
          <a href={testDeck} download="wr-modern.apkg">
            Download the test deck
          </a>
        </p>
        <p>Version {APP_VERSION}</p>
      </footer>
    </main>
  )
}

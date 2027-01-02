import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
// Our own made-up deck, offered for trying the app; the build copies it into the site.
import testDeck from '../../tests/fixtures/wr-modern.apkg?url'
import { startDeckRead } from '../apkg/start-read'
import type { DeckResult } from '../apkg/types'
import { Message, Screen } from './pieces'
import { Preview } from './Preview'

// Filled in by vite.config.ts: the package version and the commit it was built from.
declare const APP_VERSION: string

export function App() {
  const chooser = useRef<HTMLInputElement>(null)
  const importButton = useRef<HTMLButtonElement>(null)
  const stopRead = useRef<() => void>(undefined)
  const [reading, setReading] = useState(false)
  const [result, setResult] = useState<DeckResult>()
  const [chosenFile, setChosenFile] = useState<File>()

  useEffect(() => () => stopRead.current?.(), [])

  function cancel() {
    stopRead.current?.()
    // The button that was used is gone: the focus goes to where she started.
    flushSync(() => setReading(false))
    importButton.current!.focus({ preventScroll: true })
  }

  function leavePreview() {
    flushSync(() => setResult(undefined))
    importButton.current!.focus({ preventScroll: true })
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
    <>
      {/* Outside both screens: a file chosen while another is being read must still arrive
          after the preview has replaced the start screen.
          Takes any file: a chooser limited to ".apkg" can grey the file out on an iPhone. */}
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
      {result?.ok ? (
        <Preview file={chosenFile!} deck={result.deck} onBack={leavePreview} />
      ) : (
        <Screen title="Word Revisit">
          <main className="body">
            <div className="column start">
              {reading && (
                <Message>
                  <span className="spin" aria-hidden="true" />
                  <span role="status" className="grow">
                    Reading the file...
                  </span>
                  <button type="button" className="link" onClick={cancel}>
                    Cancel
                  </button>
                </Message>
              )}
              {result && (
                <Message problem>
                  <span role="alert">{result.message}</span>
                </Message>
              )}
              <div className="empty">
                <svg className="art" width="84" height="72" viewBox="0 0 84 72" aria-hidden="true">
                  <rect className="art-back" x="18" y="6" width="56" height="40" rx="8" />
                  <rect className="art-front" x="10" y="16" width="56" height="40" rx="8" />
                  <rect className="art-line" x="22" y="30" width="32" height="4" rx="2" />
                  <rect className="art-line art-faint" x="28" y="40" width="20" height="4" rx="2" />
                </svg>
                <h2>No decks yet</h2>
                <p>Import an Anki deck file (.apkg) to begin.</p>
                <button ref={importButton} type="button" className="button primary" onClick={() => chooser.current?.click()}>
                  Import deck
                </button>
                {/* "download" makes Safari on iPhone save the file to Files. */}
                <a className="link" href={testDeck} download="wr-modern.apkg">
                  Download test deck
                </a>
              </div>
            </div>
          </main>
          <footer className="version">Version {APP_VERSION}</footer>
        </Screen>
      )}
    </>
  )
}

// The pieces every screen is built from.
import type { ReactNode } from 'react'

/** A column as tall as the visible screen: a top bar, then what the screen puts below it. */
export function Screen({ title, onBack, focusBack, hidden, children }: ScreenProps) {
  return (
    <div className="screen" hidden={hidden}>
      <header className="bar">
        {onBack && (
          <button type="button" className="link" onClick={onBack} autoFocus={focusBack}>
            <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
              <path className="stroke" d="m15 5-7 7 7 7" />
            </svg>
            Back
          </button>
        )}
        <h1>{title}</h1>
      </header>
      {children}
    </div>
  )
}

interface ScreenProps {
  title: string
  onBack?: () => void
  /** For a screen that replaces what had the focus: the keyboard starts from "Back". */
  focusBack?: boolean
  hidden?: boolean
  children: ReactNode
}

/** Busy or a problem, in the same look wherever it appears. */
export function Message({ problem, children }: { problem?: boolean; children: ReactNode }) {
  return <div className={problem ? 'message problem' : 'message'}>{children}</div>
}

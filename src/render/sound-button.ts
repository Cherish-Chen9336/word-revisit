// The speaker buttons of a card, each where its sound sits in the text.
//
// The card is the deck's ground: its styling reaches every element in it, and
// its text can say anything. So no button is put there. The card only holds an
// empty place of a button's size, and the app draws the button over that place,
// in a layer of its own beside the card. The card is one closed stack of layers
// ("isolation" in the app's styling), so nothing of the deck's can be drawn over
// the app's layer, whatever it says. While a button's place cannot be used, the
// button stands in a row above the card instead. It is the same element in the
// same list either way, so the buttons keep the order of the sounds and the
// one with the focus keeps it.

/** Not in the cleaner's list, so no card can bring one of its own. */
const TAG = 'wr-sound'

export interface Marks {
  /** What the template filler puts where a sound is. */
  mark: (index: number) => string
  pattern: RegExp
}

/** Markers with a number no deck can guess, between two characters for private use. */
export function newMarks(): Marks {
  const secret = [...crypto.getRandomValues(new Uint32Array(2))].map((part) => part.toString(36)).join('-')
  return {
    mark: (index) => `\uE000${secret}-${index}\uE001`,
    pattern: new RegExp(`\uE000${secret}-(\\d+)\uE001`, 'g'),
  }
}

/** Turns the markers in a cleaned side into empty places for the buttons. */
export function placeSounds(body: HTMLElement, { pattern }: Marks) {
  const page = body.ownerDocument
  for (const element of body.querySelectorAll('*')) {
    for (const { name, value } of [...element.attributes]) {
      const without = value.replace(pattern, '')
      if (without === value) continue
      // A style is not rewritten: what is left was never checked.
      if (name === 'style') element.removeAttribute(name)
      else element.setAttribute(name, without)
    }
  }
  const walker = page.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  while (walker.nextNode()) texts.push(walker.currentNode as Text)
  for (const text of texts) {
    // Split around the markers: the odd pieces are the sounds' places in the list.
    const pieces = text.data.split(pattern)
    if (pieces.length === 1) continue
    text.replaceWith(
      ...pieces.flatMap((piece, at): (Text | HTMLElement)[] => {
        // No empty texts: a card that starts with a sound starts with its button.
        if (at % 2 === 0) return piece ? [page.createTextNode(piece)] : []
        const place = page.createElement(TAG)
        place.dataset.wrSound = piece
        return [place]
      }),
    )
  }
}

/** The place in the text keeps this size, whatever the deck says of elements. */
const PLACE = [
  'all: initial',
  'display: inline-block',
  'width: 44px',
  'height: 44px',
  'min-width: 44px',
  'min-height: 44px',
  'margin: 0 2px',
  'vertical-align: middle',
  'contain: strict',
]
  .map((declaration) => `${declaration} !important`)
  .join('; ')

function speaker() {
  const draw = (name: string, attributes: Record<string, string>) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', name)
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value)
    return element
  }
  const icon = draw('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' })
  icon.append(
    draw('path', { d: 'M3 9h4l5-4v14l-5-4H3z' }),
    draw('path', { class: 'wave', d: 'M15.5 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11' }),
  )
  return icon
}

function makeButton(label: string, tap: () => void) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'speaker'
  button.setAttribute('aria-label', label)
  button.append(speaker())
  // On the button itself, outside the card: while it runs the browser counts the
  // tap, which an iPhone asks for before it plays.
  button.addEventListener('click', tap)
  return button
}

/** Whether the place in the text is one a button can be drawn over. */
function usable(place: HTMLElement, host: Element) {
  const at = place.getBoundingClientRect()
  // Inside something that is not shown.
  if (at.width < 43 || at.height < 43) return false
  const start = host.getBoundingClientRect()
  // Above or left of where the card starts, it would lie outside the card.
  if (at.left < start.left - 1 || at.top < start.top - 1) return false
  let opacity = 1
  for (let around = place.parentElement; around; around = around.parentElement) {
    const style = getComputedStyle(around)
    opacity *= Number(style.opacity)
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
    const edge = around.getBoundingClientRect()
    if (at.left < edge.left - 1 || at.top < edge.top - 1 || at.right > edge.right + 1 || at.bottom > edge.bottom + 1) return false
  }
  // What the deck meant not to be seen gets no button in the middle of the text.
  return opacity >= 0.5
}

const overlap = (one: DOMRect, two: DOMRect) =>
  one.left < two.right - 1 && two.left < one.right - 1 && one.top < two.bottom - 1 && two.top < one.bottom - 1

export interface SoundButtons {
  /** Shows which sound is playing, if any. */
  playing: (name: string | undefined) => void
  /** Takes the buttons away again. */
  release: () => void
}

/** The media queries of the styling, and of the rules inside them. */
function mediaQueries(rules: CSSRuleList): string[] {
  return [...rules].flatMap((rule) => (rule instanceof CSSMediaRule ? [rule.media.mediaText, ...mediaQueries(rule.cssRules)] : []))
}

/**
 * Makes the buttons of a side that has just been drawn inside "host". A sound
 * without a file has none.
 */
export function soundButtons(
  host: HTMLElement,
  sounds: string[],
  urls: Map<string, string>,
  play: (name: string) => void,
): SoundButtons {
  const root = host.shadowRoot!
  const frame = host.parentElement!
  const list = document.createElement('div')
  list.className = 'speakers'
  const places = [...root.querySelectorAll<HTMLElement>(`${TAG}[data-wr-sound]`)]
  const buttons = sounds.flatMap((name, index) => {
    const place = places.find((one) => one.dataset.wrSound === String(index))
    if (!urls.has(name)) {
      place?.remove()
      return []
    }
    if (place) place.style.cssText = PLACE
    const label = sounds.length > 1 ? `Play audio ${index + 1}` : 'Play audio'
    return [{ name, place, button: makeButton(label, () => play(name)) }]
  })
  list.append(...buttons.map((one) => one.button))
  // A card without a sound is left exactly as it is.
  if (buttons.length) host.before(list)

  /** Puts every button where it belongs, as the card is laid out now. */
  function arrange() {
    // All decided before anything is changed: the row above moves the card.
    const taken: DOMRect[] = []
    const over = buttons.map(({ place }) => {
      if (!place || !usable(place, host)) return false
      const at = place.getBoundingClientRect()
      // Two places on top of each other would leave one button under the other.
      if (taken.some((other) => overlap(at, other))) return false
      taken.push(at)
      return true
    })
    buttons.forEach(({ button }, index) => {
      button.classList.toggle('over', over[index])
      if (!over[index]) button.style.left = button.style.top = ''
    })
    const within = frame.getBoundingClientRect()
    buttons.forEach(({ place, button }, index) => {
      if (!over[index]) return
      const at = place!.getBoundingClientRect()
      button.style.left = `${at.left - within.left - frame.clientLeft + frame.scrollLeft}px`
      button.style.top = `${at.top - within.top - frame.clientTop + frame.scrollTop}px`
    })
  }

  // What can move a place after the card is drawn: the phone turned, a message
  // taking room, a picture or a font arriving, a box inside the card scrolled,
  // deck styling for what is touched, or for a setting such as the dark look.
  let waiting = 0
  const later = () => {
    waiting ||= requestAnimationFrame(() => {
      waiting = 0
      arrange()
    })
  }
  const stop = new AbortController()
  const options = { capture: true, signal: stop.signal }
  let watch: ResizeObserver | undefined
  if (buttons.length) {
    arrange()
    watch = new ResizeObserver(later)
    for (const box of [frame, host, root.querySelector('.card')!]) watch.observe(box)
    for (const event of ['load', 'error', 'scroll']) root.addEventListener(event, later, options)
    for (const event of ['pointerover', 'pointerout', 'pointerdown', 'pointerup']) host.addEventListener(event, later, options)
    window.addEventListener('resize', later, options)
    for (const query of root.adoptedStyleSheets.flatMap((sheet) => mediaQueries(sheet.cssRules))) {
      window.matchMedia(query).addEventListener('change', later, { signal: stop.signal })
    }
    document.fonts.addEventListener('loadingdone', later, options)
  }

  return {
    playing(name) {
      for (const one of buttons) one.button.toggleAttribute('data-playing', one.name === name)
    },
    release() {
      stop.abort()
      watch?.disconnect()
      cancelAnimationFrame(waiting)
      list.remove()
    },
  }
}

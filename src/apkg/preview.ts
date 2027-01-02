// What the screen is sent: counts, and only the first few of the long lists.
import { drawableCss } from './styling'
import type { DeckData, Preview } from './types'

export const PREVIEW_NOTES = 20
const PREVIEW_MEDIA = 20
const PREVIEW_REPORT = 100

export function toPreview(deck: DeckData): Preview {
  const perDeck = new Map<string, number>()
  const firstCard = new Map<string, number>()
  for (const card of deck.cards) {
    perDeck.set(card.deck, (perDeck.get(card.deck) ?? 0) + 1)
    firstCard.set(card.note, Math.min(card.position, firstCard.get(card.note) ?? card.position))
  }
  const types = new Map(deck.noteTypes.map((type, index) => [type.id, index]))
  const shorten = (list: string[]) =>
    list.length > PREVIEW_REPORT ? [...list.slice(0, PREVIEW_REPORT), `...and ${list.length - PREVIEW_REPORT} more.`] : list
  return {
    counts: { notes: deck.notes.length, cards: deck.cards.length, media: deck.media.length },
    decks: deck.decks.map(({ id, name }) => ({ name, cards: perDeck.get(id)! })),
    noteTypes: deck.noteTypes.map((type) => type.name),
    cardTypes: deck.noteTypes.map((type) => {
      const { css, dropped } = drawableCss(type.css)
      return { ...type, css, stylingRemoved: dropped !== undefined }
    }),
    notes: deck.notes.slice(0, PREVIEW_NOTES).map((note) => {
      const type = types.get(note.noteType)!
      const position = firstCard.get(note.id)
      return {
        id: note.id,
        type,
        fields: note.fields,
        // A cloze note type has one template, whichever gap the card is for.
        card: position !== undefined && deck.noteTypes[type].isCloze ? 0 : position,
      }
    }),
    media: deck.media.slice(0, PREVIEW_MEDIA),
    report: { skipped: shorten(deck.report.skipped), willNotWork: shorten(deck.report.willNotWork), unchecked: deck.report.unchecked,
      totals: { skipped: deck.report.skipped.length, willNotWork: deck.report.willNotWork.length },
    },
  }
}

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fillCard, MAX_SIDE_LENGTH } from './template'

const expected = JSON.parse(readFileSync(new URL('../../tests/fixtures/expected.json', import.meta.url), 'utf8')) as {
  notes: { id: string; noteType: string; fields: string[] }[]
  cards: { note: string; ord: number; question: Rendered; answer: Rendered }[]
  noteTypes: { id: string; name: string; fields: string[]; templates: { question: string; answer: string }[] }[]
}
interface Rendered {
  html: string
  sounds: string[]
}

const japanese = expected.noteTypes.find((type) => type.name === 'WR Japanese')!
const cards = expected.cards.flatMap((card) => {
  const note = expected.notes.find((item) => item.id === card.note)!
  return note.noteType === japanese.id ? [{ card, note }] : []
})
// Anki marks where a sound plays; here the marker is taken out and listed.
const anki = ({ html, sounds }: Rendered) => ({ html: html.replace(/\[anki:play:[qa]:\d+\]/g, ''), sounds })

const fill = (question: string, answer: string, value: string) => fillCard({ question, answer }, ['F'], [value])

describe('templates', () => {
  it('has all six Japanese cards to compare', () => expect(cards).toHaveLength(6))

  it.each(cards)('matches what Anki renders for note $note.id, card $card.ord', ({ card, note }) => {
    const filled = fillCard(japanese.templates[card.ord], japanese.fields, note.fields)
    expect(filled.question).toEqual(anki(card.question))
    expect(filled.answer).toEqual(anki(card.answer))
    expect(filled.unsupported).toEqual([])
  })

  it('gives kanji its reading, across "&nbsp;", and leaves other brackets alone', () => {
    const { question } = fill('{{furigana:F}}', '', '朝&nbsp;食[た]べる [1] [sound:a.mp3]')
    expect(question).toEqual({ html: '朝<ruby><rb>食</rb><rt>た</rt></ruby>べる [1] ', sounds: ['a.mp3'] })
  })

  it('starts by itself only what the answer adds to {{FrontSide}}', () => {
    const template = { question: '{{Q}}', answer: '{{FrontSide}}{{A}}' }
    const values = ['[sound:q.mp3]', '[sound:a.mp3]']
    const filled = fillCard(template, ['Q', 'A'], values)
    expect(filled.answer.sounds).toEqual(['q.mp3', 'a.mp3'])
    expect(filled.answerAutoplay).toEqual(['a.mp3'])
    // Asked for again by the answer itself, it does start again.
    expect(fillCard({ ...template, answer: '{{FrontSide}}{{Q}}' }, ['Q', 'A'], values).answerAutoplay).toEqual(['q.mp3'])
    expect(fillCard({ ...template, answer: '{{FrontSide}}' }, ['Q', 'A'], values).answerAutoplay).toEqual([])
  })

  it('never makes a sound, or a refusal, out of what is left without those of {{FrontSide}}', () => {
    // Taking "[sound:q.wav]" out of the middle would leave "[sound:word.wav]".
    const around = '[sound:{{FrontSide}}.wav]'
    const one = fill('{{F}}', around, 'word[sound:q.wav]')
    expect(one.answer).toEqual({ html: '[sound:word.wav]', sounds: ['q.wav'] })
    expect(one.answerAutoplay).toEqual([])
    // With as many sounds as a side may have, an eleventh would stop the card.
    const ten = Array.from({ length: 10 }, (_, index) => `[sound:${index}.wav]`).join('')
    const full = fill('{{F}}', around, `word${ten}`)
    expect(full.answer.sounds).toHaveLength(10)
    expect(full.answerAutoplay).toEqual([])
  })

  it('shows the field and says so when a feature is not supported', () => {
    const filled = fill('{{cloze:F}}{{#F}}x{{/F}}{{Tags}}', '', 'text')
    expect(filled.question.html).toBe('textx')
    expect(filled.unsupported).toEqual(['the "cloze" filter', 'conditional sections', '{{Tags}}'])
  })

  it('refuses a card that grows too large, without cutting it', () => {
    const half = 'x'.repeat(MAX_SIDE_LENGTH / 2)
    expect(fill('{{F}}{{F}}', '', half).question.html).toHaveLength(MAX_SIDE_LENGTH)
    expect(() => fill('{{F}}{{F}}y', '', half)).toThrow('too large')
    expect(() => fill('{{F}}', '{{FrontSide}}{{FrontSide}}{{F}}', half)).toThrow('too large')
    expect(() => fill('{{kana:F}}', '', `${half}${half}x`)).toThrow('too large')
  })

  it('refuses a long chain of filters', () => {
    expect(() => fill(`{{${'kana:'.repeat(5000)}F}}`, '', 'a'.repeat(1000))).toThrow('too many filters')
  })

  it('refuses filter work that adds up, although the result stays small', () => {
    const value = `${'a'.repeat(150_000)}[b]`
    expect(fill('{{kana:F}}', '', value).question.html).toBe('b')
    expect(() => fill('{{kana:F}}'.repeat(100), '', value)).toThrow('too much work')
  })

  it.each(['a', 'a[', '[sound:', '>', ' a'])('stays quick on a long run of "%s"', (part) => {
    const started = Date.now()
    fill('{{furigana:F}}', '', part.repeat(Math.floor(MAX_SIDE_LENGTH / part.length)))
    expect(Date.now() - started).toBeLessThan(1000)
  })
})

import { expect, type Page, test } from '@playwright/test'
import { cardDeck } from '../helpers/make-deck'
import { back, card, choose, openNote, showAnswer } from './app'
import { cardSounds, heard, listen, type Sounds, wav } from './sounds'

// Each lasts a different time, so that its size says which one it is.
const FIRST = ['first.wav', wav(0.4)] as [string, Uint8Array]
const SECOND = ['second.wav', wav(0.6)] as [string, Uint8Array]
const ANSWER = ['answer.wav', wav(0.5)] as [string, Uint8Array]
const [first, second, answer] = [3244, 4844, 4044]
// For the tests that cut a sound off: far from over when they do, on any computer.
const LONG = ['first.wav', wav(8)] as [string, Uint8Array]
const long = 64044
const both = (size: number) => [`playing ${size}`, `ended ${size}`]

const twoAndOne = (one = FIRST) =>
  cardDeck({ front: 'word[sound:first.wav][sound:second.wav]', back: 'meaning[sound:answer.wav]', sounds: [one, SECOND, ANSWER] })

async function open(page: Page, file: Uint8Array) {
  await choose(page, file)
  await openNote(page)
}

/** The speaker button inside the card. */
const speaker = (page: Page, number?: number) =>
  page.getByRole('button', { name: number ? `Play audio ${number}` : 'Play audio', exact: true })

/** Holds back the request for the card's media until the test lets it go. */
const holdMedia = (page: Page) =>
  page.addInitScript(() => {
    const held: (() => void)[] = []
    const Real = window.Worker
    window.Worker = class extends Real {
      postMessage(message: { kind: string }) {
        if (message.kind === 'media') held.push(() => super.postMessage(message))
        else super.postMessage(message)
      }
    }
    Object.assign(window, { releaseMedia: () => held.splice(0).forEach((send) => send()) })
  })
const releaseMedia = (page: Page) => page.evaluate(() => (window as unknown as { releaseMedia: () => void }).releaseMedia())

/** Every player is quiet and holds nothing, and every address made for the card is given up. */
const leftOver = (page: Page) =>
  page.evaluate(() => {
    const { players, made, revoked } = (window as unknown as { sounds: Sounds }).sounds
    return {
      busy: players.filter((player) => !player.paused || player.hasAttribute('src')).length,
      // All but the app's own clip of silence.
      kept: [...made].filter(([url, size]) => size !== 444 && !revoked.has(url)).length,
    }
  })

test("on an iPhone's terms, sounds that arrive late play by themselves, in turn", { tag: '@published' }, async ({ page }) => {
  await listen(page, 'iphone')
  await holdMedia(page)
  await page.goto('./')
  await open(page, await twoAndOne())
  await expect(page.getByRole('status')).toHaveText('Loading the card...')
  // Long after the tap that opened the card, and once what it started has played.
  await expect.poll(async () => (await heard(page)).map((entry) => entry.what)).toContain('unlocked')
  await releaseMedia(page)

  await expect.poll(() => cardSounds(page)).toEqual([...both(first), ...both(second)])

  // The answer adds one; the question's two, brought along by {{FrontSide}}, stay quiet.
  await showAnswer(page).click()
  await expect.poll(() => cardSounds(page)).toEqual([...both(first), ...both(second), ...both(answer)])
  await expect(speaker(page, 3)).toBeVisible()
  const log = await heard(page)
  expect(log.filter((entry) => entry.what === 'refused')).toEqual([])
  expect(new Set(log.map((entry) => entry.player))).toEqual(new Set([0]))
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('an answer with no sound of its own stops the question and stays silent', async ({ page }) => {
  await listen(page, 'iphone')
  await page.goto('./')
  await open(page, await cardDeck({ front: 'word[sound:first.wav][sound:second.wav]', sounds: [LONG, SECOND] }))
  await expect.poll(() => cardSounds(page, 'playing')).toEqual([`playing ${long}`])
  await showAnswer(page).click()
  await expect(card(page).getByText('meaning')).toBeVisible()
  expect((await leftOver(page)).busy).toBe(0)
  // Anything still waiting would have started by now.
  await page.waitForTimeout(1000)
  expect(await cardSounds(page, 'playing')).toEqual([`playing ${long}`])
})

test('a tap on a speaker stops what is playing and what was waiting', async ({ page }) => {
  await listen(page, 'iphone')
  await page.goto('./')
  await open(page, await twoAndOne(LONG))
  await expect.poll(() => cardSounds(page, 'playing')).toEqual([`playing ${long}`])
  await speaker(page, 2).click()
  await expect.poll(() => cardSounds(page)).toEqual([`playing ${long}`, ...both(second)])
  await page.waitForTimeout(800)
  expect(await cardSounds(page)).toEqual([`playing ${long}`, ...both(second)])

  // Again, from the beginning.
  await speaker(page, 2).click()
  await expect.poll(() => cardSounds(page, 'ended')).toEqual([`ended ${second}`, `ended ${second}`])
  expect((await heard(page)).filter((entry) => entry.what === 'play').at(-1)!.at).toBe(0)
})

test('where nothing may play by itself, nothing is said and the speaker works', async ({ page }) => {
  await listen(page, 'taps only')
  await page.goto('./')
  await open(page, await twoAndOne())
  await expect.poll(() => cardSounds(page, 'refused')).toEqual([`refused ${first}`])
  await expect(speaker(page, 1)).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await speaker(page, 1).click()
  await expect.poll(() => cardSounds(page)).toEqual(both(first))
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a sound that cannot be played is passed over, and says so only when tapped', async ({ page }) => {
  await listen(page)
  await page.goto('./')
  const broken = ['broken.wav', new Uint8Array(Buffer.from('not a sound'))] as [string, Uint8Array]
  await open(page, await cardDeck({ front: 'word[sound:broken.wav][sound:second.wav]', sounds: [broken, SECOND] }))
  await expect.poll(() => cardSounds(page)).toEqual(both(second))
  await expect(page.getByRole('alert')).toHaveCount(0)
  const reports: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') reports.push(message.text())
  })
  await speaker(page, 1).click()
  await expect(page.getByRole('alert')).toHaveText('This sound could not be played.')
  // The browser says it twice, by an event and by refusing play(): the app, once.
  await page.waitForTimeout(500)
  expect(reports).toHaveLength(1)
})

test('a sound made by the template around a field is unlocked by the tap too', async ({ page }) => {
  await listen(page, 'iphone')
  await page.goto('./')
  // Neither the template nor the field holds "[sound:" by itself.
  await open(page, await cardDeck({ question: '[{{Front}}]', front: 'sound:first.wav', sounds: [FIRST] }))
  await expect.poll(() => cardSounds(page)).toEqual(both(first))
})

test('a card whose only sound is on the answer leaves the player alone until then', async ({ page }) => {
  await listen(page, 'iphone')
  await page.goto('./')
  await open(page, await cardDeck({ back: 'meaning[sound:answer.wav]', sounds: [ANSWER] }))
  await expect(speaker(page)).toHaveCount(0)
  await expect(showAnswer(page)).toBeEnabled()
  expect(await heard(page)).toEqual([])
  await showAnswer(page).click()
  await expect.poll(() => cardSounds(page)).toEqual(both(answer))
})

test('a sound that fails after starting is passed over, and says so only when tapped', async ({ page }) => {
  await listen(page, 'iphone')
  await page.goto('./')
  await open(page, await twoAndOne(LONG))
  // What a browser does when a file turns out to be damaged part of the way through.
  const fail = () =>
    page.evaluate(() => (window as unknown as { sounds: Sounds }).sounds.players[0].dispatchEvent(new Event('error')))

  await expect.poll(() => cardSounds(page, 'playing')).toEqual([`playing ${long}`])
  await fail()
  await expect.poll(() => cardSounds(page, 'playing')).toEqual([`playing ${long}`, `playing ${second}`])
  await expect(page.getByRole('alert')).toHaveCount(0)

  await speaker(page, 1).click()
  await expect.poll(() => cardSounds(page, 'playing')).toEqual([`playing ${long}`, `playing ${second}`, `playing ${long}`])
  await fail()
  await expect(page.getByRole('alert')).toHaveText('This sound could not be played.')
})

test('leaving before the sounds arrive means they never play', async ({ page }) => {
  await listen(page, 'iphone')
  await holdMedia(page)
  await page.goto('./')
  await open(page, await twoAndOne())
  await expect(page.getByRole('status')).toHaveText('Loading the card...')
  await back(page).click()
  await releaseMedia(page)
  await page.waitForTimeout(1000)
  expect(await cardSounds(page, 'play', 'playing', 'refused')).toEqual([])
  expect(await leftOver(page)).toEqual({ busy: 0, kept: 0 })
})

for (const where of ['the list', 'another file'] as const) {
  test(`going to ${where} stops the sounds and lets go of them`, async ({ page }) => {
    await listen(page, 'iphone')
    await page.goto('./')
    await open(page, await twoAndOne(LONG))
    await expect.poll(() => cardSounds(page, 'playing')).toEqual([`playing ${long}`])
    await back(page).click()
    if (where === 'another file') {
      await back(page).click()
      await choose(page, 'tests/fixtures/wr-modern.apkg')
      await expect(page.getByRole('heading', { name: 'Import preview' })).toBeVisible()
    }
    // Anything still waiting would have started by now.
    await page.waitForTimeout(1000)
    expect(await cardSounds(page)).toEqual([`playing ${long}`])
    expect(await leftOver(page)).toEqual({ busy: 0, kept: 0 })
  })
}

test('a card without sound touches no player and says nothing', async ({ page }) => {
  await listen(page, 'iphone')
  await page.goto('./')
  await open(page, await cardDeck())
  await showAnswer(page).click()
  await expect(card(page).getByText('meaning')).toBeVisible()
  expect(await heard(page)).toEqual([])
  await expect(page.getByRole('alert')).toHaveCount(0)
})

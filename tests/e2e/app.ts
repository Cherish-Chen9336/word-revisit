// How the tests get around the app's screens.
import { expect, type Page } from '@playwright/test'

export type Deck = string | Uint8Array

export const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
export const back = (page: Page) => page.getByRole('button', { name: 'Back', exact: true })
export const showAnswer = (page: Page) => page.getByRole('button', { name: 'Show answer' })
export const card = (page: Page) => page.getByTestId('card').locator('.card')
export const frame = (page: Page) => page.locator('.card-clip')

export async function choose(page: Page, file: Deck, name = 'made.apkg') {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import deck' }).click()
  await (await chooser).setFiles(
    typeof file === 'string' ? file : { name, mimeType: 'application/octet-stream', buffer: Buffer.from(file) },
  )
}

/** Opens a folded row of the preview, such as "Notes" or "Media", if it is closed. */
export async function unfold(page: Page, name: string) {
  const fold = section(page, name).locator('details')
  await expect(fold).toHaveCount(1)
  if ((await fold.getAttribute('open')) === null) await fold.locator('summary').click()
}

/** From the preview to one note's card. Without a name, the first note. */
export async function openNote(page: Page, note?: string) {
  await unfold(page, 'Notes')
  const buttons = section(page, 'Notes').getByRole('button')
  await (note === undefined ? buttons.first() : section(page, 'Notes').getByRole('button', { name: note, exact: true })).click()
}

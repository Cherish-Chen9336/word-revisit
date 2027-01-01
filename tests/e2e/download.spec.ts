// What Caesar needs on her phone: the test deck as a file to save, and the
// version of the app she is looking at.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { buffer } from 'node:stream/consumers'
import { expect, test } from '@playwright/test'
import { EXPECTED_COMMIT, PUBLISHED_URL } from './preview-address'

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }

test('the page shows its version and hands over the test deck unchanged', { tag: '@published' }, async ({ page }) => {
  await page.goto('./')

  // A copy built elsewhere shows the commit named in WR_COMMIT (any, if none is
  // named); one built for this run shows ours.
  const commit = PUBLISHED_URL
    ? `${EXPECTED_COMMIT ?? '[0-9a-f]{7}'}[0-9a-f]*`
    : execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim()
  await expect(page.getByText(new RegExp(`^Version ${version.replaceAll('.', '\\.')} \\(${commit}\\)$`))).toBeVisible()

  const link = page.getByRole('link', { name: 'Download the test deck' })
  await expect(link).toHaveAttribute('download', 'wr-modern.apkg')
  const started = page.waitForEvent('download')
  await link.click()
  const download = await started
  expect(download.suggestedFilename()).toBe('wr-modern.apkg')
  // A stream also works when the browser runs in a container.
  const bytes = await buffer(await download.createReadStream())
  expect(bytes.equals(readFileSync('tests/fixtures/wr-modern.apkg'))).toBe(true)
})

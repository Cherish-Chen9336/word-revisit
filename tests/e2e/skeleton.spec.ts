import { expect, test } from '@playwright/test'
import { BASE_PATH } from './preview-address'

test('the built app opens with its title and the file button', async ({ page, baseURL }) => {
  const violations: string[] = []
  const requests: string[] = []
  const errors: string[] = []
  await page.exposeFunction('reportViolation', (text: string) => violations.push(text))
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const report = (window as unknown as { reportViolation: (text: string) => void }).reportViolation
      report(`${event.violatedDirective} ${event.blockedURI}`)
    })
  })
  const loaded: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  page.on('response', (response) => {
    if (response.ok()) loaded.push(new URL(response.url()).pathname)
  })
  page.on('pageerror', (error) => errors.push(error.message))

  await page.goto('./')

  await expect(page).toHaveTitle('Word Revisit')
  await expect(page.getByRole('button', { name: 'Choose a deck file' })).toBeVisible()
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveCount(1)
  await page.waitForLoadState('networkidle')
  expect(errors).toEqual([])
  expect(violations).toEqual([])
  expect(requests.length).toBeGreaterThan(0)
  expect(requests.filter((url) => new URL(url).origin !== new URL(baseURL!).origin)).toEqual([])
  // The published site lives in a sub-folder: nothing may be asked for outside it.
  expect(requests.filter((url) => !new URL(url).pathname.startsWith(BASE_PATH))).toEqual([])
  for (const ending of ['.js', '.css']) {
    const assets = loaded.filter((path) => path.startsWith(`${BASE_PATH}assets/`) && path.endsWith(ending))
    expect(assets, `a ${ending} file loaded from ${BASE_PATH}assets/`).not.toEqual([])
  }
})

// Proof that the security policy blocks, and is not merely present. Both attempts
// are harmless, and the picture's address is answered here, so nothing leaves.
test('the security policy blocks an inline script and a picture from elsewhere', async ({ page }) => {
  let pictureRequests = 0
  await page.route('https://canary.invalid/**', (route) => {
    pictureRequests++
    return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' })
  })
  await page.goto('./')

  const result = await page.evaluate(async () => {
    const blocked: string[] = []
    document.addEventListener('securitypolicyviolation', (event) => blocked.push(event.effectiveDirective))

    const script = document.createElement('script')
    script.textContent = 'window.__canary = 1'
    document.body.append(script)

    const picture = new Image()
    const outcome = await new Promise<string>((resolve) => {
      picture.onload = () => resolve('loaded')
      picture.onerror = () => resolve('refused')
      picture.src = 'https://canary.invalid/canary.svg'
    })
    // Violation events are delivered a moment after the refusal.
    await new Promise((resolve) => setTimeout(resolve, 200))
    return { scriptRan: '__canary' in window, outcome, blocked }
  })

  expect(result.scriptRan).toBe(false)
  expect(result.outcome).toBe('refused')
  expect(result.blocked).toContain('img-src')
  expect(result.blocked.some((directive) => directive.startsWith('script-src'))).toBe(true)
  expect(pictureRequests).toBe(0)
})

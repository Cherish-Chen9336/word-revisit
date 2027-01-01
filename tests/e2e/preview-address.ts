// Where the built app is served while the browser tests run.
export const PREVIEW_PORT = 4173
export const PREVIEW_HOST = `localhost:${PREVIEW_PORT}`
export const BASE_PATH = '/word-revisit/'
export const PREVIEW_URL = `http://${PREVIEW_HOST}${BASE_PATH}`

// Set WR_URL to check a copy that is already being served, such as the published
// site: nothing is built or served here, and only the "@published" tests run.
const given = process.env.WR_URL
export const PUBLISHED_URL = given ? new URL(given.endsWith('/') ? given : `${given}/`).href : undefined
export const TEST_URL = PUBLISHED_URL ?? PREVIEW_URL
export const TEST_HOST = new URL(TEST_URL).host

// With WR_URL: the commit that copy has to show, as when checking a release.
// A value that is not a commit hash, an empty one included, stops the run.
const commit = process.env.WR_COMMIT
if (commit !== undefined && !/^[0-9a-f]{7,40}$/.test(commit)) {
  throw new Error(`WR_COMMIT must be a commit hash of 7 to 40 characters, not "${commit}"`)
}
export const EXPECTED_COMMIT = commit?.slice(0, 7)

# word-revisit

My own flashcard app for English and Japanese words that imports Anki decks

The rules of the project are in `CLAUDE.md`.

## Running it

    nvm use          # select Node 24
    npm ci           # install the exact library versions
    npm run dev      # local preview, at the address it prints

The checks to run before a commit are listed in `CLAUDE.md`. Test decks: see
`tools/README.md`.

## Browser tests

`npm run test:e2e` runs them in Chromium and WebKit. Once, first:

    PLAYWRIGHT_SKIP_BROWSER_GC=1 npx playwright install chromium webkit

The setting stops Playwright from deleting browser builds that other projects use.
Both engines must pass: running or skipping only one counts as a failure.

**Podman** (a tool that runs programs in a sealed box, a "container") is needed
where Playwright's WebKit cannot start, as on Fedora. The tests then run WebKit
inside Playwright's official image, `mcr.microsoft.com/playwright`, in the same
version as `@playwright/test`. The first run downloads it (a few gigabytes). The
container is removed after the run, also when the run is stopped. Podman must be
"rootless" (run without administrator rights); the tests refuse it otherwise.
The container runs on a podman network named `word-revisit-internal`, which has
no way out to this computer or the internet; the first run creates it and it stays. Where WebKit starts directly, as it should on
Ubuntu, podman is not used.

## Published site

GitHub runs the checks on every push to `main` and on pull requests (`.github/workflows/ci.yml`).
Only a push to `main` that passes them is published, at
https://cherish-chen9336.github.io/word-revisit/.

To check a copy that is already being served, such as that one:

    WR_URL=https://cherish-chen9336.github.io/word-revisit/ npm run test:e2e

Nothing is built; only the tests marked `@published` run, in both engines.

A release check also names the commit that was pushed, so that an older copy
still being served fails:

    WR_COMMIT=$(git rev-parse HEAD) WR_URL=https://cherish-chen9336.github.io/word-revisit/ npm run test:e2e

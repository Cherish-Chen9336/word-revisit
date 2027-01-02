# Word Revisit

A personal flashcard app for English and Japanese words. It opens Anki deck files (`.apkg`), shows cards the way their authors designed them, and brings each card back for review on a schedule. It runs in the browser on a phone and on a computer, and can be installed to the home screen.

## Working with the owner

- The owner does not write code. Explain choices in plain English and define each technical term the first time it comes up.
- The owner is building this to learn. When a test or a bug shows how flashcards, memory scheduling or the Anki file format works, explain it in two or three sentences.
- Larger steps are planned first (`.team/plans/`) and approved by the owner before any code is written.
- Interface text is in English, short and plain.

## Scope

- In scope: one user, on her own devices. Import `.apkg` decks, show cards, review on a schedule, back up and restore.
- Out of scope until the owner decides otherwise: accounts, servers, automatic sync between devices, app stores, sharing decks, syncing with AnkiWeb, saving decks back for Anki, reading Anki's own review progress, running the JavaScript that some decks put inside cards, loading anything from other websites.
- The owner wishes to have the app in the Apple and Android stores one day. That is decided after the phone try-out (roadmap, point 5). Until then, keep it possible: all logic in the web app, storage and file access behind `src/store/` and `src/backup/`, permissive licenses only.
- "Anki" is a trademark of Ankitects. Never use it in the app's name or icon. Saying "imports Anki decks" is fine.

## Stack

- Node 24 (see `.nvmrc`; run `nvm use` before any npm command). TypeScript, React, Vite, Vitest (tests), Oxlint (style checks), Playwright (tests in real browser engines).
- Libraries the app ships with, all under permissive licenses: `fflate` (MIT, zip files), `fzstd` (MIT, zstd decompression), `@sqlite.org/sqlite-wasm` (Apache-2.0, the official SQLite engine), `dompurify` (used under Apache-2.0, cleans card HTML), `idb` (ISC, the browser's database IndexedDB), `ts-fsrs` (MIT, the FSRS scheduler).
- Versions are pinned exactly (a plain version number, no ranges). Upgrade one library at a time, on purpose, and rerun every check.
- Everything the app needs is inside the app. It never loads code, fonts, pictures or data from another website.

## How the code is divided

| Folder | Job | The only place that may use |
|---|---|---|
| `src/apkg/` | Deck reader: bytes of a file in, plain data out. No screen code, no storage | `fzstd`, `@sqlite.org/sqlite-wasm`, `fflate` |
| `src/render/` | Turns a note and its template into safe HTML and CSS | `dompurify` |
| `src/scheduler/` | Decides when a card comes back | `ts-fsrs` |
| `src/store/` | Saves decks, cards, media and review history on the device | `idb` |
| `src/backup/` | Writes and checks backup files | `fflate` (shared with `src/apkg/`) |
| `src/ui/` | Screens. Uses the folders above, never the libraries directly | |

A test enforces the last column, including libraries loaded on demand or passed on by another file. Everything except `src/ui/` is tested without a screen.

## Rules for reading deck files

A deck file comes from the internet and is untrusted: its zip, its database, its text and its file names. A backup file is treated the same way, with the same limits.

| What is in the file | Database to read | What it is |
|---|---|---|
| `meta` says version 3 (current export) | `collection.anki21b` | A SQLite database (schema 18) compressed with zstd. Media list is compressed, not JSON; each media file is compressed on its own |
| `meta` says version 2 ("support older versions" export) | `collection.anki21` | A plain SQLite database (schema 11). Media list is JSON |
| `meta` says version 1 | `collection.anki2` | Schema 11. Media list is JSON |
| No `meta` (old decks, most decks written by other tools) | `collection.anki21` if present, otherwise `collection.anki2` | Schema 11. Media list is JSON |

- All of these are supported. The choice follows the table, as Anki does. Never "try whichever opens". Newer exports also contain a decoy `collection.anki2` holding one note that says "Please update to the latest Anki version", in the exporter's language. Importing it is a bug.
- If the chosen database is missing or damaged, or `meta` is unreadable or names a version we do not know, stop with a plain message. Never fall back to another database in the file.
- Check the schema number inside the database (`col.ver`) and refuse numbers we have not tested.
- Newer databases sort names with a rule called `unicase` that exists only inside Anki. We register a stand-in rule with that name, and no query sorts, compares or searches by a name: every query orders by numeric ids. A counter proves the stand-in was never called; if it was, the import fails.
- An export may mark its database as using a "write-ahead log" (bytes 18 and 19 of the file are both `2`). On our own copy we set both to `1`. Both already `1` is left as is. Anything else is refused.
- Open the database read-only, with fixed queries only. Before reading rows, confirm that each needed name is an ordinary table with the expected columns (not a view, not a virtual table).
- Ids are kept exactly, as text. Never pass them through ordinary JavaScript numbers. An id that is not a whole number makes the file "damaged".
- Keep what Anki stored: every field of a note as written (empty ones too), its id and GUID (its permanent identity), tags, note type, templates, styling, each card's deck and position. Never flatten a note to "front and back".
- Text taken from the file's JSON is copied field by field into our own records; collections keyed by ids use a `Map`.
- Media names are labels for looking a file up, never a path or a web address. Names with path separators, control characters, or that collide after Unicode normalisation are skipped and reported.
- The file chooser accepts any file; the type is decided from the contents. (A chooser limited to `.apkg` can grey the file out on an iPhone.)

**Limits and stopping**

- Check the file's size before reading it. Every limit applies to bytes actually produced, not to the size a file claims.
- One overall memory budget covers what is held at once during a read: the file, the decompressed database, the engine's own copy of it, and the records handed to the screen. Room is reserved before each of these stages; a stage that would cross the budget is not started. Larger files are refused with a plain message.
- Decompression is bounded: refuse a stream whose header asks for more memory than allowed before starting, and stop as soon as the output budget is crossed.
- Reading runs off the screen's thread (in a "worker"), can be cancelled, and is stopped after a time limit. A read that was stopped can never deliver a late result. After a stop the app works normally.
- The preview reads the media list only. Media contents are opened one file at a time, and only for a card the owner is looking at or when she confirms the import. Each file, the number of files, and their total size have limits.

**Results**

- A read either succeeds with a report (what came in, what was skipped and why, what will not work: scripts, unknown template features, links to other websites, missing media) or fails with a plain message. The report covers the whole deck, not only the notes shown in the preview.
- Nothing from a failed or cancelled read is ever saved.
- Every change to the reader is tested against exports made by Anki itself; hostile cases are tested with files built for the purpose.

## Rules for showing cards

- Cards are shown as designed within the supported template features (see the roadmap); anything unsupported is reported, and the field's text is still shown.
- Card HTML and CSS are untrusted. HTML passes through the cleaner in `src/render/`. Deck styling passes through our own style filter there: no `@import`, no addresses except the deck's own media, nothing that positions content outside the card. Deck scripts never run.
- A card is drawn inside a sealed area of the page (a "shadow root") that is also clipped to its box, so its styling cannot change the app's own screens and it cannot cover the app's buttons.
- The page carries a Content-Security-Policy (a browser rule that blocks scripts and network requests the app did not ship). Scripts: only the app's own files, never loosened. Pictures, audio and fonts: only from the app or from the device's own storage (`blob:`). Styles: the app's own files, plus style attributes on cleaned card HTML.
- The answer buttons stay in the same place when the answer is revealed.
- The app has one clean look that follows the phone's light or dark setting. A card is on white in both unless its deck sets its own background, inside a frame the app owns, which a deck cannot change.
- A deck with no design of its own (only Anki's automatic starting style) gets the app's card style. A deck with its own design stays as its author made it.
- The question's sounds play by themselves when the card appears, and the answer's own sounds when the answer is shown. Each sound with a file has a speaker button, beside it where there is room and otherwise above the card, that plays it again from the start.
- Japanese: keep text exactly as stored, mark it `lang="ja"`, and support Anki's furigana fields (`食[た]べる` shows た above 食) through the `furigana`, `kana` and `kanji` template filters. The test for "correct" is Anki's own output for the same card.

## Rules for saving

- One rating = one all-or-nothing write: the card's new state and its line in the review history are saved together, or neither is. Undo is the same.
- Every failed save is shown on screen in plain words. The app never carries on silently in memory.
- An import is staged and becomes visible in one switch, only when every part of it has been saved. Leftovers of an interrupted import are removed at the next start; the existing collection is never touched by a failed import.
- **Importing again.** A note is the same note if its GUID matches. A card is the same card if its note's GUID and its position match (this is Anki's own rule).

  | Incoming note | What happens |
  |---|---|
  | GUID not known | Added, cards new |
  | GUID known, same note type, fields and tags identical | Unchanged |
  | GUID known, same note type, fields or tags differ, file's copy is newer | Updated. Cards that still exist keep their history and due date. Cards new in the file are added as new. If a cloze note's gaps changed, it is also listed under "please check" |
  | GUID known, same note type, fields or tags differ, file's copy is not newer (older or equal time) | Skipped and reported |
  | GUID known, note type differs | Skipped and reported. Never reset silently |

  "Same note type" means the same id, the same field names in order, and the same template names in order. Changed template text under the same names is taken from the newer copy. An import never deletes or moves anything: notes and cards missing from the file stay, and existing cards stay in their deck; both are reported. The preview shows the count for each row before anything is saved.
- Media is stored by its fingerprint (SHA-256), and each note and note type remembers which fingerprint each of its file names means. Two decks using the same file name cannot overwrite each other. A note's media is refreshed only when the note is added or updated.
- **Backups.** One file holds everything: notes, note types, decks, cards, review history, scheduler settings, app settings, media and the name-to-fingerprint lists. It carries a format version and a fingerprint of every part. Restoring checks the whole file first (fingerprints, and that every card has its note and every note its note type), then replaces the collection in one switch; the old collection stays until the switch has succeeded. Restoring replaces, it does not merge, and the screen says so with counts before she confirms. The app shows when the last backup file was created and how many reviews have been made since.
- The saved data has a version number. A change to it comes with a test that loads data saved by the previous version, and a backup made by the previous version.

## Rules for scheduling

- The model is FSRS-6, set explicitly. A library's default must never decide it.
- Scheduler settings (model, parameters, target retention, learning steps, maximum interval, "fuzz", the hour the study day starts) are stored once as a numbered version. Changing a setting creates a new version; old versions are never edited. Each line of review history names the version it used. Cards store only their own memory state and due time.
- The full review history is kept, so a later scheduler can replay it.
- Due times are stored as exact moments. The study day starts at 4 am in the time zone the device is in when the question is asked; after travel, earlier reviews are counted by the new zone.
- After a card is rated, other cards of the same note are held back until the next study day.
- Tests replay fixed histories with fixed clocks, across the 4 am boundary and across a time-zone change.

## Privacy

- Decks, media and review history stay on the owner's device. The hosting service serves only the app's own files. No analytics, no tracking, no accounts.
- Never commit a deck the team did not make itself. Downloaded decks, the owner's own cards and her backups go in `local-decks/`, which git ignores. The same goes for anything that shows their contents: logs, screenshots, Playwright traces, test reports.
- Test decks in `tests/fixtures/` are made by `tools/make-fixtures.py` from content written for this project.
- No API keys and nothing that bills per use.

## Licenses

- Shipped libraries, including the ones they bring with them, must carry one of: MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD. A dual license written "A OR B" passes if one side is on the list. `npm run check:licenses` enforces this over the whole shipped set.
- Do not copy code from GPL or AGPL projects (this includes Anki itself, `stevenfarless/flashcards` and its forks), or from projects with no license (`Hailmit/flipme`). Reading them to learn how a format or an idea works is fine. Where a GPL project contains MIT code from an earlier project, take it only from that earlier project.
- Code from permissively licensed projects may be reused if its copyright notice is kept. Record every reuse and every shipped library, with its license text, in `THIRD_PARTY_NOTICES.md`.
- The Anki Python package (AGPL) is used only as a tool to make test decks (`tools/`). It is never shipped or imported by the app.

## Commands

- `nvm use` selects Node 24. `npm ci` installs the exact library versions.
- `npm test` runs the unit tests. `npm run lint` checks style. `npm run build` checks types and builds into an emptied `dist/`. `npm run check:licenses` checks licenses. `npm run dev` starts a local preview.
- `npm run test:e2e` builds the app and tests it in Chromium and WebKit (the engine behind Safari). First use needs `PLAYWRIGHT_SKIP_BROWSER_GC=1 npx playwright install chromium webkit`.
- `python3 tools/make-fixtures.py` regenerates the test decks (setup in `tools/README.md`).

## Checks before any commit

1. `npm test`, `npm run test:e2e`, `npm run lint`, `npm run build`, `npm run check:licenses` all pass, run after the last change, and each really ran tests (a run with no tests counts as a failure).
2. Vorenus has passed the task's "Done when" list on that exact version.
3. A Codex read-only review is required for any change to `src/apkg/`, `src/render/`, `src/store/`, `src/backup/` or `src/scheduler/`, and for every milestone as a whole.
4. WebKit on this computer checks the engine, not an iPhone. Nothing is called "works on the phone" until the owner has tried it on hers.

## Commits

- Only the lead commits, after the release checklist in the team rules. One task per commit.
- Message: `T<n>: <what changed, in plain words>`, then the attribution line the session provides.
- Never commit `.team/`, `.claude/agents/`, `.claude/settings.local.json`, `local-decks/`, `node_modules/`, `dist/`, `tools/.venv/`, `test-results/` or `playwright-report/`.

## Roadmap

0. Feasibility check: the engine and one Japanese card with audio work in the built app.
1. First usable slice: import, preview, review offline, undo, backup, restore; tried by the owner on her phone. Template features: plain fields, `{{FrontSide}}`, conditional sections, cloze, the `furigana`, `kana`, `kanji` and `text` filters, pictures, audio.
2. Wider compatibility, in the order her decks need it: more template features, larger decks, her AI-made cards if they are not `.apkg`.
3. Custom needs (chosen by the owner).
4. Progress shared between phone and computer.
5. Decision: app stores, a wrapped app, or stay a home-screen web app.

Mark each milestone done here with its date and review result.

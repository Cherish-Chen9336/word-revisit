# Tools

## make-fixtures.py

Builds the test decks in `tests/fixtures/` with the real Anki engine, the `anki`
Python package 26.11 (AGPL). It is a tool only: never shipped, never imported by
the app.

Setup, once. It needs Python 3.14 or newer (the script uses Python's built-in
zstd compression); the fixtures here were made with Python 3.14.7.

    python3 -m venv tools/.venv
    tools/.venv/bin/pip install anki==26.11

Then, from the project folder:

    python3 tools/make-fixtures.py

The script switches to `tools/.venv` by itself and sets the time zone to UTC, so
the decks do not record where they were made.

| File | What it is |
|---|---|
| `wr-modern.apkg` | Exactly as Anki wrote it, current format |
| `wr-legacy.apkg` | Exactly as Anki wrote it, "support older Anki versions" |
| `wr-old.apkg` | **Repackaged by us** from the legacy export, in the shape of very old decks (`collection.anki2`, no `meta`). Not an Anki export |
| `zeros-5mb.zst` | 5 MiB of zero bytes compressed with zstd |
| `expected.json` | What is in the decks and how Anki itself renders each card, taken from Anki's programming interface |

Regenerating gives new Anki ids and times, so all the files change together.
Commit them together.

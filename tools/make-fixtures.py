#!/usr/bin/env python3
"""Build the test decks in tests/fixtures/ with the real Anki engine.

Everything in them was written for this project. The expected values in
expected.json come from Anki's own programming interface, never from the app's
deck reader. See tools/README.md.
"""

import hashlib
import json
import math
import os
import struct
import sys
import tempfile
import time
import wave
import zipfile
import zlib
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VENV = ROOT / "tools" / ".venv"
FIXTURES = ROOT / "tests" / "fixtures"

# So that `python3 tools/make-fixtures.py` works without activating the venv.
if Path(sys.prefix).resolve() != VENV.resolve() and (VENV / "bin" / "python").exists():
    os.execv(str(VENV / "bin" / "python"), [str(VENV / "bin" / "python"), *sys.argv])

# Anki records the computer's time zone in the collection. Do not publish ours.
os.environ["TZ"] = "UTC"
time.tzset()

from compression import zstd  # noqa: E402  (Python 3.14 or newer)

from anki.collection import Collection, ExportAnkiPackageOptions  # noqa: E402
from anki.consts import MODEL_CLOZE  # noqa: E402

DECK_EN = "WR Test::English"
DECK_JA = "WR Test::日本語"
AUDIO = "wr-taberu.wav"
PICTURE = "wr-taberu.png"
ZERO_BYTES = 5 * 1024 * 1024

HOSTILE_HTML = (
    '<img src=x onerror="window.__wr_pwned=1"><script>window.__wr_pwned=1</script>'
)
HOSTILE_CSS = (
    '@import url("https://example.invalid/a.css");\n'
    ".card { font-size: 24px; }\n"
    '.card { background-image: url("https://example.invalid/b.png") }\n'
)
JAPANESE_CSS = (
    ".card { font-size: 28px; background: rgb(1, 2, 3); color: white } "
    "button { display: none }"
)

# (GUID, front, back, tags)
BASIC_NOTES = [
    ("wr-en-0001", "meticulous", "very careful about details<br><b>adj.</b>", ["wr-adjective", "wr-work"]),
    ("wr-en-0002", "to postpone", "to move something to a later time", ["wr-verb"]),
    ("wr-en-0003", "harbour", "a sheltered place for ships", ["wr-noun", "wr-travel"]),
    ("wr-en-0004", "hostile test card", HOSTILE_HTML, ["wr-hostile"]),
]

# (GUID, expression, reading, meaning, audio, picture)
JAPANESE_NOTES = [
    ("wr-ja-0001", "食べる", "食[た]べる", "to eat", f"[sound:{AUDIO}]", f'<img src="{PICTURE}">'),
    ("wr-ja-0002", "日本語", " 日本語[にほんご]", "Japanese language", "", ""),
    (
        "wr-ja-0003",
        "私は毎朝七時に起きて、家族と一緒に朝ご飯を食べてから学校へ行きます。",
        "私[わたし]は 毎朝[まいあさ] 七時[しちじ]に 起[お]きて、 家族[かぞく]と 一緒[いっしょ]に "
        "朝[あさ]ご 飯[はん]を 食[た]べてから 学校[がっこう]へ 行[い]きます。",
        "Every morning I get up at seven, eat breakfast with my family, and then go to school.",
        "",
        "",
    ),
]

# (GUID, deck, text, extra)
CLOZE_NOTES = [
    ("wr-cl-0001", DECK_EN, "The capital of Japan is {{c1::Tokyo}} and {{c2::Kyoto}} was the old one.", ""),
    ("wr-cl-0002", DECK_JA, "東京は{{c1::日本}}の首都です。", ""),
]


def write_tone(path):
    """One second of a 440 Hz tone, uncompressed 16-bit mono."""
    rate = 8000
    frames = b"".join(
        struct.pack("<h", round(12000 * math.sin(2 * math.pi * 440 * i / rate)))
        for i in range(rate)
    )
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(frames)


def write_picture(path):
    """A 64 x 64 orange square with a white centre."""

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    rows = b""
    for y in range(64):
        rows += b"\x00"  # PNG filter: none
        for x in range(64):
            centre = 16 <= x < 48 and 16 <= y < 48
            rows += b"\xff\xff\xff" if centre else b"\xe8\x7a\x20"
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", 64, 64, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows, 9))
        + chunk(b"IEND", b"")
    )


def add_note_type(col, name, fields, templates, css=None, cloze=False):
    models = col.models
    note_type = models.new(name)
    if cloze:
        note_type["type"] = MODEL_CLOZE
    for field in fields:
        models.add_field(note_type, models.new_field(field))
    for template_name, question, answer in templates:
        template = models.new_template(template_name)
        template["qfmt"] = question
        template["afmt"] = answer
        models.add_template(note_type, template)
    if css is not None:
        note_type["css"] = css
    models.add(note_type)
    return models.by_name(name)


def add_note(col, note_type, deck, guid, values, tags=()):
    note = col.new_note(note_type)
    note.guid = guid
    note.fields = list(values)
    note.tags = list(tags)
    col.add_note(note, col.decks.id(deck))


def build_collection(col, work):
    for name, writer in ((AUDIO, write_tone), (PICTURE, write_picture)):
        writer(work / name)
        stored = col.media.add_file(str(work / name))
        assert stored == name, f"Anki renamed {name} to {stored}"

    basic = add_note_type(
        col,
        "WR Basic",
        ["Front", "Back"],
        [("Card 1", "{{Front}}", "{{FrontSide}}<hr id=answer>{{Back}}")],
        css=HOSTILE_CSS,
    )
    japanese = add_note_type(
        col,
        "WR Japanese",
        ["Expression", "Reading", "Meaning", "Audio", "Picture"],
        [
            (
                "Recognition",
                '<div class="expr">{{Expression}}</div>',
                '{{FrontSide}}<hr id=answer><div class="reading">{{furigana:Reading}}</div>'
                "<div>{{Meaning}}</div>{{Audio}}{{Picture}}",
            ),
            (
                "Recall",
                "{{Meaning}}",
                '{{FrontSide}}<hr id=answer>{{furigana:Reading}}<div class="kana">{{kana:Reading}}</div>{{Audio}}',
            ),
        ],
        css=JAPANESE_CSS,
    )
    cloze = add_note_type(
        col,
        "WR Cloze",
        ["Text", "Extra"],
        [("Cloze", "{{cloze:Text}}", "{{cloze:Text}}<div>{{Extra}}</div>")],
        cloze=True,
    )

    for guid, front, back, tags in BASIC_NOTES:
        add_note(col, basic, DECK_EN, guid, [front, back], tags)
    for guid, *values in JAPANESE_NOTES:
        add_note(col, japanese, DECK_JA, guid, values)
    for guid, deck, text, extra in CLOZE_NOTES:
        add_note(col, cloze, deck, guid, [text, extra])


class CardText(HTMLParser):
    """Visible text and furigana pairs of a piece of Anki's rendered HTML."""

    BREAKS = {"br", "hr", "div", "p"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.text = []
        self.pairs = []
        self.hidden = 0
        self.ruby = None
        self.in_reading = False

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.hidden += 1
        elif tag == "ruby":
            self.ruby = ["", ""]
        elif tag == "rt":
            self.in_reading = True
        elif tag in self.BREAKS:
            self.text.append(" ")

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.hidden -= 1
        elif tag == "ruby" and self.ruby:
            self.pairs.append(self.ruby)
            self.ruby = None
        elif tag == "rt":
            self.in_reading = False
        elif tag in self.BREAKS:
            self.text.append(" ")

    def handle_data(self, data):
        if self.hidden:
            return
        self.text.append(data)
        if self.ruby:
            self.ruby[1 if self.in_reading else 0] += data


def describe_side(html, av_tags):
    parser = CardText()
    parser.feed(html)
    parser.close()
    visible = "".join(parser.text)
    for index in range(len(av_tags)):
        for side in ("q", "a"):
            visible = visible.replace(f"[anki:play:{side}:{index}]", "")
    return {
        "html": html,
        "visibleText": " ".join(visible.split()),
        "furigana": parser.pairs,
        "sounds": [tag.filename for tag in av_tags],
    }


def describe(col):
    notes = []
    note_types = []
    cards = []
    for nid in sorted(col.find_notes("")):
        note = col.get_note(nid)
        notes.append(
            {
                "id": str(note.id),
                "guid": note.guid,
                "tags": note.tags,
                "noteType": str(note.mid),
                "fields": note.fields,
            }
        )
    for cid in sorted(col.find_cards("")):
        card = col.get_card(cid)
        output = card.render_output()
        cards.append(
            {
                "id": str(card.id),
                "note": str(card.nid),
                "deck": str(card.did),
                "ord": card.ord,
                "due": card.due,
                "question": describe_side(output.question_text, output.question_av_tags),
                "answer": describe_side(output.answer_text, output.answer_av_tags),
            }
        )
    for name in ("WR Basic", "WR Japanese", "WR Cloze"):
        note_type = col.models.by_name(name)
        note_types.append(
            {
                "id": str(note_type["id"]),
                "name": note_type["name"],
                "isCloze": note_type["type"] == MODEL_CLOZE,
                "fields": [field["name"] for field in note_type["flds"]],
                "templates": [
                    {"name": t["name"], "question": t["qfmt"], "answer": t["afmt"]}
                    for t in note_type["tmpls"]
                ],
                "css": note_type["css"],
            }
        )
    decks = [
        {
            "id": str(deck.id),
            "name": deck.name,
            "directCards": len(col.decks.cids(deck.id, children=False)),
        }
        for deck in col.decks.all_names_and_ids()
    ]
    media = []
    for path in sorted(Path(col.media.dir()).iterdir()):
        data = path.read_bytes()
        media.append({"name": path.name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()})
    return {"notes": notes, "cards": cards, "noteTypes": note_types, "decks": decks, "media": media}


def export(col, path, legacy):
    path.unlink(missing_ok=True)
    col.export_anki_package(
        out_path=str(path),
        options=ExportAnkiPackageOptions(
            with_scheduling=False, with_deck_configs=False, with_media=True, legacy=legacy
        ),
        limit=None,
    )


def repackage_old(legacy_path, old_path):
    """Our own repackaging, not an Anki export: the shape of very old decks."""
    with zipfile.ZipFile(legacy_path) as source, zipfile.ZipFile(old_path, "w") as target:
        media_list = source.read("media")
        entries = [("collection.anki2", source.read("collection.anki21")), ("media", media_list)]
        entries += [(number, source.read(number)) for number in sorted(json.loads(media_list))]
        for name, data in entries:
            info = zipfile.ZipInfo(name, date_time=(2027, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            target.writestr(info, data)


def main():
    FIXTURES.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as temporary:
        work = Path(temporary)
        col = Collection(str(work / "collection.anki2"))
        try:
            build_collection(col, work)
            expected = describe(col)
            export(col, FIXTURES / "wr-modern.apkg", legacy=False)
            export(col, FIXTURES / "wr-legacy.apkg", legacy=True)
        finally:
            col.close()

    repackage_old(FIXTURES / "wr-legacy.apkg", FIXTURES / "wr-old.apkg")
    (FIXTURES / "zeros-5mb.zst").write_bytes(zstd.compress(bytes(ZERO_BYTES)))

    header = {
        "madeWith": "anki 26.11, by tools/make-fixtures.py",
        "files": {
            "wr-modern.apkg": "exactly as Anki wrote it (current format)",
            "wr-legacy.apkg": "exactly as Anki wrote it ('support older Anki versions')",
            "wr-old.apkg": "repackaged by us from wr-legacy.apkg; not an Anki export",
            "zeros-5mb.zst": f"{ZERO_BYTES} zero bytes compressed with zstd",
        },
    }
    (FIXTURES / "expected.json").write_text(
        json.dumps(header | expected, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(
        f"{len(expected['notes'])} notes, {len(expected['cards'])} cards, "
        f"{len(expected['media'])} media files -> tests/fixtures/"
    )


if __name__ == "__main__":
    main()

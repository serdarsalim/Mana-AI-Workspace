#!/usr/bin/env python3
"""Add a book to Mana's Books shelf.

Two ways in:

  # A plain-text classic (Project Gutenberg Australia layout): we typeset it
  # into an EPUB ourselves.
  python3 -I tools/books/add-book.py --txt 1984.txt --slug nineteen-eighty-four \
      --title "Nineteen Eighty-Four" --author "George Orwell" --year 1949 \
      --source "Project Gutenberg Australia" --source-url https://gutenberg.net.au/ebooks01/0100021.txt \
      --rights "Public domain in Australia, the UK and the EU; US copyright until 2045" \
      --cover "#8e2b22,#f4efe6"

  # Any other source, cleaned into the plain chapter format first (below).
  python3 -I tools/books/add-book.py --plain der-process.txt --lang de --group the-trial ...

  # A ready EPUB (Standard Ebooks): copied as it is.
  python3 -I tools/books/add-book.py --epub candide.epub --slug candide --title Candide ...

The plain chapter format: "# Heading" starts a chapter, "## Line" under it is
the chapter's name (shown in italics and in the contents), "### Line" is a
heading inside the chapter (a place in a travel journal), lines starting
"> " keep their line breaks (verse, letters, epigraphs), "* * *" is a scene
break, _words_ are italic, and blank lines separate paragraphs.

--lang and --group make editions of one book: books sharing a group show as
one cover on the shelf, with a language switch in the reader.

--info adds a card without the text, for a book still under copyright: the
cover, --about (a few lines in the owner's voice) and --link. A private copy with
the same slug replaces the card for him.

--private puts the book on the private shelf instead: the data folder
($MANA_PRIVATE_BOOKS_DIR, else $MANA_DATA_ROOT/books, else dashboard/db/books), outside git, seen only by
the owner and never by the public site. For books they own but may not publish.

Writes dashboard/data/books/<slug>.epub and adds or replaces the book's entry
in dashboard/data/books/books.json (the shelf, in the order books were added).
Standard library only.
"""

from __future__ import annotations

import argparse
import os
import html
import json
import re
import shutil
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "dashboard" / "data" / "books"


def private_books():
    """The private shelf, as the cockpit finds it (dashboard/src/lib/paths.ts)."""
    if os.environ.get("MANA_PRIVATE_BOOKS_DIR"):
        return Path(os.environ["MANA_PRIVATE_BOOKS_DIR"])
    if os.environ.get("MANA_DATA_ROOT"):
        return Path(os.environ["MANA_DATA_ROOT"]) / "books"
    return ROOT / "dashboard" / "db" / "books"

PART_RE = re.compile(r"^PART ([A-Z]+)$")
CHAPTER_RE = re.compile(r"^Chapter (\d+)$")
INNER_CHAPTER_RE = re.compile(r"^Chapter ([IVXLC]+)$")
APPENDIX_RE = re.compile(r"^APPENDIX\.?$")
END_RE = re.compile(r"^THE END$")


def smarten(text: str) -> str:
    """Book typography: em dashes and curly quotes, without touching words."""
    text = text.replace("--", "\u2014")
    # Quotes open after start, space, dash or bracket, and only before a word:
    # "and——'" closes the speech. The rest close, and a closing single quote
    # shares its glyph with the apostrophe.
    text = re.sub(r'(^|[\s(\[\u2014])"(?=[\w\u2018])', "\\1\u201c", text)
    text = text.replace('"', "\u201d")
    text = re.sub(r"(^|[\s(\[\u2014\u201c])'(?=[\w\u201c])", "\\1\u2018", text)
    text = text.replace("'", "\u2019")
    return text


def esc(text: str) -> str:
    return html.escape(smarten(text), quote=False)


class Section:
    def __init__(self, title: str, part: str | None):
        self.title = title          # "Chapter 1", "Appendix"
        self.part = part            # "Part One" when the section opens a part
        self.subtitle: str | None = None  # the chapter's name, plain format only
        self.blocks: list[str] = []  # XHTML snippets
        self.words = 0


def title_case_number(word: str) -> str:
    return word.capitalize()


def parse_txt(raw: str) -> list[Section]:
    lines = raw.replace("\r\n", "\n").split("\n")
    # Body runs from the first PART/Chapter heading to the last THE END.
    start = next(i for i, l in enumerate(lines) if PART_RE.match(l.strip()) or CHAPTER_RE.match(l.strip()))
    end = max(i for i, l in enumerate(lines) if END_RE.match(l.strip()))
    body = lines[start:end + 1]

    # Group into blocks separated by blank lines.
    blocks: list[list[str]] = []
    cur: list[str] = []
    for line in body:
        if line.strip():
            cur.append(line.rstrip())
        elif cur:
            blocks.append(cur)
            cur = []
    if cur:
        blocks.append(cur)

    sections: list[Section] = []
    pending_part: str | None = None
    expect_appendix_title = False
    for block in blocks:
        first = block[0].strip()
        if len(block) == 1 and PART_RE.match(first):
            pending_part = "Part " + title_case_number(PART_RE.match(first).group(1))
            continue
        if len(block) == 1 and CHAPTER_RE.match(first):
            sections.append(Section(first, pending_part))
            pending_part = None
            continue
        if len(block) == 1 and APPENDIX_RE.match(first):
            sections.append(Section("Appendix", None))
            expect_appendix_title = True
            continue
        if not sections:
            continue
        sec = sections[-1]
        if expect_appendix_title:
            sec.title = f"Appendix: {first}"
            sec.blocks.append(f'<p class="subtitle">{esc(first)}</p>')
            expect_appendix_title = False
            continue
        if len(block) == 1 and END_RE.match(first):
            sec.blocks.append('<p class="the-end">The End</p>')
            continue
        if INNER_CHAPTER_RE.match(first):
            # A chapter of the book inside the book (Goldstein's): a subheading.
            sec.blocks.append(f'<h3 class="inner">{esc(first)}</h3>')
            if len(block) > 1:
                sec.blocks.append(f'<p class="subtitle">{esc(" ".join(l.strip() for l in block[1:]))}</p>')
            continue
        if all(l.startswith(" ") for l in block):
            # Indented lines keep their breaks: slogans, diary entries, titles.
            inner = "<br/>".join(esc(l.strip()) for l in block)
            sec.blocks.append(f'<p class="display">{inner}</p>')
            sec.words += sum(len(l.split()) for l in block)
            continue
        text = " ".join(l.strip() for l in block)
        sec.blocks.append(f"<p>{esc(text)}</p>")
        sec.words += len(text.split())
    return sections


def fmt(text: str) -> str:
    """Escaped text with _underscored_ words in italics."""
    return re.sub(r"_([^_]+)_", r"<i>\1</i>", esc(text))


def parse_plain(raw: str) -> list[Section]:
    """The plain chapter format (see the top of this file)."""
    sections: list[Section] = []
    blocks: list[list[str]] = []
    cur: list[str] = []
    for line in raw.replace("\r\n", "\n").split("\n"):
        if line.strip():
            cur.append(line.rstrip())
        elif cur:
            blocks.append(cur)
            cur = []
    if cur:
        blocks.append(cur)
    for block in blocks:
        first = block[0].strip()
        if first.startswith("# "):
            sec = Section(first[2:].strip(), None)
            sections.append(sec)
            rest = block[1:]
            if rest and rest[0].startswith("## "):
                sec.subtitle = rest[0][3:].strip()
                sec.blocks.append(f'<p class="subtitle">{esc(sec.subtitle)}</p>')
                rest = rest[1:]
            if rest:
                raise SystemExit(f"text right under the heading {first!r}: leave a blank line")
            continue
        if not sections:
            raise SystemExit(f"text before the first chapter heading: {first[:60]!r}")
        sec = sections[-1]
        if first.startswith("### ") and len(block) == 1:
            sec.blocks.append(f'<h3 class="inner">{fmt(first[4:].strip())}</h3>')
            continue
        if first == "* * *" and len(block) == 1:
            sec.blocks.append('<p class="break">*</p>')
            continue
        if all(l.startswith("> ") or l == ">" for l in block):
            inner = "<br/>".join(fmt(l[2:].strip()) for l in block)
            sec.blocks.append(f'<p class="display">{inner}</p>')
            sec.words += sum(len(l.split()) - 1 for l in block)
            continue
        text = " ".join(l.strip() for l in block)
        sec.blocks.append(f"<p>{fmt(text)}</p>")
        sec.words += len(text.split())
    return sections


CSS = """\
body { margin: 0; }
h1.part { font-size: 0.8em; letter-spacing: 0.2em; text-transform: uppercase; text-align: center; margin: 2em 0 0.5em; font-weight: normal; }
h2 { font-size: 1.4em; text-align: center; margin: 1em 0 2em; font-weight: normal; }
h3.inner { font-size: 1.1em; text-align: center; margin: 2em 0 0.25em; font-weight: normal; }
p { margin: 0; text-indent: 1.5em; }
h2 + p, h3 + p, p.subtitle + p, p.display + p { text-indent: 0; }
p.subtitle { text-align: center; font-style: italic; text-indent: 0; margin-bottom: 1.5em; }
p.display { text-indent: 0; margin: 1em 0 1em 1.5em; }
p.break { text-align: center; text-indent: 0; margin: 1em 0; }
p.break + p { text-indent: 0; }
p.the-end { text-align: center; text-indent: 0; margin-top: 3em; letter-spacing: 0.2em; text-transform: uppercase; font-size: 0.8em; }
"""


LANG = "en"


def xhtml(title: str, body: str) -> str:
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n'
        f'<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="{LANG}" xml:lang="{LANG}">\n'
        f'<head><meta charset="utf-8"/><title>{html.escape(title)}</title>'
        '<link rel="stylesheet" type="text/css" href="style.css"/></head>\n'
        f"<body>\n{body}\n</body>\n</html>\n"
    )


def build_epub(sections: list[Section], meta: dict, out: Path) -> None:
    files: list[tuple[str, str, str]] = []  # (id, href, title)
    for i, sec in enumerate(sections, 1):
        head = ""
        if sec.part:
            head += f'<h1 class="part">{html.escape(sec.part)}</h1>\n'
        heading = sec.title.split(": ")[0] if sec.title.startswith("Appendix") else sec.title
        head += f"<h2>{html.escape(heading)}</h2>\n"
        sec_id = f"s{i:03d}"
        label = f"{sec.title}: {sec.subtitle}" if sec.subtitle else sec.title
        files.append((sec_id, f"{sec_id}.xhtml", label))
        sec.xhtml = xhtml(sec.title, f'<section epub:type="chapter">\n{head}' + "\n".join(sec.blocks) + "\n</section>")  # type: ignore[attr-defined]

    # Nested table of contents: parts hold their chapters.
    nav_items: list[str] = []
    open_part = False
    for sec, (_, href, title) in zip(sections, files):
        if sec.part:
            if open_part:
                nav_items.append("</ol></li>")
            nav_items.append(f'<li><a href="{href}">{html.escape(sec.part)}</a><ol>')
            open_part = True
        elif open_part and not CHAPTER_RE.match(sec.title):
            nav_items.append("</ol></li>")
            open_part = False
        nav_items.append(f'<li><a href="{href}">{html.escape(title)}</a></li>')
    if open_part:
        nav_items.append("</ol></li>")
    nav = xhtml("Contents", (
        '<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>' + "".join(nav_items) + "</ol></nav>"
        f'<nav epub:type="landmarks" hidden=""><ol><li><a epub:type="bodymatter" href="{files[0][1]}">Start</a></li></ol></nav>'
    ))

    modified = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    manifest = "\n".join(f'<item id="{i}" href="{h}" media-type="application/xhtml+xml"/>' for i, h, _ in files)
    spine = "\n".join(f'<itemref idref="{i}"/>' for i, _, _ in files)
    opf = f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="{LANG}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">urn:mana-books:{meta['slug']}</dc:identifier>
<dc:title>{html.escape(meta['title'])}</dc:title>
<dc:creator>{html.escape(meta['author'])}</dc:creator>
<dc:language>{LANG}</dc:language>
<dc:source>{html.escape(meta['source_url'])}</dc:source>
<dc:rights>{html.escape(meta['rights'])}</dc:rights>
<meta property="dcterms:modified">{modified}</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="css" href="style.css" media-type="text/css"/>
{manifest}
</manifest>
<spine>
{spine}
</spine>
</package>
"""
    container = ('<?xml version="1.0" encoding="utf-8"?>\n'
                 '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
                 '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n')

    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w") as z:
        # The EPUB rule: mimetype first, stored, no extra fields.
        z.writestr(zipfile.ZipInfo("mimetype"), "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", container, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/content.opf", opf, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/nav.xhtml", nav, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/style.css", CSS, compress_type=zipfile.ZIP_DEFLATED)
        for sec, (_, href, _) in zip(sections, files):
            z.writestr(f"OEBPS/{href}", sec.xhtml, compress_type=zipfile.ZIP_DEFLATED)  # type: ignore[attr-defined]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--info", action="store_true", help="a card without the text: cover, --about and --link")
    src.add_argument("--txt", type=Path)
    src.add_argument("--plain", type=Path)
    src.add_argument("--epub", type=Path)
    ap.add_argument("--slug", required=True)
    ap.add_argument("--title", required=True)
    ap.add_argument("--author", required=True)
    ap.add_argument("--year", type=int, required=True)
    ap.add_argument("--source", required=True)
    ap.add_argument("--source-url", required=True)
    ap.add_argument("--rights", required=True)
    ap.add_argument("--lang", default="en", help="the text's language, e.g. de")
    ap.add_argument("--group", help="slug shared by the editions of one book, e.g. the-trial")
    ap.add_argument("--private", action="store_true", help="the private shelf, outside git (see above)")
    ap.add_argument("--about", help="a few lines about the book, for a card without the text")
    ap.add_argument("--link", help="where to read more or buy it, for a card without the text")
    ap.add_argument("--cover", required=True, help="background,ink colours for the typeset cover, e.g. '#8e2b22,#f4efe6'")
    args = ap.parse_args()

    global LANG
    for value in (args.slug, args.group or "x"):
        if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", value):
            raise SystemExit("slug and group: lowercase words joined by hyphens")
    if not re.fullmatch(r"[a-z]{2}", args.lang):
        raise SystemExit("lang: a two-letter code like en or de")
    LANG = args.lang
    bg, ink = (c.strip() for c in args.cover.split(","))
    data = private_books() if args.private else DATA
    out = data / f"{args.slug}.epub"
    meta = {"slug": args.slug, "title": args.title, "author": args.author, "source_url": args.source_url, "rights": args.rights}

    if args.info and not (args.about and args.link):
        raise SystemExit("--info needs --about and --link")
    words = 0
    chapters = 0
    if args.txt or args.plain:
        parse = parse_txt if args.txt else parse_plain
        sections = parse((args.txt or args.plain).read_text(encoding="utf-8", errors="strict"))
        if not sections:
            raise SystemExit("no chapters found")
        build_epub(sections, meta, out)
        words = sum(s.words for s in sections)
        chapters = len(sections)
    elif args.epub:
        shutil.copyfile(args.epub, out)

    shelf_path = data / "books.json"
    shelf = json.loads(shelf_path.read_text()) if shelf_path.exists() else {"books": []}
    entry = {
        "slug": args.slug, "title": args.title, "author": args.author, "year": args.year,
        "file": f"{args.slug}.epub", "bytes": out.stat().st_size if not args.info else 0,
        "words": words or None, "chapters": chapters or None,
        "source": args.source, "sourceUrl": args.source_url, "rights": args.rights,
        "cover": {"bg": bg, "ink": ink},
        "lang": args.lang,
    }
    if args.group:
        entry["group"] = args.group
    if args.info:
        del entry["file"], entry["words"], entry["chapters"]
        entry["about"], entry["link"] = args.about, args.link
    shelf["books"] = [b for b in shelf["books"] if b["slug"] != args.slug] + [entry]
    shelf_path.write_text(json.dumps(shelf, indent=2, ensure_ascii=False) + "\n")
    if args.info:
        print(f"{shelf_path}: card for {args.title}")
        return
    print(f"{out}: {entry['bytes']:,} bytes, {chapters or '?'} sections, {words or '?'} words")


if __name__ == "__main__":
    main()

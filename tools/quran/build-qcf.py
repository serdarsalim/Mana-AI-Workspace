#!/usr/bin/env python3
"""Build the printed-mushaf script's data: the King Fahd Complex's per-page
QCF V1 fonts (Madani mushaf, 1405H print) and which glyphs sit on which of
each page's lines.

Writes dashboard/data/quran/qcf/:
  pNNN.woff2   the page's font, byte for byte as published (the licence
               forbids modifying it, so no subsetting)
  lines.json   {"version", "pages": [[line, ...] x 604]}; a line is
               ["s", surah] (the surah's title), ["b", surah] (its bismillah)
               or {"c": 0|1, "w": [[surah, ayah, "glyphs"], ...]}, the
               glyphs being the page font's code points in reading order,
               one word per glyph run, words split by a space, ayah-end
               medallions included; c=1 marks a short line that print
               centres instead of justifying.

Source: Quran Foundation's public API (each word's code_v1 and line_number)
and CDN (the fonts), read once. Run with a Python that has fontTools:
  python3 tools/quran/build-qcf.py [--fonts-only|--lines-only]
Why and licence: tools/quran/README.md, "Data sources".
"""
import concurrent.futures as cf
import hashlib
import json
import pathlib
import sys
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "dashboard" / "data" / "quran" / "qcf"
FONT_URL = "https://static.qurancdn.com/fonts/quran/hafs/v1/woff2/p{}.woff2"
PAGE_URL = ("https://api.quran.com/api/v4/verses/by_page/{}?words=true"
            "&word_fields=code_v1,line_number&per_page=60")
UA = {"User-Agent": "quran-reader-build/1.0"}


def get(url: str) -> bytes:
    for attempt in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
                return r.read()
        except Exception:
            if attempt == 4:
                raise
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(url)


def font(page: int) -> None:
    dest = OUT / f"p{page:03d}.woff2"
    if not dest.exists():
        dest.write_bytes(get(FONT_URL.format(page)))


def page_lines(page: int) -> list:
    from fontTools.ttLib import TTFont
    data = json.loads(get(PAGE_URL.format(page)))
    verses = data["verses"]
    lines: dict[int, list] = {}
    for v in verses:
        s, a = (int(x) for x in v["verse_key"].split(":"))
        for w in v["words"]:
            if w["page_number"] != page:
                raise SystemExit(f"page {page}: word of {v['verse_key']} on page {w['page_number']}")
            row = lines.setdefault(w["line_number"], [])
            if row and row[-1][0] == s and row[-1][1] == a:
                row[-1][2] += " " + w["code_v1"]
            else:
                row.append([s, a, w["code_v1"]])
    count = 8 if page <= 2 else 15
    # A surah whose ayah 1 starts on this page has its bismillah (but for
    # Al-Fatiha, where it is ayah 1, and At-Tawba) and its title on the empty
    # lines just above; when the page has room only for the bismillah, the
    # title closes the page before.
    out: list = [None] * count
    for n, row in lines.items():
        out[n - 1] = row
    for v in verses:
        s, a = (int(x) for x in v["verse_key"].split(":"))
        if a != 1:
            continue
        first = v["words"][0]["line_number"]
        heads = [["s", s]] if s in (1, 9) else [["s", s], ["b", s]]
        for i, head in enumerate(reversed(heads)):
            slot = first - 2 - i
            if slot < 0 and head[0] == "s" and len(heads) == 2:
                break
            if slot < 0 or out[slot] is not None:
                raise SystemExit(f"page {page}: no room for {head} above line {first}")
            out[slot] = head
    # A page can end with the next surah's title and bismillah (its ayah 1 on
    # the following page).
    empty = [i for i, x in enumerate(out) if x is None]
    if empty:
        nxt = verses[-1]["verse_key"].split(":")[0]
        s = int(nxt) + 1
        heads = [["s", s]] if s == 9 or len(empty) == 1 else [["s", s], ["b", s]]
        if empty != list(range(count - len(heads), count)):
            raise SystemExit(f"page {page}: unexplained empty lines {empty}")
        for i, head in zip(empty, heads):
            out[i] = head
    # Centre the short lines, as print does: measured with the page's font.
    f = TTFont(OUT / f"p{page:03d}.woff2")
    cmap, hmtx = f.getBestCmap(), f["hmtx"]
    widths = {}
    for i, row in enumerate(out):
        if isinstance(row, list) and row and isinstance(row[0], list):
            widths[i] = sum(hmtx[cmap[ord(ch)]][0] for seg in row for ch in seg[2] if ch != " ")
    full = sorted(widths.values())[len(widths) // 2] if widths else 1
    result = []
    for i, row in enumerate(out):
        if i in widths:
            result.append({"c": 1 if page <= 2 or widths[i] < full * 0.85 else 0, "w": row})
        else:
            result.append(row)
    return result


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    pages = range(1, 605)
    if "--lines-only" not in sys.argv:
        with cf.ThreadPoolExecutor(6) as ex:
            list(ex.map(font, pages))
        print("fonts:", sum((OUT / f"p{p:03d}.woff2").stat().st_size for p in pages) // 1024, "KB")
    if "--fonts-only" in sys.argv:
        return
    with cf.ThreadPoolExecutor(4) as ex:
        all_pages = list(ex.map(page_lines, pages))
    body = json.dumps(all_pages, ensure_ascii=False, separators=(",", ":"))
    version = hashlib.sha256(body.encode()).hexdigest()[:12]
    (OUT / "lines.json").write_text(f'{{"version":"{version}","pages":{body}}}\n')
    print("lines.json:", len(body) // 1024, "KB, version", version)


if __name__ == "__main__":
    main()

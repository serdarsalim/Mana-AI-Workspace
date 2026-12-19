#!/usr/bin/env python3
"""Builds dashboard/data/quran/tajweed.json, the reader's tajweed colouring.

Source: quran-tajweed by Collin Fair (github.com/cpfair/quran-tajweed), CC BY 4.0.
Its annotations index the Tanzil Uthmani text cpfair downloaded around
6 April 2017 (Tanzil 1.0.2, no pause marks), not the Tanzil 1.1 text Mana
serves. So each ayah of the old text is diffed against ours, letter by letter,
and an annotation is kept only when every character it covers is unchanged
and still contiguous in ours; the rest are dropped.

Download the two sources into a new empty folder and pass their paths:
  https://raw.githubusercontent.com/cpfair/quran-tajweed/master/output/tajweed.hafs.uthmani-pause-sajdah.json
  https://github.com/cpfair/quran-tajweed/files/7281388/quran-uthmani.txt

  python3 -I tools/quran/build-tajweed.py <tajweed.json> <quran-uthmani-2017.txt>

It reads Mana's text from dashboard/data/quran/quran-uthmani.txt, writes
dashboard/data/quran/tajweed.json and prints what it kept and dropped. The
offsets it writes are UTF-16 code units into each ayah's `ar` string as
/api/quran/surah/:n returns it (the text is all in the BMP, so a codepoint is
one code unit; the script checks). Uses the standard library only.
"""
import difflib
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TEXT = ROOT / "dashboard" / "data" / "quran" / "quran-uthmani.txt"
OUT = ROOT / "dashboard" / "data" / "quran" / "tajweed.json"

# The order is the reader's rule index; it matches QURAN_TAJWEED_RULES in
# dashboard/src/types.ts. Names are cpfair's.
RULES = [
    "ghunnah",
    "idghaam_ghunnah", "idghaam_no_ghunnah", "idghaam_mutajanisayn", "idghaam_mutaqaribayn", "idghaam_shafawi",
    "ikhfa", "ikhfa_shafawi",
    "iqlab",
    "madd_2", "madd_246", "madd_muttasil", "madd_munfasil", "madd_6",
    "qalqalah",
    "hamzat_wasl",
    "lam_shamsiyyah",
    "silent",
]

NOTICE = (
    "Tajweed annotations: quran-tajweed by Collin Fair, https://github.com/cpfair/quran-tajweed, "
    "licensed under Creative Commons Attribution 4.0 International, https://creativecommons.org/licenses/by/4.0/. "
    "Changed by Mana: the offsets were re-aligned from Tanzil Uthmani 1.0.2 (2017) to Tanzil Uthmani 1.1 with pause marks, "
    "and annotations on letters that differ between the two texts were dropped. Provided as is, without warranty."
)

AYAH_LINE = re.compile(r"^(\d{1,3})\|(\d{1,3})\|(.+)$")


def read_text(path: Path) -> tuple[dict[tuple[int, int], str], str, str]:
    """Same parsing as parseTanzilText in dashboard/src/lib/quran.ts."""
    raw = path.read_bytes()
    ayahs: dict[tuple[int, int], str] = {}
    notice: list[str] = []
    for line in re.split(r"\r?\n", raw.decode("utf-8")):
        m = AYAH_LINE.match(line)
        if m:
            text = m[3]
            if text != text.strip():
                sys.exit(f"{path}: ayah {m[1]}:{m[2]} has whitespace at its ends; the TS parser trims, so offsets would differ")
            ayahs[(int(m[1]), int(m[2]))] = text
        elif line.startswith("#"):
            notice.append(line)
    if len(ayahs) != 6236:
        sys.exit(f"{path}: {len(ayahs)} ayahs, expected 6236")
    return ayahs, "\n".join(notice).strip(), hashlib.sha256(raw).hexdigest()


def char_map(old: str, new: str) -> list[int | None]:
    """For each character of old, its index in new when it survives unchanged."""
    mapping: list[int | None] = [None] * len(old)
    matcher = difflib.SequenceMatcher(None, old, new, autojunk=False)
    for tag, i1, i2, j1, _ in matcher.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                mapping[i1 + k] = j1 + k
    return mapping


def describe(chars: str) -> str:
    return " ".join(f"U+{ord(c):04X}" for c in chars) or "nothing"


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    source_json, source_text = Path(sys.argv[1]), Path(sys.argv[2])
    old, _, old_sha = read_text(source_text)
    new, tanzil_notice, new_sha = read_text(TEXT)
    if new.keys() != old.keys():
        sys.exit("the two texts number their ayahs differently")
    if any(ord(c) > 0xFFFF for text in new.values() for c in text):
        sys.exit("Mana's text has characters outside the BMP: codepoint offsets would not be UTF-16 offsets")
    raw_json = source_json.read_bytes()
    entries = json.loads(raw_json)
    if len(entries) != 6236:
        sys.exit(f"{source_json}: {len(entries)} ayahs, expected 6236")

    rule_index = {rule: i for i, rule in enumerate(RULES)}
    surahs: list[list[list[int]]] = [[] for _ in range(114)]
    kept = dropped = 0
    kept_by_rule: Counter[str] = Counter()
    dropped_by_rule: Counter[str] = Counter()
    drop_reasons: Counter[str] = Counter()
    changes: Counter[tuple[str, str, str]] = Counter()
    drop_examples: list[str] = []
    identical = 0
    for entry in entries:
        key = (entry["surah"], entry["ayah"])
        before, after = old[key], new[key]
        if before == after:
            identical += 1
            mapping: list[int | None] = list(range(len(before)))
        else:
            mapping = char_map(before, after)
            matcher = difflib.SequenceMatcher(None, before, after, autojunk=False)
            for tag, i1, i2, j1, j2 in matcher.get_opcodes():
                if tag != "equal":
                    changes[(tag, describe(before[i1:i2]), describe(after[j1:j2]))] += 1
        for note in entry["annotations"]:
            rule, start, end = note["rule"], note["start"], note["end"]
            if rule not in rule_index:
                sys.exit(f"{key}: unknown rule {rule}")
            if not 0 <= start < end <= len(before):
                sys.exit(f"{key}: annotation {start}-{end} is outside the ayah ({len(before)} characters)")
            targets = mapping[start:end]
            clean = all(t is not None for t in targets) and all(b == a + 1 for a, b in zip(targets, targets[1:]))
            if clean:
                first = targets[0]
                assert first is not None and after[first:first + end - start] == before[start:end]
                surahs[key[0] - 1].append([key[1], first, first + end - start, rule_index[rule]])
                kept += 1
                kept_by_rule[rule] += 1
            else:
                dropped += 1
                dropped_by_rule[rule] += 1
                drop_reasons["split by an inserted mark" if all(t is not None for t in targets) else "letters changed"] += 1
                if len(drop_examples) < 8:
                    hits = [t for t in targets if t is not None]
                    ours = after[hits[0]:hits[-1] + 1] if hits else ""
                    drop_examples.append(f"{key[0]}:{key[1]} {rule} {start}-{end}: {describe(before[start:end])} -> {describe(ours)}")
    for spans in surahs:
        spans.sort()

    # One line per surah keeps the file diffable.
    head = {
        "notice": NOTICE,
        "tanzil": tanzil_notice,
        "source": {
            "annotations": "https://github.com/cpfair/quran-tajweed output/tajweed.hafs.uthmani-pause-sajdah.json",
            "annotations_sha256": hashlib.sha256(raw_json).hexdigest(),
            "indexed_text_sha256": old_sha,
            "text_sha256": new_sha,
        },
        "rules": RULES,
    }
    body = json.dumps(head, ensure_ascii=False, separators=(",", ":"))[:-1]
    lines = [json.dumps(spans, separators=(",", ":")) for spans in surahs]
    OUT.write_text(body + ',"surahs":[\n' + ",\n".join(lines) + "\n]}\n", encoding="utf-8")

    print(f"wrote {OUT} ({OUT.stat().st_size:,} bytes)")
    print(f"ayahs identical: {identical}, aligned with differences: {6236 - identical}")
    print(f"annotations kept: {kept}, dropped: {dropped} ({dropped / (kept + dropped):.2%})")
    print("dropped by rule:", dict(dropped_by_rule.most_common()))
    print("dropped because:", dict(drop_reasons.most_common()))
    print("differences (old -> ours), most common:")
    for (tag, a, b), n in changes.most_common(12):
        print(f"  {n:5} {tag}: {a} -> {b}")
    print("dropped examples:")
    for line in drop_examples:
        print("  " + line)


if __name__ == "__main__":
    main()

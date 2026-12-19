#!/usr/bin/env python3
"""Cuts one long recitation into one mp3 per ayah for Mana's Quran reader.

    python3 tools/quran/cut-recording.py <audio> <timings.json> <reciter-id> "<Reciter name>"

timings.json: {"surah": 26, "source": "...", "ayahs": [{"ayah": 10, "start": 12.3, "end": 30.1}, ...]}
Each recording gets its own folder, dashboard/data/quran/recordings/<reciter-id>-<sss>-<first ayah>/,
so two recordings of one surah never overwrite each other. It holds one
<sss><aaa>.mp3 per ayah, the timings, and manifest.json (reciter name, surah,
first and last ayah, source), which the server reads to list the recording
with his notes. Clips of ayahs recited in one breath touch, so the reader's
gapless player plays them back as one.
"""
import json, subprocess, sys
from pathlib import Path

audio, timings_path, reciter, name = sys.argv[1], Path(sys.argv[2]), sys.argv[3], sys.argv[4]
timings = json.loads(timings_path.read_text())
surah = int(timings["surah"])
ayahs = sorted(int(t["ayah"]) for t in timings["ayahs"])
# The reader plays a recording from its first ayah to its last, so it must be one unbroken stretch.
if ayahs != list(range(ayahs[0], ayahs[-1] + 1)):
    sys.exit(f"ayahs {ayahs[0]} to {ayahs[-1]} have gaps; a recording must cover every ayah in its range")
out = Path(__file__).resolve().parents[2] / "dashboard" / "data" / "quran" / "recordings" / f"{reciter}-{surah:03d}-{ayahs[0]:03d}"
out.mkdir(parents=True, exist_ok=True)

for t in timings["ayahs"]:
    dest = out / f"{surah:03d}{int(t['ayah']):03d}.mp3"
    # Mono 96 kbps: about 12 KB a second, so a verse loads in about a second
    # from Malaysia while the one before it plays.
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", audio,
                    "-ss", f"{t['start']:.3f}", "-to", f"{t['end']:.3f}",
                    "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "96k", str(dest)], check=True)

manifest = {"reciter": name, "surah": surah, "from": ayahs[0], "to": ayahs[-1], "source": timings.get("source", "")}
(out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n")
(out / "timings.json").write_text(json.dumps(timings, ensure_ascii=False, indent=1) + "\n")
print(f"{len(ayahs)} ayahs of surah {surah} -> {out}")

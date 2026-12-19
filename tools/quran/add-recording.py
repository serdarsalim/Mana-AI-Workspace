#!/usr/bin/env python3
"""Adds a recitation from YouTube to the Quran reader as one mp3 per ayah.

    tools/quran/add-recording.sh <youtube-url> <surah> <reciter-id> "<Reciter name>"

UNFINISHED: transcripts vary between runs, so check its timings (tools/quran/adding-recordings.md).

Steps (tools/quran/adding-recordings.md explains each):
 1. Download the audio (yt-dlp; keep it current with `brew upgrade yt-dlp`, YouTube blocks old ones).
 2. Transcribe it with Whisper large-v3-turbo on the Mac's GPU (mlx-whisper). Never the CPU
    `whisper` command: on a 16-minute recording it ran 7 hours without finishing.
 3. Label each transcribed phrase with the ayah it recites; an ayah starts the first time he
    reaches it. Phrases from an earlier ayah after that are repeats and stay in its clip.
 4. Ayahs the first pass caught late or missed: transcribe that gap again with the ayah text
    as Whisper's hint and find its first words.
 5. Cut points: an edit cut in the video (pure digital silence) just before a start wins; else
    the end of a real pause (0.4 s or more) up to 6 s back; else the quietest spot close by,
    which is where he joins two ayahs in one breath. A clip ends where the next begins, or
    about a second after its last word when a long pause or applause follows; nothing is
    trimmed if the trimmed part still holds words of the ayah.
 6. Check: every clip is transcribed again on its own and its first and last words compared
    with the ayah. Flagged clips are listed for a closer look (Whisper often mishears a
    mujawwad recitation and makes up words over applause, so a flag is not always wrong).
 7. Cut the files with cut-recording.py (unless --dry-run).

Work files go to a temp folder printed at the start; timings land beside the mp3s.
"""
import argparse, json, re, subprocess, sys, tempfile, unicodedata, wave
from difflib import SequenceMatcher
from pathlib import Path
import numpy as np
import mlx_whisper

MODEL = "mlx-community/whisper-large-v3-turbo"
ROOT = Path(__file__).resolve().parents[2]
QURAN = ROOT / "dashboard" / "data" / "quran" / "quran-uthmani.txt"
JUNK_TEXT = "اشتركوا في القناة ترجمة نانسي قنقر شكرا"  # Whisper's stock lines over silence or applause
OPENING_TEXT = "أعوذ بالله من الشيطان الرجيم بسم الله الرحمن الرحيم"


def norm(w: str) -> str:
    w = unicodedata.normalize("NFKD", w)
    w = "".join(c for c in w if not unicodedata.combining(c))
    w = re.sub("[ـۡ-ٰۭۖ-ۜ۞۟۠]", "", w)
    w = re.sub("[أإآٱ]", "ا", w).replace("ى", "ي").replace("ة", "ه").replace("ؤ", "و").replace("ئ", "ي").replace("ء", "")
    return re.sub("[^ء-ي]", "", w)


JUNK = {norm(x) for x in JUNK_TEXT.split()}
OPENING = {norm(x) for x in OPENING_TEXT.split()}
sim = lambda a, b: SequenceMatcher(None, a, b).ratio()


def quran(surah: int) -> tuple[dict[int, str], dict[int, list[str]]]:
    raw = {}
    for line in QURAN.read_text(encoding="utf8").splitlines():
        m = re.match(r"^(\d+)\|(\d+)\|(.+)$", line.strip())
        if m and int(m[1]) == surah: raw[int(m[2])] = m[3]
    words = {a: [norm(w) for w in t.split() if norm(w)] for a, t in raw.items()}
    # Tanzil writes the basmala into ayah 1; for matching, the opening basmala is not ayah 1's text.
    # (When a recording starts at ayah 1, its clip still starts at the basmala, as players do.)
    if surah not in (1, 9) and words[1][:4] == [norm(w) for w in "بسم الله الرحمن الرحيم".split()]: words[1] = words[1][4:]
    return raw, words


def transcribe(pcm, lo, hi, prompt=None):
    r = mlx_whisper.transcribe(pcm[int(lo * 16000):int(hi * 16000)], path_or_hf_repo=MODEL, language="ar",
                               word_timestamps=True, condition_on_previous_text=False, initial_prompt=prompt)
    return [(norm(w["word"]), lo + w["start"], lo + w["end"]) for s in r["segments"] for w in s["words"] if norm(w["word"])], r


def match(words, ref):
    """Share of the phrase's words found in order in the ayah (fuzzy, from anywhere), and where it starts."""
    best = (0.0, None)
    for start in range(len(ref)):
        j, hit, first = start, 0, None
        for w in words:
            for k in range(j, min(len(ref), j + 3)):
                if sim(w, ref[k]) >= 0.6:
                    hit += 1; j = k + 1; first = k if first is None else first; break
        if hit / max(1, len(words)) > best[0]: best = (hit / max(1, len(words)), first)
    return best


def first_starts(segments, text, log):
    current, starts, late, last_end = None, {}, set(), {}
    for seg in segments:
        ws = [(norm(w["word"]), w["start"], w["end"]) for w in seg.get("words", []) if norm(w["word"])]
        if not ws or sum(w in JUNK for w, *_ in ws) >= len(ws) / 2 or sum(w in OPENING for w, *_ in ws) >= len(ws) * 0.6: continue
        words = [w for w, *_ in ws]
        scored = sorted(((match(words, text[a]), a) for a in text), key=lambda x: (-x[0][0], abs(x[1] - (current or x[1]))))
        (score, pos), a = scored[0]
        if current is not None and not (current - 3 <= a <= current + 2) and (score < 0.7 or len(words) < 4):
            near = [x for x in scored if current - 3 <= x[1] <= current + 2]
            (score, pos), a = near[0] if near else scored[0]
        if current is None and (score < 0.6 or len(words) < 3): continue
        if score < 0.5 or (len(words) < 2 and score < 1): continue
        if current is not None and a == current and a + 1 in text:  # runs from one ayah into the next
            for i in range(1, len(words)):
                s2, p2 = match(words[i:], text[a + 1])
                if s2 >= 0.6 and p2 == 0 and len(words) - i >= 2:
                    a, ws, pos = a + 1, ws[i:], 0; break
        if current is None or a > current:
            if score < 0.6: continue
            starts[a] = ws[0][1]; current = a
            if pos not in (0, None): late.add(a)
            log(f"  {a}: begins {ws[0][1]:.1f}s{' (opening words missed)' if a in late else ''}")
        if a == current: last_end[a] = ws[-1][2]
    return starts, late, last_end


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("url"); ap.add_argument("surah", type=int); ap.add_argument("reciter"); ap.add_argument("name", help="the reciter as he reads it, e.g. \"Abdul Basit Abdul Samad\"")
    ap.add_argument("--dry-run", action="store_true", help="find and check the cuts, write no files")
    args = ap.parse_args()
    work = Path(tempfile.mkdtemp(prefix="mana-recitation-"))
    log = lambda m: print(m, flush=True)
    log(f"work folder: {work}")
    raw, text = quran(args.surah)

    subprocess.run(["yt-dlp", "--no-update", "-q", "-f", "ba", "-x", "--audio-format", "mp3", "-o", str(work / "audio.%(ext)s"), args.url], check=True)
    audio = work / "audio.mp3"
    title = subprocess.run(["yt-dlp", "--no-update", "--print", "%(title)s", args.url], capture_output=True, text=True).stdout.strip()
    pcm = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-i", str(audio), "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True).stdout, dtype=np.float32)
    db = 10 * np.log10((pcm[:len(pcm) // 320 * 320].reshape(-1, 320) ** 2).mean(1) * 1e9 + 1)  # 20 ms frames
    db = np.convolve(db, np.ones(5) / 5, mode="same")

    log("transcribing on the GPU…")
    _, full = transcribe(pcm, 0, len(pcm) / 16000)
    starts, late, last_end = first_starts(full["segments"], text, log)
    if not starts: sys.exit("No ayah of this surah was recognised. Is it the right surah?")

    lo_a, hi_a = min(starts), max(starts)
    for a in sorted(late | {a for a in range(lo_a, hi_a + 1) if a not in starts}):
        prev = max((p for p in starts if p < a), default=None)
        lo = last_end.get(prev, starts.get(prev, 0) + 1) - 8 if prev else 0
        nxt = min((p for p in starts if p > a), default=None)
        hi = starts[a] + 2 if a in starts else (starts[nxt] if nxt else lo + 120)
        words, _ = transcribe(pcm, max(0, lo), hi, raw.get(a - 1, "") + " " + raw[a])
        head = text[a][:3]
        for i in range(len(words)):
            if sum(sim(words[i + k][0], head[k]) >= 0.6 for k in range(min(len(head), len(words) - i))) >= min(2, len(head)):
                if words[i][1] > (last_end.get(prev, 0) - 0.5 if prev else -1):
                    starts[a] = words[i][1]; log(f"  {a}: found at {words[i][1]:.1f}s on a second listen"); break
        else:
            if a not in starts: log(f"  {a}: NOT FOUND, left out")

    words = [(b, e) for s in full["segments"] for w in s["words"] for (b, e) in [(w["start"], w["end"])] if norm(w["word"]) and norm(w["word"]) not in JUNK]
    keys = sorted(starts); cut = {}
    for k in keys:
        s = starts[k]
        i, j = int((s - 8) * 50), int((s + 0.3) * 50)
        dead = [t for t in range(j - i) if db[i + t] < 10]
        if dead: cut[k] = round((i + dead[-1] + 1) / 50 - 0.05, 2); continue
        before = [e for (b, e) in words if e <= s - 0.5]
        lo = max(s - 6, (max(before) + 0.3) if before else 0)
        i = int(lo * 50); seg = db[i:j]; level = np.median(seg); low = seg < level - 15; runs = []; t = 0
        while t < len(low):
            if low[t]:
                u = t
                while u < len(low) and low[u]: u += 1
                if u - t >= 20: runs.append(u)
                t = u
            else: t += 1
        if runs: cut[k] = round((i + runs[-1]) / 50 - 0.05, 2); continue
        i = int((s - 1.2) * 50); seg = db[i:j]; floor = seg.min()
        cut[k] = round((i + [t for t in range(len(seg)) if seg[t] <= floor + 6][-1]) / 50 - 0.1, 2)
    if 1 in cut and args.surah not in (1, 9):  # ayah 1 keeps its basmala, as players do
        for b, e in words:
            if e <= cut[1] and cut[1] - b < 15: cut[1] = min(cut[1], round(b - 0.3, 2)); break

    clips = []
    for n, k in enumerate(keys):
        nxt = cut[keys[n + 1]] if n + 1 < len(keys) else None
        spoken = [e for (b, e) in words if cut[k] <= b < (nxt or 1e9)]
        end_speech = max(spoken) if spoken else cut[k] + 5
        end = nxt if nxt is not None and nxt - end_speech <= 3 else round(end_speech + 1.2, 2)
        if end != nxt and nxt is not None:
            heard, _ = transcribe(pcm, end - 0.5, nxt, raw[k])
            hits = [e for (w, b, e) in heard if max(sim(w, x) for x in text[k]) >= 0.75]
            if len(hits) >= 2: end = min(nxt, round(max(hits) + 1.2, 2))
        clips.append({"ayah": k, "start": cut[k], "end": end})

    log("checking every clip…")
    flagged = []
    for c in clips:
        heard = [w for (w, *_ ) in transcribe(pcm, c["start"], c["end"])[0] if w not in JUNK]
        ref = text[c["ayah"]]
        head = max((sim(ref[0], h) for h in heard[:2]), default=0)
        tail_heard = [w for (w, *_ ) in transcribe(pcm, max(c["start"], c["end"] - 20), c["end"])[0] if w not in JUNK]
        tail = max((sim(ref[-1], h) for h in tail_heard[-2:]), default=0)
        if head < 0.6 or tail < 0.6:
            flagged.append(c["ayah"]); log(f"  {c['ayah']}: check by ear (start {c['start']:.1f}s, end {c['end']:.1f}s): {' '.join(heard[:4])} … {' '.join(tail_heard[-3:])}")
    log(f"{len(clips)} ayahs ({keys[0]} to {keys[-1]}), {len(flagged)} to check by ear")

    timings = work / f"timings-{args.surah:03d}.json"
    timings.write_text(json.dumps({"surah": args.surah, "source": f"{args.url} ({title})", "ayahs": clips}, ensure_ascii=False, indent=1))
    if not args.dry_run:
        subprocess.run([sys.executable, str(Path(__file__).with_name("cut-recording.py")), str(audio), str(timings), args.reciter, args.name], check=True)


if __name__ == "__main__":
    main()

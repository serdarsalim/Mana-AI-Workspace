# Adding a favourite recording to the Quran reader

How to turn a long recitation (a YouTube video, a file) into one of the owner's
favourite recordings: one mp3 per ayah, listed in the reader's notes list
with a play button. Written for any agent (Claude Code, Codex, other).
Why the design is like this: docs/decisions/0016-quran-favourite-recordings-in-notes.md.

## What you end up with

`dashboard/data/quran/recordings/<reciter-id>-<sss>-<first ayah>/`, e.g.
`abdulbasit-011-025/`:
- `011025.mp3` ... `011047.mp3`: one file per ayah, mono 96 kbps (about 12 KB a
  second, so the next ayah loads from Malaysia while one plays). Ayah 1's file
  starts with the basmala, as in modern players.
- `manifest.json`: `{ reciter: "Abdul Basit Abdul Samad", surah, from, to, source }`.
  The server lists every folder with a manifest; nothing else to register.
- `timings.json`: the start and end second of every ayah in the source, so it
  can be recut without redoing the work.

A recording must cover every ayah from `from` to `to`, with no gaps. The files
are in git. Keep the source URL in `source`: these are other people's uploads,
for private Mana only, never the public demo.

## The pipeline

Work on the Mac (Apple silicon), never on the Pro or over /Volumes/server.
Needs ffmpeg and yt-dlp (brew). Keep yt-dlp current (`brew upgrade yt-dlp`):
YouTube answers old versions with 403.

1. **Download the audio** with yt-dlp. For a video with ayah text on screen,
   download the video too (step 5).
2. **Transcribe** with Whisper large-v3-turbo on the GPU (`mlx-whisper`), word
   timestamps on. About a minute for 30 minutes of audio. Never the CPU
   `whisper` command: on a 16-minute recording it ran 7 hours and never
   finished.
3. **Find where each ayah first starts.** Match transcribed phrases to the
   Tanzil text (`dashboard/data/quran/quran-uthmani.txt`) after normalising
   Arabic: strip diacritics, one form of alef, ya, ta marbuta and hamza. Rules
   that made it work:
   - Tanzil puts the basmala inside ayah 1. Strip it from ayah 1 for matching,
     and skip the opening (ta'awwudh, basmala) or every phrase locks onto 1:1.
   - An ayah starts the *first* time he reaches it. In a live mujawwad recital
     he repeats phrases; a later phrase of an earlier ayah is a repeat and stays
     in that ayah's clip.
   - Need a match score of 0.6 or more to lock onto the first ayah or to start
     a new one; search the whole surah for candidates, so one bad phrase can't
     drag the rest along.
4. **Fill gaps.** An ayah the first pass missed or caught late: transcribe just
   that stretch again with the ayah's text as Whisper's `initial_prompt`, and
   find its first words.
5. **Video with the ayah text on screen: use it as anchors.**
   `python3 tools/quran/video-text-cues.py <video> <x,y,w,h>` lists when each
   new text screen appears (crop to the Arabic text band; find it on a still
   frame). The editor puts the text up 0.3 to 1 s *after* he starts the ayah,
   so a cue is never a cut: cutting there loses the first syllable. Use cues to
   (a) place ayahs he joins in one breath, where there is no pause to find,
   and (b) check every start: a start more than about a second from its cue
   is wrong. Note how many ayahs each screen shows first; some videos put two
   short ayahs on one screen.
6. **Pick the cut points**, in this order:
   - an edit cut in the video (digital silence, level under 10 dB) within 8 s
     before the start wins;
   - else the end of a real pause (0.4 s or longer, 15 dB under the median)
     up to 6 s back, never earlier than the previous ayah's last words;
   - else the quietest moment near the start (ayahs joined in one breath).
   A clip ends where the next begins, so joined ayahs play back seamlessly.
   After the last ayah of a run, or before long applause, end about a second
   after his last word, but only trim if a prompted transcription of the
   trimmed part has fewer than 2 of the ayah's words (11:33 lost its ending
   to an over-eager trim before this check).
7. **Verify every clip.** Transcribe each clip on its own and compare its
   first and last words with the ayah. Ignore Whisper's stock inventions over
   silence and applause: "اشتركوا في القناة", "ترجمة نانسي قنقر", "شكرا". A flag
   is not always wrong (Whisper mishears mujawwad), so listen to the flagged
   ones. Then listen to a few joins by ear.
8. **Cut the files**:
   `python3 tools/quran/cut-recording.py <audio> <timings.json> <reciter-id> "<Reciter name>"`.
   Restart the dev server to see it (the server reads recordings once), check
   it in the notes list in dev, commit, and ship only on the owner's OK.

## The one-step command (unfinished)

`tools/quran/add-recording.sh <youtube-url> <surah> <reciter-id> "<Reciter name>" [--dry-run]`
runs steps 1 to 4 and 6 to 8 (not the video cues yet). Its Python lives in
`~/.cache/mana-recitation`. **Not reliable yet:** Whisper transcribes a
mujawwad recital differently on each run, so a dry run on Hud lost 33 and 37
and misplaced 36, 42 and 45. Hud and Shu'ara were made step by step and
checked by hand. Until it's fixed, run it with `--dry-run`, compare its
timings with the video cues, and fix starts by hand before cutting. Planned:
Tarteel's Quran-trained Whisper (`tarteel-ai/whisper-base-ar-quran`) for
steadier transcripts; its timestamps need the generation config of
`openai/whisper-base`.

## Done so far

| Recording | Source | How it was checked |
|---|---|---|
| Abdul Basit, Ash-Shu'ara 26:10–68 | YouTube wpdP0eWoZxg | every clip re-transcribed; starts within about 1 s of the video's text cues |
| Abdul Basit, Hud 11:25–47 | YouTube Lt_KqNVp8IQ | every start and ending checked by hand |

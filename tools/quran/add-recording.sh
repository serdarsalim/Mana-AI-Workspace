#!/bin/zsh
# Adds a YouTube recitation to the Quran reader: tools/quran/add-recording.sh <url> <surah> <reciter-id> "<Reciter name>" [--dry-run]
# Needs Apple silicon, ffmpeg and yt-dlp (brew). Its Python (mlx-whisper on the GPU) lives in
# ~/.cache/mana-recitation, made on first run; the Whisper model (1.6 GB) downloads once.
set -euo pipefail
venv=~/.cache/mana-recitation
if [[ ! -x $venv/bin/python ]]; then
  python3 -m venv $venv && $venv/bin/pip -q install mlx-whisper numpy
fi
exec $venv/bin/python -I "${0:A:h}/add-recording.py" "$@"

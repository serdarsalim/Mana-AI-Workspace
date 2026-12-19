#!/bin/bash
# Installs what the WhatsApp watcher transcribes voice notes with (README, "Voice notes"): whisper-cli
# (Homebrew's whisper-cpp) and the multilingual model ggml-large-v3-turbo-q5_0.bin in the repo's
# tools/whisper/models (gitignored). Run it on the machine the watcher runs on. It's safe to run again:
# what's there is left alone. The watcher checks on every read, so it needs no restart afterwards.
#
#   tools/whatsapp/install-whisper.sh              install what's missing, then print the paths
#   tools/whatsapp/install-whisper.sh --check      change nothing; exit 1 when something is missing
#   tools/whatsapp/install-whisper.sh --repo DIR   the model goes to DIR/tools/whisper/models
#
# whisper-cli is looked for where the watcher looks: WA_WHISPER_BIN when set, else /usr/local/bin
# (Homebrew on Intel, the Pro), /opt/homebrew/bin, then PATH. The download goes to a .part file and is
# renamed only once its sha256 matches the Pro's copy. WA_WHISPER_MODEL_URL and WA_WHISPER_MODEL_SHA256
# point it at a mirror (or a test file) instead.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
CHECK=0
while [ $# -gt 0 ]; do
  case "$1" in
    --check) CHECK=1 ;;
    --repo) [ -n "${2:-}" ] || { echo "install-whisper.sh: --repo needs a folder" >&2; exit 2; }; REPO="$(cd "$2" && pwd)"; shift ;;
    *) echo "usage: install-whisper.sh [--check] [--repo DIR]" >&2; exit 2 ;;
  esac
  shift
done

NAME=ggml-large-v3-turbo-q5_0.bin
URL="${WA_WHISPER_MODEL_URL:-https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$NAME}"
# The Pro's copy, transcribing since July 2026: 574,041,195 bytes.
SHA256="${WA_WHISPER_MODEL_SHA256:-394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2}"
MODELS="$REPO/tools/whisper/models"
MODEL="$MODELS/$NAME"
MISSING=0

find_cli() {
  if [ -n "${WA_WHISPER_BIN:-}" ]; then
    if [ -x "$WA_WHISPER_BIN" ]; then echo "$WA_WHISPER_BIN"; return 0; fi
    command -v "$WA_WHISPER_BIN" 2>/dev/null && return 0
    return 1
  fi
  for c in /usr/local/bin/whisper-cli /opt/homebrew/bin/whisper-cli; do
    if [ -x "$c" ]; then echo "$c"; return 0; fi
  done
  command -v whisper-cli 2>/dev/null
}

if CLI="$(find_cli)"; then
  echo "whisper-cli: $CLI"
elif [ -n "${WA_WHISPER_BIN:-}" ]; then
  echo "whisper-cli: WA_WHISPER_BIN is $WA_WHISPER_BIN, which isn't there; unset it or fix it" >&2
  MISSING=1
elif [ "$CHECK" = 1 ]; then
  echo "whisper-cli: missing (brew install whisper-cpp)"
  MISSING=1
else
  command -v brew >/dev/null 2>&1 || { echo "whisper-cli is missing and there's no Homebrew to install it with: install whisper.cpp, then run this again" >&2; exit 1; }
  echo "whisper-cli: missing; brew install whisper-cpp"
  brew install whisper-cpp
  CLI="$(find_cli)" || { echo "brew installed whisper-cpp, but no whisper-cli turned up" >&2; exit 1; }
  echo "whisper-cli: $CLI"
fi

if [ -f "$MODEL" ]; then
  echo "model: $MODEL ($(wc -c < "$MODEL" | tr -d ' ') bytes)"
elif [ "$CHECK" = 1 ]; then
  echo "model: missing ($MODEL)"
  MISSING=1
else
  mkdir -p "$MODELS"
  echo "model: downloading $NAME (about 550 MB) to $MODELS"
  curl -fL --retry 3 --progress-bar -o "$MODEL.part" "$URL"
  GOT="$(shasum -a 256 "$MODEL.part" | cut -d' ' -f1)"
  if [ "$GOT" != "$SHA256" ]; then
    echo "model: the download's sha256 is $GOT, not $SHA256; left as $MODEL.part and not used" >&2
    exit 1
  fi
  mv "$MODEL.part" "$MODEL"
  echo "model: $MODEL"
fi

if [ "$MISSING" = 1 ]; then exit 1; fi
echo "ready: the watcher picks it up at its next read (WA_VOICE=0 turns transcription off)"

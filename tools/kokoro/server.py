#!/usr/bin/env python3
# Mana local TTS — Kokoro-82M (ONNX), replaces Piper (tools/piper/).
#
# Same HTTP contract as piper.http_server so the cockpit's /api/voice/tts
# endpoint needs no change: POST / with JSON {"text": "..."} returns a
# 16-bit PCM WAV. GET / answers 200 for health checks.
#
# Kokoro is far more natural than Piper but heavier. Counterintuitively the
# fp32 model is ~2.7x FASTER than int8 on the Pro's Intel i7 (measured 2.1s
# vs 5.8s for 6.5s of audio — onnxruntime's int8 kernels are slow there), so
# fp32 is the default. Env knobs: KOKORO_MODEL, KOKORO_VOICE, KOKORO_SPEED,
# KOKORO_PORT (see ai.mana.kokoro.plist).
#
# Runs from /Users/slm/.mana/kokoro-venv (Python 3.12 via uv; kokoro-onnx
# needs >=3.10, the system python is 3.9).

import io
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import soundfile as sf
from kokoro_onnx import Kokoro

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
MODEL = os.environ.get("KOKORO_MODEL", os.path.join(TOOLS_DIR, "models", "kokoro-v1.0.onnx"))
VOICES = os.environ.get("KOKORO_VOICES", os.path.join(TOOLS_DIR, "models", "voices-v1.0.bin"))
VOICE = os.environ.get("KOKORO_VOICE", "af_heart")
SPEED = float(os.environ.get("KOKORO_SPEED", "1.0"))
HOST = os.environ.get("KOKORO_HOST", "127.0.0.1")
PORT = int(os.environ.get("KOKORO_PORT", "8920"))

kokoro = Kokoro(MODEL, VOICES)

# Warm the graph at boot so the first real reply isn't the slow one.
kokoro.create("Ready.", voice=VOICE, speed=SPEED, lang="en-us")
print(f"[kokoro] warm — model={os.path.basename(MODEL)} voice={VOICE} port={PORT}", flush=True)


def synthesize(text: str) -> bytes:
    samples, sample_rate = kokoro.create(text, voice=VOICE, speed=SPEED, lang="en-us")
    buf = io.BytesIO()
    sf.write(buf, samples, sample_rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"kokoro ok")

    def do_POST(self):
        try:
            length = int(self.headers.get("content-length") or 0)
            body = json.loads(self.rfile.read(length) or b"{}")
            text = str(body.get("text") or "").strip()
        except Exception:
            text = ""
        if not text:
            self.send_response(400)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"error":"no text"}')
            return
        try:
            wav = synthesize(text)
        except Exception as e:
            print(f"[kokoro] synth failed: {e}", file=sys.stderr, flush=True)
            self.send_response(500)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": str(e)}).encode())
            return
        self.send_response(200)
        self.send_header("content-type", "audio/wav")
        self.send_header("content-length", str(len(wav)))
        self.end_headers()
        self.wfile.write(wav)

    def log_message(self, *args):
        pass  # launchd log stays signal-only; errors print above


if __name__ == "__main__":
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()

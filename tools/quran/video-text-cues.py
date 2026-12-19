#!/usr/bin/env python3
"""Lists the moments a new Arabic text screen appears in a recitation video.

    python3 tools/quran/video-text-cues.py <video> <x,y,w,h>

<x,y,w,h> crops the band where the video shows the ayah's Arabic text (find it
on a still: ffmpeg -ss 60 -i <video> -frames:v 1 still.png). Prints a JSON list
of seconds. Each moment is when the video's editor put up the next ayah, which
is 0.3 to 1 s after the reciter starts it: use them as anchors and checks for
the cuts, never as the cuts themselves (docs: adding-recordings.md).

How: 10 frames a second, the band in grayscale, white pixels (> 200) as ink.
A screen counts as new when text fades in after at least 0.2 s of blank, or
when most of the ink changes in place. Changes closer than 1.5 s are merged.
"""
import json, subprocess, sys
import numpy as np

src = sys.argv[1]; x, y, W, H = map(int, sys.argv[2].split(",")); FPS = 10
p = subprocess.Popen(["ffmpeg", "-v", "error", "-i", src, "-vf", f"fps={FPS},crop={W}:{H}:{x}:{y},format=gray",
                      "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
prev = None; t = 0; events = []; off_since = 0
while True:
    b = p.stdout.read(W * H)
    if len(b) < W * H: break
    f = np.frombuffer(b, np.uint8) > 200; ink = f.mean()
    if prev is not None:
        pink = prev.mean(); d = np.logical_xor(f, prev).mean()
        if ink < 0.003: off_since = off_since or t
        elif pink < 0.003 and t - off_since >= 2: events.append(round(t / FPS, 1)); off_since = 0     # fades in after a blank
        elif pink >= 0.003 and d > 0.6 * max(ink, pink) and d > 0.015: events.append(round(t / FPS, 1))  # swapped in place
        if ink >= 0.003: off_since = 0
    prev = f; t += 1
out = [e for i, e in enumerate(events) if not i or e - events[i - 1] > 1.5]
json.dump(out, sys.stdout); print(f"\n{len(out)} screens", file=sys.stderr)

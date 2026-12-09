#!/usr/bin/env python3
"""Generate a local sample video for testing the clipping renderer."""

from __future__ import annotations

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = ROOT / "samples"
SAMPLES.mkdir(exist_ok=True)
OUT = SAMPLES / "sample_input.mp4"

cmd = [
    "ffmpeg",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=1280x720:rate=30:duration=10",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=10",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-shortest",
    str(OUT),
]

subprocess.run(cmd, check=True)
print(OUT)

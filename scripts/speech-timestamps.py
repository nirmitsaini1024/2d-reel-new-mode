"""Offline timestamp extraction for a supplied voice recording."""
import json
import os
import subprocess
import sys

import numpy as np
from faster_whisper import WhisperModel

raw = subprocess.check_output([
    "ffmpeg", "-nostdin", "-v", "error", "-i", sys.argv[1], "-ac", "1",
    "-ar", "16000", "-f", "f32le", "pipe:1",
])
model = WhisperModel(
    os.environ.get("STUDIO_SPEECH_MODEL", "small"),
    device="cpu", compute_type="int8", cpu_threads=4, local_files_only=True,
)
segments, _ = model.transcribe(
    np.frombuffer(raw, dtype=np.float32), language=os.environ.get("FRAMECRAFT_SPEECH_LANGUAGE", "hi"), word_timestamps=True,
    initial_prompt=os.environ.get("FRAMECRAFT_ALIGNMENT_SCRIPT", ""),
)
print(json.dumps([
    {"text": word.word.strip(), "start": word.start, "end": word.end}
    for segment in segments for word in segment.words if word.word.strip()
], ensure_ascii=False))

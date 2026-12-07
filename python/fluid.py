# /// script
# requires-python = "==3.12.*"
# dependencies = ["huggingface-hub==2.5.0", "numpy", "onnx-asr[cpu,hub]==0.12.0"]
# ///
"""Fluid Speech Pro (INT8 clean mode ONNX) CPU server for stt (see serve.py)."""

import sys

import numpy as np
from huggingface_hub import snapshot_download

MODEL = "FluidVoice-Labs/fluid-speech-pro-onnx"
FILES = ["*int8*", "vocab.txt", "config.json"]
model_dir = snapshot_download(MODEL, allow_patterns=FILES)
if "--prepare" in sys.argv:
    sys.exit()

import onnx_asr
from serve import serve

model = onnx_asr.load_model("nemo-conformer-tdt", model_dir, quantization="clean.int8")


def transcribe(pcm: bytes) -> str:
    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
    if len(samples) < 400:
        return ""
    return str(model.recognize(samples, sample_rate=16000)).strip()


# Warm up ONNX Runtime thread pools before accepting the first dictation.
transcribe(bytes(32000))
serve(transcribe)

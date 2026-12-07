# /// script
# requires-python = "==3.12.*"
# dependencies = ["huggingface-hub==2.5.0", "nvidia-cuda-runtime-cu12==12.9.79", "nvidia-cublas-cu12==12.9.3.13", "numpy"]
# ///
"""Cohere Transcribe 2.0 Nano (450M Q8_0 GGUF) CUDA server for stt (see serve.py)."""

from cohere_v2 import run_cohere_v2

run_cohere_v2("cstr/cohere-transcribe-2.0-nano-GGUF", "cohere-transcribe-2-nano-q8_0.gguf")

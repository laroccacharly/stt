"""Shared CrispASR CUDA loader for Cohere Transcribe 2 and 2 Nano (see serve.py)."""

import atexit
import ctypes
import shutil
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

import numpy as np
from huggingface_hub import hf_hub_download

CRISPASR_VERSION = "v0.8.57"
CRISPASR_ARCHIVE = "libcrispasr-linux-x86_64-cuda"
CRISPASR_URL = f"https://github.com/CrispStrobe/CrispASR/releases/download/{CRISPASR_VERSION}/{CRISPASR_ARCHIVE}.tar.gz"
CUDA_LIBS = ("libcudart.so.12", "libcublasLt.so.12", "libcublas.so.12")
GGML_LIBS = ("libggml-base.so.1", "libggml-cpu.so.1", "libggml-cuda.so.1", "libggml.so.1")


class CohereV2Params(ctypes.Structure):
    _fields_ = [
        ("n_threads", ctypes.c_int),
        ("verbosity", ctypes.c_int),
        ("use_gpu", ctypes.c_bool),
        ("max_new_tokens", ctypes.c_int),
        ("word_timestamps", ctypes.c_bool),
        ("timestamp_mode", ctypes.c_int),
        ("beam_size", ctypes.c_int),
    ]


class CohereV2Result(ctypes.Structure):
    _fields_ = [
        ("text", ctypes.c_char_p),
        ("language", ctypes.c_char * 16),
        ("n_tokens", ctypes.c_int),
        ("tokens", ctypes.c_void_p),
        ("token_logprobs", ctypes.c_void_p),
        ("n_words", ctypes.c_int),
        ("words", ctypes.c_void_p),
        ("align_error", ctypes.c_char_p),
    ]


def ensure_crispasr_lib() -> Path:
    base = Path(__file__).parent
    target = base / f"crispasr-{CRISPASR_VERSION}"
    lib_dir = target / CRISPASR_ARCHIVE / "lib"
    if (lib_dir / "libcrispasr.so").exists():
        return lib_dir
    base.mkdir(parents=True, exist_ok=True)
    print(f"Downloading CrispASR {CRISPASR_VERSION} CUDA runtime...", file=sys.stderr, flush=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="crispasr-", dir=base))
    try:
        archive = tmp_dir / f"{CRISPASR_ARCHIVE}.tar.gz"
        urllib.request.urlretrieve(CRISPASR_URL, archive)
        with tarfile.open(archive, "r:gz") as tar:
            tar.extractall(tmp_dir, filter="data")
        archive.unlink()
        try:
            tmp_dir.rename(target)
        except OSError:
            if not (lib_dir / "libcrispasr.so").exists():
                raise
            shutil.rmtree(tmp_dir, ignore_errors=True)
    except Exception:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    return lib_dir


def preload_cuda() -> None:
    # Load only the CUDA runtime and cuBLAS libraries from nvidia wheels (skipping libnvblas, which hijacks CPU BLAS).
    import nvidia.cublas
    import nvidia.cuda_runtime

    search_dirs = [Path(nvidia.cuda_runtime.__path__[0]) / "lib", Path(nvidia.cublas.__path__[0]) / "lib"]
    for name in CUDA_LIBS:
        for directory in search_dirs:
            candidate = directory / name
            if candidate.exists():
                ctypes.CDLL(str(candidate), mode=ctypes.RTLD_GLOBAL)
                break
        else:
            raise RuntimeError(f"could not find {name} in nvidia wheels")


def load_library(lib_dir: Path) -> ctypes.CDLL:
    preload_cuda()
    for name in GGML_LIBS:
        ctypes.CDLL(str(lib_dir / name), mode=ctypes.RTLD_GLOBAL)
    lib = ctypes.CDLL(str(lib_dir / "libcrispasr.so"))
    lib.cohere_v2_context_default_params.restype = CohereV2Params
    lib.cohere_v2_init_from_file.argtypes = [ctypes.c_char_p, CohereV2Params]
    lib.cohere_v2_init_from_file.restype = ctypes.c_void_p
    lib.cohere_v2_transcribe_ex.argtypes = [
        ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_float),
        ctypes.c_int,
        ctypes.c_char_p,
        ctypes.c_char_p,
    ]
    lib.cohere_v2_transcribe_ex.restype = ctypes.POINTER(CohereV2Result)
    lib.cohere_v2_result_free.argtypes = [ctypes.POINTER(CohereV2Result)]
    lib.cohere_v2_free.argtypes = [ctypes.c_void_p]
    return lib


def run_cohere_v2(repo_id: str, filename: str, language: bytes = b"en", mode: bytes = b"clean") -> None:
    lib_dir = ensure_crispasr_lib()
    model_path = hf_hub_download(repo_id, filename)
    if "--prepare" in sys.argv:
        sys.exit()

    from serve import serve

    lib = load_library(lib_dir)
    params = lib.cohere_v2_context_default_params()
    params.use_gpu = True
    params.verbosity = 0
    params.word_timestamps = False
    ctx = lib.cohere_v2_init_from_file(model_path.encode(), params)
    if not ctx:
        raise RuntimeError(f"CrispASR failed to load {model_path}")
    atexit.register(lib.cohere_v2_free, ctx)

    def transcribe(pcm: bytes) -> str:
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
        if len(samples) < 400:
            return ""
        samples = np.ascontiguousarray(samples, dtype=np.float32)
        result = lib.cohere_v2_transcribe_ex(
            ctx,
            samples.ctypes.data_as(ctypes.POINTER(ctypes.c_float)),
            len(samples),
            language,
            mode,
        )
        if not result:
            raise RuntimeError("Cohere Transcribe 2 failed to transcribe audio")
        try:
            text = result.contents.text.decode("utf-8") if result.contents.text else ""
            return text.strip()
        finally:
            lib.cohere_v2_result_free(result)

    # Warm up CUDA graphs/kernels before accepting the first dictation.
    transcribe(bytes(32000))
    serve(transcribe)

"""Chatterbox text-to-speech service for ECS.

One German voice: the reference recording in voices/ (the same one the Chatterbox demo uses for German). Speaks a small subset of the OpenAI audio API:

    POST /v1/audio/speech   {"input": "..."}  ->  audio/wav (16-bit PCM, mono)
    GET  /health
"""
import io
import os
import threading

import torch
import torchaudio
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

LANGUAGE = os.environ.get("TTS_LANGUAGE", "de")
API_KEY = os.environ.get("TTS_API_KEY", "")
MAX_CHARS = int(os.environ.get("TTS_MAX_CHARS", "1000"))
EXAGGERATION = float(os.environ.get("TTS_EXAGGERATION", "0.25"))
CFG_WEIGHT = float(os.environ.get("TTS_CFG_WEIGHT", "0.2"))
TEMPERATURE = float(os.environ.get("TTS_TEMPERATURE", "0.05"))
# The voice Chatterbox copies. Without one it falls back to its built-in voice, which is male.
VOICE_PROMPT = os.environ.get("TTS_VOICE_PROMPT", os.path.join(os.path.dirname(os.path.abspath(__file__)), "voices", "de_f1.flac"))

app = FastAPI(title="ECS Chatterbox TTS", docs_url=None, redoc_url=None)
_model = None
_lock = threading.Lock()  # one generation at a time: the model is not thread safe


def device() -> str:
    wanted = os.environ.get("TTS_DEVICE", "auto")
    if wanted != "auto":
        return wanted
    if torch.cuda.is_available():
        return "cuda"
    if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def model():
    global _model
    if _model is None:
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS

        # The PyPI release (0.1.7) loads the multilingual V2 checkpoint and takes only `device`.
        # Newer source builds accept t3_model="v3": set TTS_T3_MODEL to use it.
        options = {"t3_model": os.environ["TTS_T3_MODEL"]} if os.environ.get("TTS_T3_MODEL") else {}
        engine = ChatterboxMultilingualTTS.from_pretrained(device=device(), **options)
        if VOICE_PROMPT:
            engine.prepare_conditionals(VOICE_PROMPT, exaggeration=EXAGGERATION)
        _model = engine
    return _model


def check_key(authorization: str = Header(default="")):
    if API_KEY and authorization != f"Bearer {API_KEY}":
        raise HTTPException(status_code=401, detail="Invalid API key.")


class Speech(BaseModel):
    model: str | None = None
    input: str = Field(min_length=1)
    voice: str = "default"  # accepted for compatibility; there is one voice
    response_format: str = "wav"
    speed: float = 1.0
    lang_code: str | None = None
    exaggeration: float | None = Field(default=None, ge=0.25, le=2.0)
    cfg_weight: float | None = Field(default=None, ge=0.0, le=1.0)
    temperature: float | None = Field(default=None, ge=0.05, le=1.5)


@app.get("/health")
def health():
    return {"status": "ok", "loaded": _model is not None, "device": device(), "language": LANGUAGE,
            "voice": os.path.basename(VOICE_PROMPT) if VOICE_PROMPT else "built-in"}


@app.post("/v1/audio/speech", dependencies=[Depends(check_key)])
def speech(request: Speech):
    text = request.input.strip()
    if not text or len(text) > MAX_CHARS:
        return JSONResponse({"error": f"Text must be 1 to {MAX_CHARS} characters."}, status_code=400)
    language = (request.lang_code or LANGUAGE).lower()[:5]
    with _lock:
        engine = model()
        options = {"language_id": language,
                   "exaggeration": EXAGGERATION if request.exaggeration is None else request.exaggeration,
                   "cfg_weight": CFG_WEIGHT if request.cfg_weight is None else request.cfg_weight}
        options["temperature"] = TEMPERATURE if request.temperature is None else request.temperature
        wav = engine.generate(text, **options)
    buffer = io.BytesIO()
    torchaudio.save(buffer, wav.cpu(), engine.sr, format="wav", encoding="PCM_S", bits_per_sample=16)  # 16-bit PCM plays everywhere
    return Response(content=buffer.getvalue(), media_type="audio/wav")

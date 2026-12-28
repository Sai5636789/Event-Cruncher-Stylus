# Chatterbox German text-to-speech for ECS. CPU build: it works on any VM, and
# uses a GPU automatically when the VM has one and the image is started with it.
#
#   TTS_LANGUAGE   Default language code.            (de)
#   TTS_DEVICE     auto | cpu | cuda | mps.           (auto)
#   TTS_API_KEY    Optional bearer token.             ()
#   TTS_VOICE_PROMPT  Reference recording of the voice. (voices/de_f1.flac, German female)
#
# The model files (several GB) are downloaded on first use into HF_HOME, which
# should be a volume so restarts do not download them again.
FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends build-essential git ffmpeg libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /srv
# torch first, from the CPU index, so the much larger CUDA build is not pulled in.
RUN pip install --no-cache-dir torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cpu
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

RUN useradd --create-home --uid 10001 tts && mkdir -p /models && chown tts /models
COPY app.py .
COPY voices/ voices/
USER tts
ENV HF_HOME=/models TTS_LANGUAGE=de TTS_DEVICE=auto PYTHONUNBUFFERED=1
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=5 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health').status==200 else 1)"
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]

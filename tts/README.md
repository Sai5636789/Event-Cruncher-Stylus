# ECS speech service (Chatterbox, German)

The only text-to-speech engine in ECS. A small web service that turns skit lines into
German speech with the open-source Chatterbox multilingual model, in one German female voice
(`voices/de_f1.flac`, the reference recording the Chatterbox demo uses for German).

    POST /v1/audio/speech   {"input": "Guten Tag."}   ->  WAV (16-bit, 24 kHz, mono)
    GET  /health

## Run it
- Development: `docker compose up -d --build` (the `tts` service starts with the rest).
- Give Docker Desktop at least 8 GB of memory (Settings > Resources); the model needs about 5 GB.
- The first audio request downloads the model (a few GB) into the `ecs-tts-models` volume
  and loads it, which takes a minute or more. After that a short line takes roughly 20-40 s on a CPU.
- The ECS server finds it at `http://tts:8000/v1`. Override with `TTS_BASE_URL`; set `TTS_API_KEY`
  on both sides if you want a bearer token.

## Notes
- Chatterbox is archived upstream (no updates). Every file carries its inaudible AI watermark.
- Settings: `TTS_LANGUAGE` (de), `TTS_DEVICE` (auto: cuda, mps or cpu), `TTS_MAX_CHARS` (1000), `TTS_EXAGGERATION` (0.25), `TTS_CFG_WEIGHT` (0.2, cfg/pace), `TTS_TEMPERATURE` (0.05).
- The PyPI release (0.1.7) loads the multilingual V2 checkpoint. Set `TTS_T3_MODEL=v3` only with a newer source build.

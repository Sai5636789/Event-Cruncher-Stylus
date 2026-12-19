# Cycle 1: German skit drafts

Cycle 1 uses the existing ECS Cosmos page and authenticated workspace. It adds a saved German script, draft narration, real editable PowerPoint/MP4 exports, and the first student review. Engine 2, wobble scoring, collaborative editing, student voice substitution and a second-stage spin are outside this workflow. Existing legacy tools remain available separately.

## Instructor and student workflow

In **Under the Hood**, save the source material, visible worksheet criteria, vocabulary and **Skit generation instructions**. Set **Scenes per Cycle 1 skit** (1–6) and check only the worksheets that are genuinely required. The mini prompt continues to guide criteria generation; it is separate from the skit instructions. Saved settings are the published configuration used by Spin. Private settings are loaded on the backend and are not included in student draft responses.

In `/levels/cosmos`, students fill the normal 3D worksheets and click the existing **atom icon (Spin)** in the bottom action toolbar, or the focused face's upper-left Spin region. Spin saves pending answer edits and worksheet attachments first. A failed save stops generation. It then resumes the original rotation animation, calls Engine 1, validates the structured result, and saves the draft. A duplicate request ID returns the saved result; concurrent draft operations are rejected. The server makes at most one repair attempt for an unusable result.

Each spin captures the published settings revision, exact settings and input snapshot, worksheet answers/descriptions, linked saved Speech Acts, extracted reference documents, and safe image copies. TXT, CSV, DOCX and PDF references are extracted; PNG/JPEG/WebP references are passed as images. Other media need a written transcript/description. Limits are 20 worksheet references plus 20 instructor references, 25 MiB combined source bytes and 60,000 extracted document characters. Scene image IDs must refer to images from this authenticated worksheet context. Instructor corpus images are reference data, not automatically downloadable student assets.

The draft displays speakers, scenes and ordered dialogue. **Cyber voices** is intentionally disabled. **Generate draft audio** generates missing/failed lines sequentially; each line also has a retry button and audio player. Audio is reused only for matching text, provider configuration and assigned speaker voice. Stage directions are never sent to TTS. A changed line needs fresh audio; unchanged lines reuse their saved clip. German pronunciation is labelled unverified prototype audio unless the configured endpoint/voice has been checked.

The page header has no Cycle 1 menu or draft controls. The existing bottom **atom icon (Spin)** generates the first skit after saving preparation. Once a draft exists, the same icon opens the skit workspace without another provider request. **Generate new draft**, audio and **Review draft** are available inside that workspace. Adjacent **PPTX** and **MP4** toolbar controls export the saved script version. **Return to worksheets** closes the overlay without changing worksheet state.

**Create PowerPoint** works before audio exists. It produces editable title and scene slides, splits long content across slides, and includes available worksheet images. **Create MP4** requires ready audio for every current line; it uses the same script version and scene order, rendered slide frames and the actual audio durations. Downloads are labelled by version. Old exports remain available. Retrying an export does not rerun Engine 1. Each MP4 records the exact audio asset IDs used.

**Review draft** opens a keyboard-accessible dialog over ECS, preserving the worksheet state. Students can compare the original generated dialogue with revised text, add a rationale, save revisions and inspect version history with earlier audio. Line IDs are retained. **Finish review** saves/marks the reviewed version and stays in Cycle 1. Re-running Spin starts a new generated baseline within this draft's history.

**Open in Recording Space** opens GC with a `cycleProject` link. Only that explicitly linked tab receives the generated/accepted script. Saved sentence-bank content is retained; review updates replace only script fields. Clean linked recording tabs refresh accepted reviews on focus/identity verification. If a local recording edit is unsaved, it is retained as a conflict with an export/reload message rather than overwritten. Regular, unlinked recording tabs remain independent.

**Saved draft for this tab** lists only the draft linked to the current tab context. A fresh or duplicated tab starts without worksheet answers, script, audio, or exports from another tab. Refreshing the same supported tab restores its current draft without provider calls. Read, review, history, export and media-download routes require both the authenticated workspace and the tab's project link; embedded media URLs carry the tab context. **Open in Recording Space** is an explicit transfer exception that verifies ownership before linking a new recording tab.

The database is shared infrastructure, with student records partitioned by workspace and tab; instructor criteria remain common assignment guidance. Existing saved records are not deleted. Closing a tab does not delete them, but the current interface does not list other tabs' saved projects or provide a recovery picker after a tab is closed. University identity remains the authorization boundary; real Shibboleth integration still needs deployment acceptance testing.

## Kokoro configuration

UF Kokoro uses the same OpenAI-compatible gateway and Bearer authentication interface as Claude: `https://api.ai.it.ufl.edu/v1/audio/speech`. The default model is `kokoro` and voice is `af_heart`, matching [UF's example](https://docs.ai.it.ufl.edu/docs/navigator_models/models/kokoro/).

The backend uses `KOKORO_API_KEY` if set, otherwise `NAVIGATOR_KOKORO_API_KEY`, otherwise the existing `NAVIGATOR_CLAUDE_API_KEY` for the UF gateway. The selected token must have access to the Kokoro model. No copying of credentials into client code or prompts is needed. To use a separate key, add `NAVIGATOR_KOKORO_API_KEY=your_key` to `server/server.env`. The example variable names are in `server/cycle1.env.example`; actual credentials must not be committed.

UF's documented MP3 response is converted to WAV with FFmpeg for saved per-line clips and MP4 export. Requests use model, input, voice, response_format and speed; stage directions are excluded. Failures preserve the saved script and allow a per-line retry.

Optional overrides:

- `KOKORO_BASE_URL`: an alternative OpenAI-compatible base URL ending in `/v1`. Custom endpoints use WAV output and must provide `KOKORO_VOICE`. University credentials are never automatically forwarded to custom hosts; set `KOKORO_API_KEY` explicitly if that endpoint requires authentication.
- `KOKORO_VOICE` or comma-separated `KOKORO_VOICES`: compatible voice names, assigned by saved cast order.
- `KOKORO_MODEL`: defaults to `kokoro`.
- `KOKORO_LANGUAGE_CODE`: optional, only for endpoints that document the override. It does not itself add German support.
- `KOKORO_GERMAN_VERIFIED`: leave `false` until a German speaker has checked this endpoint and voice. Audio remains clearly labelled as unverified prototype audio.

Restart the server after changing settings. Restoring saved work does not generate new speech or skits. Engine 1 continues to use `NAVIGATOR_CLAUDE_API_KEY`; optional `ECS_ENGINE1_MODEL` defaults to `claude-4.6-sonnet`.

## Storage, migrations and runtime

`docker/migrations/20261209-cycle1.sql` and `docker/init-ecsdb.sql` define five additive tables:

- `cycle1_projects`: workspace owner, current/reviewed version, operation lease.
- `cycle1_versions`: immutable validated script, private input/configuration snapshot, editor and timestamp.
- `cycle1_tabs`: explicit tab-to-project and Recording Space version links.
- `cycle1_operations`: durable Spin request idempotency.
- `cycle1_assets`: per-line source hash/text, voice/provider/status, export version/status, file key and export audio references.

The module also ensures these tables lazily for an existing local database; it preserves earlier worksheet/recording tables. Existing worksheet and recording tables are reused. Authorization uses the application's verified workspace ID, not a caller-supplied owner. The current application has no separate group-membership model; Cycle 1 does not introduce one or broaden existing workspace permissions.

Media lives under `ECS_CYCLE1_STORAGE`, default `/app/data/cycle1` in Docker. Compose mounts the named **cycle1-data** volume there. Never use `docker compose down -v` to restart a deployment with retained work: `-v` deletes its volumes. Back up MySQL and this volume together. Keys are UUID filenames; download routes require workspace ownership and serve only database-registered ready assets. Partial/failed files are never offered as successful downloads.

The server image installs **FFmpeg/ffprobe**, **DejaVu fonts/fontconfig**, **sharp** and **pptxgenjs**. Video is H.264/AAC MP4 with actual audio durations, 1280×720 still frames and 15 fps. Limits: 60 lines, 1,000 characters per spoken line, 20 MiB/300 seconds per WAV, and 30 minutes per draft video. Each external TTS call and encoder subprocess has a timeout. A draft operation lease lasts 15 minutes; after a worker crash, reopen/retry once the lease expires. Production hosting must allow sufficient authenticated request time for exports; background job processing, storage quotas/retention and group collaboration are separate work.

## Local verification

The disposable fixture checks exercise real MySQL, workspace authorization and persistent files, but replace both external providers with local fixtures. Test audio is a short WAV tone, not German speech. The workflow checks cover save/restore, duplicate/concurrent Spin, targeted repair, invalid output retaining the previous version, PPTX XML/image content, MP4 encoding, audio reuse and one-line invalidation, failed audio/export retry, review identity/history and Recording Space synchronization. Frontend checks cover save-before-Spin failure and stable review payloads. Recording Space checks cover clean refresh and preservation of unsaved edits.

Local results on December 9, 2026: 68 workflow checks, 14 model/pagination checks, six frontend checks (including the existing settings tests), one Recording Space synchronization check, and nine existing backend tests passed. Client production compilation and the Grammar Cruncher build passed; the existing build emits legacy warnings. Docker images were rebuilt. A disposable media-volume probe survived an actual server restart. The compact browser toolbar/overlay and a rendered MP4 frame were visually checked. Temporary Cycle 1 test files and fixture data were removed after verification; existing repository tests were retained.

Real Engine 1 output quality, actual Kokoro request/authentication compatibility, German pronunciation and real university Shibboleth logout/login remain provider/deployment acceptance tests. No real external provider calls were made during fixture verification.

Tab-isolation update: 31 local HTTP/MySQL fixture checks and two tab-ID tests passed, including fresh-tab creation, duplicate-tab separation, refresh restoration, cross-tab draft/media/history/review/export rejection, and explicit Recording Space transfer. A new Chrome incognito tab was checked and displayed “No saved draft in this tab yet.”

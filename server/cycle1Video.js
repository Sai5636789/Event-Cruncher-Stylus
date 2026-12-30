// The MP4 of the approved skit, with the students' own voices: the same slides as the PowerPoint, drawn at 1920 × 1080,
const { activityFor } = require('./activityLog');
// one piece of video per slide, then joined with German subtitles and a chapter per scene.
// Voices: "mine" uses each line's chosen, up-to-date take ("Record your lines"), and the draft voice where a line has
// none; "draft" uses the draft voices only. A line with no voice at all stays on screen for a reading time.
// Students' recordings are only processed by FFmpeg on this server (trimmed, evened out, encoded): never sent anywhere.
// It is made a step at a time, like the PowerPoint, and each slide's piece is kept, so after an edit only the
// changed slides are made again.
const fs = require('node:fs/promises');
const path = require('node:path');
const { linesOf } = require('./cycle1Model');

const JOIN = 'join-2';   // how the pieces are joined (subtitles, chapters); changing it remakes no piece
const VOICE_WAIT_MS = 3000;   // a video step waits this long for its turn at the voice service, then makes other pieces
const FORMAT = 'video-1';                  // change when the pieces are made differently, so they are made again
const SCALE = 1.5, FPS = 30, MAX_TOTAL = 1800, STEP_BUDGET_MS = 20000;
const TAIL = 0.6;                          // pause after a spoken line
const VOICES = ['mine', 'draft'];
const parse = value => (typeof value === 'string' ? JSON.parse(value) : value);

// How long a slide stays without a voice: enough to read it (about 12 characters a second).
function readingSeconds(slide, lead) {
    if (slide.kind === 'title') return 4;
    const chars = (slide.text || '').length;
    return lead + Math.max(slide.kind === 'narration' ? 4 : 3, chars / (slide.kind === 'narration' ? 14 : 12));
}
const srtTime = seconds => {
    const ms = Math.max(0, Math.round(seconds * 1000)), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
};
const metaText = value => String(value || '').replace(/[=;#\\\n]/g, ch => (ch === '\n' ? ' ' : '\\' + ch));

function installVideo({ db, root, location, hash, stage, media, putAsset, finishAsset, failAsset, takes, makeDraftVoice, ttsConfigured }) {
    // Every slide with its voice: a chosen take, a draft voice, one that still has to be made, or none.
    async function planFor(p, deck, voices) {
        const mine = voices === 'mine' ? await takes.chosenTakes(p) : new Map();
        const [stored] = await db.execute("SELECT id, kind, source_hash, status, storage_key, metadata FROM cycle1_assets WHERE project_id = ? AND kind IN ('segment', 'mp4') ORDER BY created_at DESC, id DESC", [p.id]);
        const latest = (kind, sourceHash) => { const rows = stored.filter(a => a.kind === kind && a.source_hash === sourceHash); return rows.find(a => a.status === 'ready') || rows[0] || null; };
        const lines = new Map(linesOf(deck.script).map(line => [line.id, line]));
        const rows = deck.rows.map((row, n) => {
            const { slide } = row, take = slide.kind === 'line' ? mine.get(slide.lineId) : null;
            const draft = row.audio?.status === 'ready' ? row.audio : null;
            const voice = take ? { kind: 'take', id: take.id, file: take.file } : draft ? { kind: 'draft', id: draft.id, file: location(draft.storage_key) } : null;
            // A dialogue line with no voice gets a draft voice made first, if the speech service is there and it has not failed.
            const needsVoice = !voice && slide.kind === 'line' && !!row.text && ttsConfigured() && !(row.audio && ['failed', 'generating'].includes(row.audio.status));
            const segmentHash = hash(JSON.stringify(['segment', FORMAT, row.pictureHash, row.walkHash, voice ? [voice.kind, voice.id] : null, slide.kind]));
            return { n, row, slide, voice, needsVoice, line: slide.lineId ? lines.get(slide.lineId) : null, segmentHash, segment: latest('segment', segmentHash) };
        });
        const videoHash = hash(JSON.stringify(['mp4', FORMAT, JOIN, p.current_version, voices, rows.map(r => r.segmentHash)]));
        return { rows, voices, videoHash, video: latest('mp4', videoHash),
            fromTakes: rows.filter(r => r.voice?.kind === 'take').length, lines: rows.filter(r => r.slide.kind === 'line').length };
    }
    const ready = a => a?.status === 'ready';
    function progressOf(plan) {
        const done = plan.rows.filter(r => ready(r.segment)).length;
        return { voices: plan.voices, video: ready(plan.video) ? plan.video.id : null, slides: plan.rows.length, done, voicesToMake: plan.rows.filter(r => r.needsVoice).length,
            fromTakes: plan.fromTakes, lines: plan.lines, failed: plan.video?.status === 'failed' };
    }

    // One slide's piece: the picture (and the walk-in), the voice trimmed and evened out, and the right length.
    async function makeSegment(p, deck, item, work) {
        const { slide, row } = item, walk = slide.entering.length > 0;
        const lead = walk ? stage.WALK_SECONDS + 0.3 : slide.kind === 'title' ? 0 : 0.35;
        let speech = 0, clean = null;
        if (item.voice) {
            clean = path.join(work, `voice-${item.n}.wav`);
            // Silence trimmed at both ends, the loudness evened out (EBU R128), and a tiny fade so no line clicks.
            const trim = 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.05';
            await media.run('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-threads', '1', '-i', item.voice.file, '-vn', '-af',
                `${trim},areverse,${trim},areverse,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,afade=t=in:d=0.02`, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', clean], { timeout: 60000, maxBuffer: 1000000 });
            try { speech = await media.duration(clean); } catch { speech = 0; clean = null; }   // nothing left after trimming: treat it as silent
        }
        const seconds = speech ? lead + speech + TAIL : readingSeconds(slide, lead);
        const frame = path.join(work, `frame-${item.n}.jpg`), inputs = [], filters = [];
        if (walk) {
            const L = stage.layout(slide), dx = Math.round((Math.max(...L.actors.filter(a => slide.entering.includes(a.id)).map(a => a.right)) + 20) * SCALE);
            const sprite = path.join(work, `sprite-${item.n}.png`), W = stage.WALK_SECONDS;
            await fs.writeFile(frame, await stage.slidePicture(slide, deck.script, deck.art, { hide: slide.entering, scale: SCALE }));
            await fs.writeFile(sprite, await stage.slidePicture(slide, deck.script, deck.art, { only: slide.entering, scale: SCALE }));
            inputs.push('-loop', '1', '-framerate', String(FPS), '-i', frame, '-loop', '1', '-framerate', String(FPS), '-i', sprite);
            // The walkers come in from the left and slow down as they arrive, as in the PowerPoint.
            filters.push('-filter_complex', `[0:v][1:v]overlay=x='if(lt(t,${W}),-${dx}*(1-(3*pow(t/${W},2)-2*pow(t/${W},3))),0)':y=0,format=yuv420p[v]`, '-map', '[v]');
        } else {
            await fs.writeFile(frame, await stage.slidePicture(slide, deck.script, deck.art, { scale: SCALE }));
            inputs.push('-loop', '1', '-framerate', String(FPS), '-i', frame);
            filters.push('-map', '0:v', '-vf', 'format=yuv420p');
        }
        const audioIndex = walk ? 2 : 1;
        if (clean) inputs.push('-i', clean); else inputs.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono');
        const id = await putAsset(p, 'segment', item.segmentHash, { lineId: slide.key, metadata: { seconds, lead, speech, voice: item.voice?.kind || null } }), key = id + '.mp4';
        try {
            await media.run('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-threads', '2', ...inputs, ...filters, '-map', `${audioIndex}:a`,
                '-af', clean ? `adelay=${Math.round(lead * 1000)}:all=1,apad` : 'apad', '-t', seconds.toFixed(3), '-r', String(FPS),
                '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-crf', '20', '-g', String(FPS * 2), '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '1', location(key)], { timeout: 170000, maxBuffer: 1000000 });
            await finishAsset(id, key);
        } catch (error) { await failAsset(id); throw error; }
    }

    // The pieces joined (no re-encoding), with German subtitles that can be switched on and a chapter per scene.
    // A new video replaces the older ones of the same kind (your recordings, the draft voices) for the same version:
    // only the newest is listed, so the others only take space.
    async function dropOlderVideos(p, keepId, voices) {
        const [rows] = await db.execute("SELECT id, storage_key, metadata FROM cycle1_assets WHERE project_id = ? AND version = ? AND kind = 'mp4' AND id <> ?", [p.id, p.current_version, keepId]);
        for (const row of rows.filter(r => (parse(r.metadata) || {}).voices === voices)) {
            await db.execute('DELETE FROM cycle1_assets WHERE id = ?', [row.id]);
            if (row.storage_key) await fs.unlink(location(row.storage_key)).catch(() => {});
        }
    }
    async function join(p, deck, plan, work) {
        const pieces = [];
        for (const item of plan.rows) {
            const [rows] = await db.execute('SELECT storage_key, metadata FROM cycle1_assets WHERE id = ?', [item.segment.id]);
            pieces.push({ item, file: location(rows[0].storage_key), meta: parse(rows[0].metadata) || {} });
        }
        const total = pieces.reduce((sum, piece) => sum + piece.meta.seconds, 0);
        if (total > MAX_TOTAL) { const error = new Error('Videos are limited to 30 minutes.'); error.status = 422; throw error; }
        const names = new Map(deck.script.cast.map(s => [s.id, s.name])), scenes = new Map(deck.script.scenes.map(s => [s.id, s]));
        const cues = [], chapters = [];
        let at = 0;
        for (const { item, meta } of pieces) {
            const { slide } = item;
            // The title slide is the first chapter: an MP4 chapter list has no gap at the start, so the scenes keep their times.
            if (!chapters.length && !slide.sceneId) chapters.push({ sceneId: null, start: 0, title: deck.script.title || 'Titel' });
            if (slide.sceneId && !chapters.some(c => c.sceneId === slide.sceneId)) chapters.push({ sceneId: slide.sceneId, start: at, title: scenes.get(slide.sceneId)?.title || 'Szene' });
            if ((slide.kind === 'line' || slide.kind === 'narration') && slide.text) {
                const start = at + meta.lead, end = meta.speech ? start + meta.speech + 0.2 : at + meta.seconds - 0.2;
                cues.push([start, Math.max(start + 0.5, end), slide.kind === 'line' ? `${names.get(slide.speakerId) || slide.name || ''}: ${slide.text}` : slide.text]);
            }
            at += meta.seconds;
        }
        chapters.forEach((c, i) => { c.end = i + 1 < chapters.length ? chapters[i + 1].start : total; });
        const list = path.join(work, 'pieces.txt'), subtitles = path.join(work, 'de.srt'), chaptersFile = path.join(work, 'chapters.txt');
        await fs.writeFile(list, pieces.map(piece => `file '${piece.file}'`).join('\n'));
        await fs.writeFile(subtitles, cues.map(([s, e, text], i) => `${i + 1}\n${srtTime(s)} --> ${srtTime(e)}\n${text}\n`).join('\n'));
        await fs.writeFile(chaptersFile, [';FFMETADATA1', `title=${metaText(deck.script.title)}`, 'language=deu',
            ...chapters.flatMap(c => ['[CHAPTER]', 'TIMEBASE=1/1000', `START=${Math.round(c.start * 1000)}`, `END=${Math.round(c.end * 1000)}`, `title=${metaText(c.title)}`])].join('\n') + '\n');
        const id = await putAsset(p, 'mp4', plan.videoHash, { metadata: { voices: plan.voices, seconds: total, fromTakes: plan.fromTakes, lines: plan.lines } }), key = id + '.mp4';
        try {
            await media.run('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-i', subtitles, '-f', 'ffmetadata', '-i', chaptersFile,
                '-map', '0:v', '-map', '0:a', ...(cues.length ? ['-map', '1:s'] : []), '-map_metadata', '2', '-map_chapters', '2',
                '-c:v', 'copy', '-c:a', 'copy', '-c:s', 'mov_text', '-metadata:s:a:0', 'language=deu', ...(cues.length ? ['-metadata:s:s:0', 'language=deu', '-metadata:s:s:0', 'title=Deutsch'] : []),
                '-movflags', '+faststart', location(key)], { timeout: 170000, maxBuffer: 1000000 });
            // The finished file must be as long as planned and have its picture, its sound and (if any) its subtitles.
            const { stdout } = await media.run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', location(key)], { timeout: 15000, maxBuffer: 1000000 });
            const probe = JSON.parse(stdout), kinds = (probe.streams || []).map(s => s.codec_type), length = Number(probe.format?.duration);
            if (!kinds.includes('video') || !kinds.includes('audio') || (cues.length && !kinds.includes('subtitle')) || !(Math.abs(length - total) < 1)) throw new Error('The finished video did not check out.');
            await finishAsset(id, key);
            await dropOlderVideos(p, id, plan.voices);
        } catch (error) { await failAsset(id); throw error; }
        await activityFor(db).forProject(p.id, p.workspace_id, { area: 'files', action: 'mp4', label: deck.script?.title || null, version: p.current_version,
            note: `${plan.voices === 'mine' ? `with your recordings (${plan.fromTakes || 0} of ${plan.lines || 0} lines)` : 'with the draft voices'} · ${Math.round(total)} s` });
    }

    // As many steps as fit in about 20 seconds: draft voices still missing, each slide's piece, then the join.
    // The voice service is shared by everyone and makes one line at a time: while this video waits for its turn there,
    // the pieces that need no new voice are made meanwhile; when only voices are left, the answer says the place in line.
    async function step(p, loadDeck, current, voices, signal) {
        const started = Date.now(), work = await fs.mkdtemp(path.join(root, 'video-'));
        let voiceQueue = null;
        try {
            for (;;) {
                const deck = await loadDeck(p, current), plan = await planFor(p, deck, voices);
                if (ready(plan.video)) return progressOf(plan);
                const voice = !voiceQueue && plan.rows.find(r => r.needsVoice);
                const missing = plan.rows.find(r => !ready(r.segment) && !r.needsVoice);
                if (voice) {
                    try { await makeDraftVoice(p, voice.line, signal, { waitMs: VOICE_WAIT_MS }); }
                    catch (error) {
                        if (signal?.aborted) throw error;
                        if (error.name === 'QueueWait') voiceQueue = error.position + 1;
                        else console.error('Cycle 1 video voice:', error.message);
                    }
                } else if (missing) await makeSegment(p, deck, missing, work);
                else if (!plan.rows.some(r => r.needsVoice)) { await join(p, deck, plan, work); continue; }
                else return { ...progressOf(plan), voiceQueue };
                if (Date.now() - started > STEP_BUDGET_MS) return { ...progressOf(await planFor(p, await loadDeck(p, current), voices)), voiceQueue };
            }
        } finally { await fs.rm(work, { recursive: true, force: true }); }
    }
    async function status(p, loadDeck, current) {
        const deck = await loadDeck(p, current), result = {};
        for (const voices of VOICES) result[voices] = progressOf(await planFor(p, deck, voices));
        return result;
    }
    return { step, status, VOICES };
}

module.exports = { installVideo, readingSeconds, srtTime, FORMAT, VOICES };

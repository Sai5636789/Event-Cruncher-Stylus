// "Record your lines": the student's own voice for each line of the approved skit, kept as takes.
const { activityFor } = require('./activityLog');
// Recordings never leave the ECS server and are never sent to an AI service: FFmpeg only turns each take into a plain
// WAV file (which also proves it is real audio), and that is the file the browser plays and the MP4 will use.
// A line keeps every take until the student deletes it; one take per line is chosen. A take records the line's text,
// so when the line is edited later the take shows as out of date. Takes made earlier in the Grammar Cruncher Recording
// Space for this skit (script "cycle1_<project>") are copied in once, so nothing recorded there is lost.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { hash, linesOf } = require('./cycle1Model');
const { createBoundedUpload } = require('./boundedUpload');

const MAX_SECONDS = 60, MAX_TAKES = 10;
const LINE_ID = /^[A-Za-z0-9_-]{1,80}$/, TAKE_ID = /^[a-f0-9-]{36}$/;
const SCHEMA = `CREATE TABLE IF NOT EXISTS cycle1_takes (
    id CHAR(36) PRIMARY KEY, project_id CHAR(36) NOT NULL, workspace_id INT NOT NULL, line_id VARCHAR(80) NOT NULL,
    line_text TEXT NOT NULL, text_hash CHAR(64) NOT NULL, storage_key VARCHAR(80) NOT NULL, duration_ms INT NOT NULL,
    chosen BOOLEAN NOT NULL DEFAULT FALSE, source VARCHAR(20) NOT NULL DEFAULT 'ecs', source_id INT NULL,
    created_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3),
    INDEX (project_id, line_id), UNIQUE KEY uq_take_source (project_id, source_id),
    FOREIGN KEY (project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE) ENGINE=InnoDB`;
const textHash = text => hash(String(text || '').trim());

function installTakes(app, { db, root, route, problem, project, version, outputsFor, recordingContext, run, duration, protection }) {
    let ready;
    const ensure = () => ready || (ready = db.query(SCHEMA).catch(error => { ready = null; throw error; }));
    const location = key => { if (!/^take-[a-f0-9-]{36}\.wav$/.test(key || '')) problem(500, 'Invalid stored take.'); return path.join(root, key); };
    const upload = createBoundedUpload('audio', { fileSize: 10 * 1024 * 1024, total: 10 * 1024 * 1024, files: 1, fields: 4 }).single('audio');
    const parseUpload = (req, res, next) => upload(req, res, error => error ? res.status(413).json({ error: 'Keep each take under 10 MB (about a minute).' }) : next());
    async function needRecording(p) {
        if (!(await outputsFor(p)).recording) { const error = new Error('Your instructor has turned off recording for this course.'); error.status = 403; error.code = 'OUTPUT_OFF'; throw error; }
    }

    // Takes recorded in the Grammar Cruncher Recording Space for this skit, copied in once (the copy keeps working if that app goes away).
    async function importRecordingSpace(p, lines) {
        const known = new Map(lines.map(line => [line.id, line]));
        let rows;
        try { [rows] = await db.execute('SELECT id, speech_act_id, utterance_text, audio_data, duration_ms FROM tdp_recordings WHERE user_id = ? AND script_id = ? AND id NOT IN (SELECT source_id FROM cycle1_takes WHERE project_id = ? AND source_id IS NOT NULL)', [p.workspace_id, 'cycle1_' + p.id, p.id]); }
        catch (error) { if (error.code === 'ER_NO_SUCH_TABLE') return; throw error; }
        for (const row of rows) {
            if (!known.has(row.speech_act_id) || !row.audio_data?.length) continue;
            try { await store(p, row.speech_act_id, row.utterance_text ?? known.get(row.speech_act_id).text, Buffer.from(row.audio_data), { source: 'recording-space', sourceId: row.id, choose: false }); }
            catch (error) { console.error('Cycle 1 take import:', error.message); }
        }
    }
    // Turns any recording into mono 24 kHz WAV (the draft voices' format), checks its length, saves it and records it.
    // `actor`: who recorded it (the request's account; an imported take belongs to the draft's owner).
    async function store(p, lineId, text, buffer, { source = 'ecs', sourceId = null, choose = true, actor = p.workspace_id, contextId = null } = {}) {
        const id = randomUUID(), key = `take-${id}.wav`, raw = path.join(root, `upload-${id}`);
        await fs.writeFile(raw, buffer);
        try {
            await run('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-threads', '1', '-i', raw, '-vn', '-map_metadata', '-1', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', '-t', String(MAX_SECONDS + 1), location(key)], { timeout: 30000, maxBuffer: 1000000 });
        } catch { await fs.unlink(location(key)).catch(() => {}); problem(422, 'That recording could not be read. Try recording it again.'); }
        finally { await fs.unlink(raw).catch(() => {}); }
        let seconds;
        try { seconds = await duration(location(key)); } catch { seconds = 0; }
        if (seconds < 0.3 || seconds > MAX_SECONDS) { await fs.unlink(location(key)).catch(() => {}); problem(422, seconds > MAX_SECONDS ? `Keep each take under ${MAX_SECONDS} seconds.` : 'That take is too short. Record it again.'); }
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const [[{ n }]] = await connection.execute('SELECT COUNT(*) AS n FROM cycle1_takes WHERE project_id = ? AND line_id = ? FOR UPDATE', [p.id, lineId]);
            if (source === 'ecs' && n >= MAX_TAKES) problem(409, `A line keeps at most ${MAX_TAKES} takes. Delete one first.`);
            const [[{ c }]] = await connection.execute('SELECT COUNT(*) AS c FROM cycle1_takes WHERE project_id = ? AND line_id = ? AND chosen', [p.id, lineId]);
            const chosen = choose || !c;
            if (chosen) await connection.execute('UPDATE cycle1_takes SET chosen = FALSE WHERE project_id = ? AND line_id = ?', [p.id, lineId]);
            await connection.execute('INSERT INTO cycle1_takes (id, project_id, workspace_id, line_id, line_text, text_hash, storage_key, duration_ms, chosen, source, source_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [id, p.id, p.workspace_id, lineId, String(text || '').trim(), textHash(text), key, Math.round(seconds * 1000), chosen, source, sourceId]);
            await connection.commit();
        } catch (error) { await connection.rollback(); await fs.unlink(location(key)).catch(() => {}); throw error; }
        finally { connection.release(); }
        // Only the event is logged (which line, how long): the recording itself stays on the ECS server.
        const entry = { area: 'recordings', action: 'recorded', target: lineId, label: String(text || '').trim(), version: p.current_version,
            note: `${seconds.toFixed(1)} s${source === 'ecs' ? '' : ' · from the Recording Space'}` };
        if (contextId) await activityFor(db).record({ workspaceId: p.workspace_id, contextId, actorId: actor, ...entry });
        else await activityFor(db).forProject(p.id, p.workspace_id, entry);
        return id;
    }
    // Every line of the version in use with its takes: recorded (a chosen take for the current text), out of date
    // (the chosen take was recorded for different words) or missing.
    async function overview(p, outputs) {
        if (!p.current_version) return { lines: [], recorded: 0, total: 0, outputs };
        const current = await version(p), lines = linesOf(current.script);
        await importRecordingSpace(p, lines);
        const names = new Map(current.script.cast.map(s => [s.id, s.name]));
        const [takes] = await db.execute('SELECT id, line_id, line_text, text_hash, duration_ms, chosen, source, created_at FROM cycle1_takes WHERE project_id = ? ORDER BY created_at DESC, id DESC', [p.id]);
        const rows = lines.map(line => {
            const own = takes.filter(t => t.line_id === line.id).map(t => ({ id: t.id, durationMs: t.duration_ms, chosen: !!t.chosen, outdated: t.text_hash !== textHash(line.text),
                recordedText: t.line_text, source: t.source, createdAt: t.created_at }));
            const chosen = own.find(t => t.chosen);
            return { lineId: line.id, speaker: names.get(line.speakerId) || '', text: line.text, status: !chosen ? 'missing' : chosen.outdated ? 'outdated' : 'recorded', takes: own };
        });
        return { version: p.current_version, approved: p.reviewed_version === p.current_version, lines: rows, recorded: rows.filter(r => r.status === 'recorded').length, total: rows.length, outputs };
    }
    const lineOf = async (p, lineId) => {
        if (!LINE_ID.test(lineId || '')) problem(404, 'Line not found.');
        const line = linesOf((await version(p)).script).find(l => l.id === lineId);
        if (!line) problem(404, 'That line is not in the version you are using.');
        return line;
    };
    const takeOf = async (p, takeId) => {
        if (!TAKE_ID.test(takeId || '')) problem(404, 'Take not found.');
        const [rows] = await db.execute('SELECT * FROM cycle1_takes WHERE id = ? AND project_id = ?', [takeId, p.id]);
        if (!rows.length) problem(404, 'Take not found.');
        return rows[0];
    };
    const base = '/api/cycle1/projects/:projectId/takes';
    app.use(base, (req, res, next) => ensure().then(() => next(), () => res.status(503).json({ error: 'Recording is not available right now. Please try again.' })));
    app.get(base, route(async (req, res) => {
        const p = await project(req), outputs = await outputsFor(p);
        res.json(await overview(p, outputs));
    }));
    // Recording needs the skit approved: its lines can still change during review.
    app.post(`${base}/line/:lineId`, recordingContext, ...(protection?.take || []), parseUpload, route(async (req, res) => {
        const p = await project(req); await needRecording(p);
        if (Number(req.body?.version) !== p.current_version) problem(409, 'This skit has changed. Reopen it before recording.');
        if (p.reviewed_version !== p.current_version) problem(409, 'Approve the skit before recording your lines.');
        const line = await lineOf(p, req.params.lineId);
        if (!req.file?.buffer?.length) problem(400, 'No recording was received. Try again.');
        const id = await store(p, line.id, line.text, req.file.buffer, { actor: req.workspaceUser, contextId: req.recordingContext });
        res.status(201).json({ take: id, ...(await overview(p, await outputsFor(p))) });
    }));
    app.post(`${base}/:takeId/choose`, recordingContext, route(async (req, res) => {
        const p = await project(req); await needRecording(p);
        const take = await takeOf(p, req.params.takeId);
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            await connection.execute('UPDATE cycle1_takes SET chosen = (id = ?) WHERE project_id = ? AND line_id = ?', [take.id, p.id, take.line_id]);
            await connection.commit();
        } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
        if (!take.chosen) await activityFor(db).fromRequest(req, { area: 'recordings', action: 'take-chosen', target: take.line_id, label: take.line_text, note: `${(take.duration_ms / 1000).toFixed(1)} s`, version: p.current_version });
        res.json(await overview(p, await outputsFor(p)));
    }));
    // Deleting the chosen take chooses the newest one left for that line.
    app.delete(`${base}/:takeId`, recordingContext, route(async (req, res) => {
        const p = await project(req); await needRecording(p);
        const take = await takeOf(p, req.params.takeId);
        await db.execute('DELETE FROM cycle1_takes WHERE id = ? AND project_id = ?', [take.id, p.id]);
        if (take.chosen) await db.execute('UPDATE cycle1_takes SET chosen = TRUE WHERE project_id = ? AND line_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', [p.id, take.line_id]);
        await fs.unlink(location(take.storage_key)).catch(() => {});
        await activityFor(db).fromRequest(req, { area: 'recordings', action: 'take-deleted', target: take.line_id, label: take.line_text, note: `${(take.duration_ms / 1000).toFixed(1)} s`, version: p.current_version });
        res.json(await overview(p, await outputsFor(p)));
    }));
    app.get(`${base}/:takeId/audio`, route(async (req, res) => {
        const p = await project(req); await needRecording(p);
        const take = await takeOf(p, req.params.takeId);
        res.set('X-Content-Type-Options', 'nosniff'); res.type('audio/wav');
        res.set('Content-Disposition', `inline; filename="take-${take.line_id}.wav"`);
        res.sendFile(location(take.storage_key));
    }));
    // For clearing a skit: the files of its takes (the rows go with the skit).
    async function filesOf(projectId) {
        await ensure();
        const [rows] = await db.execute('SELECT storage_key FROM cycle1_takes WHERE project_id = ?', [projectId]);
        return rows.map(row => location(row.storage_key));
    }
    // For the MP4: the chosen, up-to-date take of each line, as { id, file }.
    async function chosenTakes(p) {
        const data = await overview(p, await outputsFor(p));
        return new Map(data.lines.filter(l => l.status === 'recorded').map(l => { const take = l.takes.find(t => t.chosen); return [l.lineId, { id: take.id, file: location(`take-${take.id}.wav`) }]; }));
    }
    return { ensure, filesOf, chosenTakes, overview, takeFile: id => location(`take-${id}.wav`) };
}

module.exports = { installTakes, SCHEMA, MAX_SECONDS, MAX_TAKES, textHash };

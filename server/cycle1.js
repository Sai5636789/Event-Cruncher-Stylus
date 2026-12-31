const fs = require('node:fs/promises');
const { activityFor } = require('./activityLog');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const mammoth = require('mammoth');
const { PDFParse } = require('pdf-parse');
const { assertDocumentLimits } = require('./archiveLimits');
const { recordingContext } = require('./recordingContext');
const { requireAllFaces } = require('./facesLock');
const { FACES, hash, validateGenerated, linesOf, recordingDraft, reviseScript, engineMessages, scriptDifference } = require('./cycle1Model');
const { editSlide, scriptChanges } = require('./cycle1Edits');
const { outputsOf } = require('./ecsRule/settings');
const { installTakes } = require('./cycle1Takes');
const { installVideo, VOICES } = require('./cycle1Video');
const { createEngine1, ttsConfig, synthesize } = require('./cycle1Providers');
const { voiceQueue } = require('./voiceQueue');
const media = require('./cycle1Media');
const stage = require('./cycle1Stage');
const { createImageEngine, imageJobs, fitPicture } = require('./cycle1Visuals');
const SCHEMA = [
...require('./worksheetTabs').SCHEMA,
`CREATE TABLE IF NOT EXISTS recording_tab_drafts (workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, data JSON NOT NULL, revision INT NOT NULL DEFAULT 0, PRIMARY KEY(workspace_id, context_id), FOREIGN KEY(workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS recording_tab_previews (workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, snapshot JSON NOT NULL, PRIMARY KEY(workspace_id, context_id), FOREIGN KEY(workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS cycle1_projects (id CHAR(36) PRIMARY KEY, workspace_id INT NOT NULL, title VARCHAR(160) NOT NULL DEFAULT 'Cycle 1 draft', current_version INT NOT NULL DEFAULT 0, reviewed_version INT NULL, busy_token CHAR(36) NULL, busy_until DATETIME NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, INDEX(workspace_id, updated_at), FOREIGN KEY(workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS cycle1_versions (project_id CHAR(36) NOT NULL, version INT NOT NULL, script JSON NOT NULL, inputs JSON NOT NULL, editor_id INT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(project_id, version), FOREIGN KEY(project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS cycle1_tabs (workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, project_id CHAR(36) NOT NULL, recording_version INT NULL, PRIMARY KEY(workspace_id, context_id), FOREIGN KEY(workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE, FOREIGN KEY(project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS cycle1_operations (workspace_id INT NOT NULL, request_id CHAR(36) NOT NULL, project_id CHAR(36) NOT NULL, state VARCHAR(16) NOT NULL, result_version INT NULL, PRIMARY KEY(workspace_id, request_id), FOREIGN KEY(workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE, FOREIGN KEY(project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS cycle1_assets (id CHAR(36) PRIMARY KEY, project_id CHAR(36) NOT NULL, version INT NOT NULL, kind VARCHAR(16) NOT NULL, line_id VARCHAR(80) NULL, source_hash CHAR(64) NOT NULL, voice VARCHAR(128) NULL, provider VARCHAR(128) NULL, status VARCHAR(16) NOT NULL, storage_key VARCHAR(100) NULL, metadata JSON NULL, error VARCHAR(400) NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX(project_id, kind, line_id, source_hash), FOREIGN KEY(project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE) ENGINE=InnoDB`,
// The running log of step 3: who did what to the skit, one row per changed field (Spin, approval, Review-draft edits, slide edits, going back).
`CREATE TABLE IF NOT EXISTS cycle1_log (id BIGINT AUTO_INCREMENT PRIMARY KEY, project_id CHAR(36) NOT NULL, version INT NOT NULL, editor_id INT NOT NULL, action VARCHAR(16) NOT NULL, slide_key VARCHAR(80) NULL, slide_label VARCHAR(160) NULL, field VARCHAR(40) NULL, before_text TEXT NULL, after_text TEXT NULL, note VARCHAR(500) NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX(project_id, id), FOREIGN KEY(project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE) ENGINE=InnoDB`,
];
const { topicStems, offTopicFaces, notGermanFaces } = require('./topicMatch');
const { languageOf } = require('./projectSettings');
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const VOICE_WAIT_MS = 20000;   // how long a draft-voice request waits in the voice line before it answers with its place
const NO_COURSE_SPIN = 'Choose your course (top right) before the Spin.';
function problem(status, message) { const error = new Error(message); error.status = status; throw error; }
function installCycle1(app, db, authenticate, loadSettings, protection, options = {}) {
    const env = options.env || process.env, engine = options.engine || createEngine1(env), speak = options.synthesize || ((text, signal) => synthesize(text, env, signal));
    const voices = options.voiceQueue || voiceQueue;   // the voice service's line, shared with the Recording Space
    const voiceWaitMs = options.voiceWaitMs ?? VOICE_WAIT_MS;
    const imageEngine = options.imageEngine !== undefined ? options.imageEngine : createImageEngine(env);
    const root = path.resolve(options.storageRoot || env.ECS_CYCLE1_STORAGE || path.join(__dirname, 'data/cycle1'));
    let ready;
    const audioStops = new Map();   // the draft voice line being made for each draft, so Stop can cancel it
    const ensure = () => ready || (ready = (async () => {
        for (const sql of SCHEMA) await db.query(sql);
        // Each version remembers whether it was approved, so going back to it brings back its approval (or not).
        const [hasApproved] = await db.query("SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cycle1_versions' AND COLUMN_NAME = 'approved'");
        if (!hasApproved.length) {
            await db.query('ALTER TABLE cycle1_versions ADD COLUMN approved BOOLEAN NOT NULL DEFAULT FALSE');
            // Known approvals: the approved version in use, and every version the log shows approved, edited in the
            // PowerPoint window (edits stay approved) or gone back to (going back was only possible from an approved skit).
            await db.query(`UPDATE cycle1_versions v SET approved = TRUE WHERE EXISTS (SELECT 1 FROM cycle1_projects p WHERE p.id = v.project_id AND p.reviewed_version = v.version)
                OR EXISTS (SELECT 1 FROM cycle1_log l WHERE l.project_id = v.project_id AND l.version = v.version AND l.action IN ('approve', 'edit', 'revert'))`);
        }
        await fs.mkdir(root, { recursive: true });
        // Nothing can still be running from before this server started (there is one server process), so a lock or a
        // half-made file left by a restart or crash is cleared: the draft is usable at once and the file can be made again.
        await db.query('UPDATE cycle1_projects SET busy_token = NULL, busy_until = NULL WHERE busy_token IS NOT NULL');
        // A draft voice is only ever made on request, so a half-made one is simply dropped (it can be asked for again).
        await db.query("DELETE FROM cycle1_assets WHERE status = 'generating' AND kind = 'audio'");
        await db.query("UPDATE cycle1_assets SET status = 'failed', error = 'The server restarted while this was being made. Try again.' WHERE status = 'generating'");
        await db.query("UPDATE cycle1_assets SET error = 'This step failed. Try again.' WHERE status = 'failed' AND error IS NULL");
        // A Spin that saved nothing leaves no empty skit behind.
        await db.query('DELETE FROM cycle1_projects WHERE current_version = 0 AND busy_token IS NULL');
    })().catch(error => { ready = null; throw error; }));
    const location = key => { if (!/^[a-f0-9-]{36}\.(wav|pptx|mp4|png|jpg)$/.test(key || '')) problem(500, 'Invalid stored asset.'); return path.join(root, key); };
    const route = handler => async (req, res) => { try { await handler(req, res); } catch (error) { console.error('Cycle 1:', error.code || error.name); if (!res.headersSent) res.status(error.status || 503).json({ error: error.status ? error.message : 'Cycle 1 could not finish this step. Your last valid saved draft is unchanged. Please retry.', ...(error.retryable === false ? { retryable: false } : {}), ...(['OUTPUT_OFF', 'FACES_EMPTY', 'FACES_LOCKED', 'ROOMS_EMPTY', 'NO_COURSE'].includes(error.code) ? { code: error.code } : {}), ...(Array.isArray(error.missing) ? { missing: error.missing } : {}) }); } };
    app.use('/api/cycle1', authenticate, (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        // Media elements cannot attach the tab header; the cookie still authenticates them.
        if (req.method === 'GET' && /^\/api\/cycle1\/projects\/[^/]+\/(?:assets\/[^/]+|takes\/[^/]+\/audio)$/.test(req.originalUrl.split('?')[0]) && !req.headers['x-ecs-recording-context']) req.headers['x-ecs-recording-context'] = req.query.tab;
        recordingContext(req, res, next);
    }, async (req, res, next) => { try { await ensure(); next(); } catch { res.status(503).json({ error: 'Could not open Cycle 1 storage.' }); } });
    async function project(req, id = req.params.projectId, explicitRecordingTransfer = false) {
        if (!UUID.test(id || '')) problem(404, 'Draft not found.');
        const [rows] = await db.execute('SELECT * FROM cycle1_projects WHERE id = ? AND workspace_id = ?', [id, req.workspaceUser]);
        if (!rows.length) problem(404, 'Draft not found in your workspace.');
        if (!explicitRecordingTransfer) {
            const [links] = await db.execute('SELECT project_id FROM cycle1_tabs WHERE workspace_id = ? AND context_id = ? AND project_id = ?', [req.workspaceUser, req.recordingContext, id]);
            if (!links.length) problem(404, 'Draft not found in this tab.');
        }
        return rows[0];
    }
    async function version(p, number = p.current_version) {
        const [rows] = await db.execute('SELECT script, inputs, editor_id, created_at FROM cycle1_versions WHERE project_id = ? AND version = ?', [p.id, number]);
        if (!rows.length) problem(404, 'Script version not found.'); return { ...rows[0], script: parse(rows[0].script), inputs: parse(rows[0].inputs) };
    }
    function voiceFor() { return ttsConfig(env).voice; }
    const audioHash = (line, voice) => { const config = ttsConfig(env); return hash(JSON.stringify([line.text, 'chatterbox', config.model, config.language, voice, config.settings])); };
    // What students of this draft's course may make (Under the Hood → Student outputs). A draft without a course: the defaults.
    async function outputsFor(p) {
        if (!options.assignmentFor) return outputsOf();
        const [tabs] = await db.execute('SELECT context_id FROM cycle1_tabs WHERE project_id = ? AND workspace_id = ? LIMIT 1', [p.id, p.workspace_id]);
        return tabs.length ? outputsOf((await options.assignmentFor(p.workspace_id, tabs[0].context_id)).settings) : outputsOf();
    }
    const OUTPUT_OFF = { recording: 'Your instructor has turned off recording for this course.', pptx: 'Your instructor has turned off the PowerPoint for this course.', mp4: 'Your instructor has turned off the MP4 video for this course.' };
    const NARRATIVE = 'This course makes a narrative with pictures, so there is no PowerPoint or MP4.';
    async function needOutput(p, kind) {
        const outputs = await outputsFor(p);
        if (outputs[kind]) return;
        const error = new Error(outputs.type !== 2 && kind !== 'recording' ? NARRATIVE : OUTPUT_OFF[kind]); error.status = 403; error.code = 'OUTPUT_OFF'; throw error;
    }
    async function summary(p) {
        const config = ttsConfig(env), outputs = await outputsFor(p);
        if (!p.current_version) return { project: { id: p.id, title: p.title, version: 0, busy: !!p.busy_token && new Date(p.busy_until) > new Date() }, outputs, script: null, audio: [], exports: [], tts: { configured: config.configured, engine: config.engine } };
        // The first version of this draft, for "Original:" in Review draft; if it was deleted, the current one stands in.
        const current = await version(p), original = await version(p, current.inputs.originalVersion || 1).catch(() => current);
        const [assets] = await db.execute('SELECT id, version, kind, line_id, source_hash, voice, provider, status, storage_key, error, created_at FROM cycle1_assets WHERE project_id = ? ORDER BY created_at DESC, id DESC', [p.id]);
        const deck = deckState(p, current, assets);
        return { project: { id: p.id, title: p.title, version: p.current_version, reviewedVersion: p.reviewed_version, busy: !!p.busy_token && new Date(p.busy_until) > new Date() }, outputs, script: current.script, original: original.script, editorId: current.editor_id, editedAt: current.created_at,
            audio: linesOf(current.script).map(line => { const voice = voiceFor(current.script, line), sourceHash = audioHash(line, voice); const matches = assets.filter(a => a.kind === 'audio' && a.line_id === line.id && a.source_hash === sourceHash); const found = matches.find(a => a.status === 'ready') || matches[0]; return { lineId: line.id, voice, status: found?.status || 'missing', assetId: found?.status === 'ready' ? found.id : null, error: found?.error || null }; }),
            exports: assets.filter(a => (a.kind === 'pptx' || a.kind === 'mp4') && outputs[a.kind]).map(({ storage_key, ...a }) => a), build: deck.view, tts: { configured: config.configured, engine: config.engine } };
    }
    async function acquire(p) {
        const token = randomUUID();
        const [result] = await db.execute('UPDATE cycle1_projects SET busy_token = ?, busy_until = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE) WHERE id = ? AND current_version = ? AND (busy_token IS NULL OR busy_until <= UTC_TIMESTAMP())', [token, p.id, p.current_version]);
        if (!result.affectedRows) problem(409, 'Another step is running for this draft. Wait for it to finish, then reopen the draft.'); return token;
    }
    async function release(id, token) { await db.execute('UPDATE cycle1_projects SET busy_token = NULL, busy_until = NULL WHERE id = ? AND busy_token = ?', [id, token]); }
    // `log` ({ action, rows, note, approved }) is written in the same transaction as the version, so no saved change is
    // ever missing from the running log. `approved` keeps the new version approved (an edit made in the PowerPoint window).
    async function writeLog(executor, p, version, actor, { action, rows = [{}], note = '' }) {
        for (const row of rows) await executor.execute('INSERT INTO cycle1_log (project_id, version, editor_id, action, slide_key, slide_label, field, before_text, after_text, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [p.id, version, actor, action, row.slideKey ?? null, row.label ?? null, row.field ?? null, row.before ?? null, row.after ?? null, note || null]);
    }
    // Version numbers only go up and are never used twice, even after going back to an earlier version or deleting one
    // (a deleted number stays in the log), so every log entry keeps pointing at the version it was about.
    async function nextVersion(executor, projectId) {
        const [[row]] = await executor.execute('SELECT GREATEST((SELECT COALESCE(MAX(version), 0) FROM cycle1_versions WHERE project_id = ?), (SELECT COALESCE(MAX(version), 0) FROM cycle1_log WHERE project_id = ?)) + 1 AS next', [projectId, projectId]);
        return Number(row.next);
    }
    async function storeVersion(p, script, inputs, actor, token, requestKey, log) {
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const [rows] = await connection.execute('SELECT current_version, busy_token FROM cycle1_projects WHERE id = ? FOR UPDATE', [p.id]);
            if (rows[0]?.busy_token !== token || rows[0].current_version !== p.current_version) problem(409, 'The draft changed. Reopen it before saving.');
            const next = await nextVersion(connection, p.id);
            await connection.execute('INSERT INTO cycle1_versions (project_id, version, script, inputs, editor_id, approved) VALUES (?, ?, ?, ?, ?, ?)', [p.id, next, JSON.stringify(script), JSON.stringify(inputs), actor, !!log?.approved]);
            await connection.execute('UPDATE cycle1_projects SET current_version = ?, title = ?, reviewed_version = ? WHERE id = ?', [next, script.title, log?.approved ? next : null, p.id]);
            if (log) await writeLog(connection, p, next, actor, log);
            if (requestKey) await connection.execute("UPDATE cycle1_operations SET state = 'complete', result_version = ? WHERE workspace_id = ? AND request_id = ?", [next, actor, requestKey]);
            await connection.commit(); p.current_version = next; p.title = script.title; p.reviewed_version = log?.approved ? next : null;
        } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
    }
    // A change that only moves who walks in is saved into the version in use (no new version), and is logged at it.
    async function updateVersion(p, script, actor, token, log) {
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const [rows] = await connection.execute('SELECT current_version, busy_token FROM cycle1_projects WHERE id = ? FOR UPDATE', [p.id]);
            if (rows[0]?.busy_token !== token || rows[0].current_version !== p.current_version) problem(409, 'The draft changed. Reopen it before saving.');
            await connection.execute('UPDATE cycle1_versions SET script = ? WHERE project_id = ? AND version = ?', [JSON.stringify(script), p.id, p.current_version]);
            await writeLog(connection, p, p.current_version, actor, log);
            await connection.commit();
        } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
    }
    // The files of one version that no saved version uses any more (each is shared with every version that looks the same).
    async function unusedAssets(p, number, { without = false } = {}) {
        const [saved] = await db.execute('SELECT version, script, inputs FROM cycle1_versions WHERE project_id = ?' + (without ? ' AND version <> ?' : ''), without ? [p.id, number] : [p.id]);
        const [assets] = await db.execute('SELECT id, version, kind, line_id, source_hash, voice, status, storage_key FROM cycle1_assets WHERE project_id = ?', [p.id]);
        const keep = new Set(), keepFiles = new Set();
        for (const row of saved) {
            const other = { script: parse(row.script), inputs: parse(row.inputs) };
            for (const h of deckState({ ...p, current_version: row.version }, other, assets).hashes) keep.add(h);
            for (const ref of other.inputs.imageRefs || []) keepFiles.add(ref.storageKey);
        }
        return { gone: assets.filter(a => a.version === number && a.status !== 'generating' && !keep.has(a.source_hash)), keepFiles };
    }
    async function syncLinkedRecordings(p, script) {
        const [tabs] = await db.execute('SELECT context_id FROM cycle1_tabs WHERE project_id = ? AND workspace_id = ? AND recording_version IS NOT NULL AND recording_version <> ?', [p.id, p.workspace_id, p.current_version]);
        for (const tab of tabs) {
            const [drafts] = await db.execute('SELECT data FROM recording_tab_drafts WHERE workspace_id = ? AND context_id = ?', [p.workspace_id, tab.context_id]);
            const data = recordingDraft(script, 'cycle1_' + p.id, drafts[0] ? parse(drafts[0].data) : {});
            const patch = { scriptId: data.scriptId, scriptText: data.scriptText, speechActs: data.speechActs, scriptDraftLines: data.scriptDraftLines };
            await db.execute('UPDATE recording_tab_drafts SET data = JSON_MERGE_PATCH(data, CAST(? AS JSON)), revision = revision + 1 WHERE workspace_id = ? AND context_id = ?', [JSON.stringify(patch), p.workspace_id, tab.context_id]);
            await db.execute('UPDATE cycle1_tabs SET recording_version = ? WHERE workspace_id = ? AND context_id = ?', [p.current_version, p.workspace_id, tab.context_id]);
        }
    }
    // The draft voice of one dialogue line (Chatterbox, on this server), unless it is already made. The caller holds the lock.
    // One draft voice. It waits its turn in the voice service's line (shared by everyone, see voiceQueue.js): with waitMs it
    // gives up waiting after that long (QueueWait, with the place in line, which is kept for a while).
    async function makeDraftVoice(p, line, signal, { waitMs } = {}) {
        const voice = voiceFor(), sourceHash = audioHash(line, voice);
        const [previous] = await db.execute("SELECT id FROM cycle1_assets WHERE project_id = ? AND kind = 'audio' AND line_id = ? AND source_hash = ? AND status = 'ready' LIMIT 1", [p.id, line.id, sourceHash]);
        if (previous.length) return;
        const release = await voices.acquire(`draft:${p.workspace_id}`, { signal, waitMs });
        try {
            const id = await putAsset(p, 'audio', sourceHash, { lineId: line.id, voice, metadata: { text: line.text } }), key = id + '.wav';
            try { await fs.writeFile(location(key), await speak(line.text, signal)); await media.duration(location(key)); await finishAsset(id, key); }
            catch (error) {
                // A stopped voice is not a failure: nothing was made, and the line can be voiced again later.
                if (signal?.aborted) { await db.execute('DELETE FROM cycle1_assets WHERE id = ? AND project_id = ?', [id, p.id]); await fs.unlink(location(key)).catch(() => {}); }
                else await failAsset(id);
                throw error;
            }
        } finally { release(); }
    }
    async function putAsset(p, kind, sourceHash, extra = {}) {
        const id = randomUUID();
        await db.execute('INSERT INTO cycle1_assets (id, project_id, version, kind, line_id, source_hash, voice, provider, status, metadata) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [id, p.id, p.current_version, kind, extra.lineId || null, sourceHash, extra.voice || null, extra.provider || (kind === 'audio' ? 'chatterbox' : 'backend'), 'generating', JSON.stringify(extra.metadata || {})]); return id;
    }
    async function finishAsset(id, key) { await db.execute("UPDATE cycle1_assets SET status = 'ready', storage_key = ?, error = NULL WHERE id = ?", [key, id]); }
    async function failAsset(id) { await db.execute("UPDATE cycle1_assets SET status = 'failed', error = 'This step failed. Retry from the saved script.' WHERE id = ?", [id]); }

    // ---------- The skit deck: slides with speech panels, avatars and thought bubbles (see cycle1Stage) ----------
    // Everything is cached by what it is made from, so an unchanged slide, picture or clip is never made twice.
    const IMAGE_FIT = 'fit-3';     // change when fitPicture changes, so saved pictures are made again
    const imageHash = job => hash(JSON.stringify(['image', job.role, job.prompt, imageEngine?.model || '', IMAGE_FIT]));
    // How far (a share of the slide's width) the walkers start to the left, as in the PowerPoint and the MP4.
    const walkDistance = slide => { const L = stage.layout(slide), right = Math.max(...L.actors.filter(a => slide.entering.includes(a.id)).map(a => a.right)); return Number(((right + 20) / stage.WIDTH).toFixed(4)); };
    function deckState(p, current, assets, retry = false) {
        const script = current.script, slides = stage.plan(script), voice = voiceFor(), config = ttsConfig(env);
        const jobs = imageEngine ? imageJobs(script).map(job => ({ ...job, hash: imageHash(job) })) : [];
        const byOwner = new Map(jobs.map(job => [job.owner, job]));
        const latest = (kind, sourceHash, lineId) => { const rows = assets.filter(a => a.kind === kind && a.source_hash === sourceHash && (lineId === undefined || a.line_id === lineId)); return rows.find(a => a.status === 'ready') || rows[0] || null; };
        const image = owner => { const job = byOwner.get(owner); return job ? latest('image', job.hash) : null; };
        const studentImage = sceneId => { const scene = script.scenes.find(s => s.id === sceneId); const ref = scene?.imageIds?.[0] && (current.inputs.imageRefs || []).find(r => r.id === scene.imageIds[0]); return ref?.storageKey || null; };
        const ownersOf = slide => slide.kind === 'title' ? slide.stage.map(id => 'speaker:' + id) : [slide.backdrop, ...slide.stage.map(id => 'speaker:' + id), ...(slide.kind === 'line' && slide.hasPicture ? ['line:' + slide.lineId] : [])];
        const used = owner => { const a = image(owner); if (a?.status === 'ready') return a.id; const student = owner.startsWith('scene:') && studentImage(owner.slice(6)); return student ? 'student:' + student : 'drawn'; };
        const rows = slides.map(slide => {
            const text = stage.spokenText(slide), audioKey = text ? audioHash({ text }, voice) : null, scene = script.scenes.find(s => s.id === slide.sceneId);
            const cast = script.cast.filter(s => slide.stage.includes(s.id)).map(s => [s.id, s.name, s.gender || '', s.look || '']);
            const pictureHash = hash(JSON.stringify([stage.RENDER, slide, cast, scene ? [scene.background || '', scene.setting] : null, ownersOf(slide).map(used)]));
            // A slide where characters walk in also gets the scene without them and a picture of only them, so the
            // PowerPoint window can show them walking in.
            const walkHash = slide.entering.length ? hash(JSON.stringify(['walk', pictureHash])) : null;
            const walk = walkHash ? { frame: latest('walk-frame', walkHash, slide.key), sprite: latest('walk-sprite', walkHash, slide.key) } : null;
            return { slide, text, audioKey, audio: text ? latest('audio', audioKey, slide.key) : null, owners: ownersOf(slide), pictureHash, picture: latest('slide', pictureHash, slide.key), walkHash, walk };
        });
        const pictures = [...new Set(rows.flatMap(r => r.owners.map(used)))].sort();
        // The slides themselves are part of it, since a change to who walks in is saved into the same version.
        const slideHashes = rows.map(r => r.pictureHash);
        const pptxHash = hash(JSON.stringify(['deck', p.current_version, stage.RENDER, pictures, slideHashes]));
        const pptx = latest('pptx', pptxHash), ready = a => a?.status === 'ready';
        const linesWithoutAudio = rows.filter(r => r.slide.kind === 'line' && !ready(r.audio)).length;
        // The next thing to make once the skit is approved: every slide, in order, with its pictures, then the PowerPoint
        // (it has no voice). The draft voices and the MP4 are not part of the build for now.
        const fresh = a => !a || (retry && a.status === 'failed');
        function next() {
            for (const row of rows) {
                for (const owner of row.owners) { const job = byOwner.get(owner); if (job && fresh(image(owner))) return { type: 'image', job }; }
                if (!ready(row.picture)) return { type: 'picture', row };
                if (row.walk && !(ready(row.walk.frame) && ready(row.walk.sprite))) return { type: 'walk', row };
            }
            if (!ready(pptx)) return { type: 'pptx' };
            return null;
        }
        const art = stage.createArt(script, async owner => {
            const a = image(owner); if (ready(a)) return fs.readFile(location(a.storage_key));
            const student = owner.startsWith('scene:') && studentImage(owner.slice(6));
            return student ? fitPicture(await fs.readFile(location(student)), 'wide') : null;
        });
        const view = { total: rows.length, ready: rows.filter(r => ready(r.picture)).length,
            slides: rows.map(r => ({ key: r.slide.key, kind: r.slide.kind, lineId: r.slide.lineId || null, picture: ready(r.picture) ? r.picture.id : null, audio: ready(r.audio) ? r.audio.id : null, speaks: !!r.text, chars: r.text.length, walkIn: r.slide.entering.length > 0,
                walk: r.walk && ready(r.walk.frame) && ready(r.walk.sprite) ? { frame: r.walk.frame.id, sprite: r.walk.sprite.id, from: walkDistance(r.slide) } : null })),
            images: { configured: !!imageEngine, pending: jobs.filter(j => !image(j.owner)).length, failed: jobs.filter(j => image(j.owner)?.status === 'failed').length },
            speech: config.configured, linesWithoutAudio, pptx: ready(pptx) ? pptx.id : null, done: !next() };
        // Everything this version's deck is made from, so deleting another version keeps it.
        const hashes = new Set([...jobs.map(job => job.hash), ...rows.map(r => r.pictureHash), ...rows.map(r => r.walkHash).filter(Boolean), ...rows.map(r => r.audioKey).filter(Boolean), pptxHash]);
        return { rows, view, next, art, pptxHash, script, hashes };
    }
    async function loadDeck(p, current, retry) {
        const [assets] = await db.execute('SELECT id, version, kind, line_id, source_hash, voice, status, storage_key FROM cycle1_assets WHERE project_id = ? ORDER BY created_at DESC, id DESC', [p.id]);
        return deckState(p, current, assets, retry);
    }
    async function makePptx(p, deck) {
        const id = await putAsset(p, 'pptx', deck.pptxHash, { metadata: { render: stage.RENDER } }), key = id + '.pptx';
        try { await stage.exportPptx(deck.script, p.current_version, location(key), deck.art); await finishAsset(id, key); }
        catch (error) { await failAsset(id); throw error; }
        await activityFor(db).forProject(p.id, p.workspace_id, { area: 'files', action: 'pptx', label: deck.script?.title || null, version: p.current_version });
    }
    // One step of the deck. Pictures from the image service and draft voices can fail without stopping the deck:
    // the slide then uses a drawn picture, or no voice, and "retry" tries them again.
    async function deckStep(p, deck, action, signal) {
        if (action.type === 'image') {
            const id = await putAsset(p, 'image', action.job.hash, { provider: imageEngine.model, metadata: { role: action.job.role, owner: action.job.owner } });
            try { const key = id + (action.job.shape === 'wide' ? '.jpg' : '.png'); await fs.writeFile(location(key), await imageEngine.generate(action.job, signal)); await finishAsset(id, key); }
            catch (error) { console.error('Cycle 1 image:', error.message); await failAsset(id); }
        } else if (action.type === 'picture') {
            const id = await putAsset(p, 'slide', action.row.pictureHash, { lineId: action.row.slide.key }), key = id + '.jpg';
            try { await fs.writeFile(location(key), await stage.slidePicture(action.row.slide, deck.script, deck.art)); await finishAsset(id, key); }
            catch (error) { await failAsset(id); throw error; }
        } else if (action.type === 'walk') {
            const { slide, walkHash, walk } = action.row;
            for (const [kind, options, extension] of [['walk-frame', { hide: slide.entering }, '.jpg'], ['walk-sprite', { only: slide.entering }, '.png']]) {
                if (walk[kind === 'walk-frame' ? 'frame' : 'sprite']?.status === 'ready') continue;
                const id = await putAsset(p, kind, walkHash, { lineId: slide.key }), key = id + extension;
                try { await fs.writeFile(location(key), await stage.slidePicture(slide, deck.script, deck.art, options)); await finishAsset(id, key); }
                catch (error) { await failAsset(id); throw error; }
            }
        } else if (action.type === 'pptx') await makePptx(p, deck);
    }
    async function collectInputs(req, p, settings) {
        const [answers] = await db.execute('SELECT face, answer, short_description, long_description FROM worksheet_tab_answers WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        const worksheets = Object.fromEntries(FACES.map(face => [face, answers.find(a => a.face === face)?.answer || '']));
        // Every face needs at least 5 words or an attached file (the skit and the narrative Spin both come through here).
        await requireAllFaces(db, req.workspaceUser, req.recordingContext);
        if (options.guardRooms) await options.guardRooms(req);   // Rule OFF: a filled room in every face (ecsRule/scube36)
        const required = FACES.filter(face => worksheets[face].trim());   // the German and topic checks read every face that has text
        const [preview] = await db.execute('SELECT snapshot FROM recording_tab_previews WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        const linkedRecording = preview[0] ? parse(preview[0].snapshot) : null;
        const [files] = await db.execute('SELECT id, file_name AS name, file_type AS mime, OCTET_LENGTH(file_data) AS size FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? ORDER BY id LIMIT 21', [req.workspaceUser, req.recordingContext]);
        if (files.length > 20) problem(413, 'Use at most 20 worksheet references for a spin.');
        // Corpus files are the instructor's saved references. Their content never goes to the student API.
        let corpus = [];
        // Only the reference files of this draft's course (its assignment); drafts with no course use the default library.
        const courseId = options.courseIdFor ? await options.courseIdFor(req.workspaceUser, req.recordingContext) : null;
        try { [corpus] = await db.query('SELECT id, name, mime, OCTET_LENGTH(data) AS size FROM ecs_corpus_files WHERE assignment_id <=> ? ORDER BY created_at, id LIMIT 21', [courseId]); }
        catch (e) {
            if (e.code === 'ER_BAD_FIELD_ERROR') [corpus] = await db.query('SELECT id, name, mime, OCTET_LENGTH(data) AS size FROM ecs_corpus_files ORDER BY created_at, id LIMIT 21');
            else if (e.code !== 'ER_NO_SUCH_TABLE') throw e;
        }
        if (corpus.length > 20) problem(413, 'Use at most 20 instructor reference files for Cycle 1.');
        const references = [...files.map(file => ({ ...file, student: true })), ...corpus];
        if (references.reduce((total, file) => total + Number(file.size), 0) > 25 * 1024 * 1024) problem(413, 'Selected references exceed 25 MiB. Reduce attachments before Spin.');
        let chars = 0; const attachments = [], images = [], imageRefs = []; const topicTexts = [];
        try {
            for (const file of references) {
                const [rows] = file.student
                    ? await db.execute('SELECT file_data AS data FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? AND id = ?', [req.workspaceUser, req.recordingContext, file.id])
                    : await db.execute('SELECT data FROM ecs_corpus_files WHERE id = ?', [file.id]);
                if (!rows.length) problem(409, 'A reference was removed during Spin. Check your references and try again.');
                const buffer = rows[0].data;
                assertDocumentLimits(buffer, file.name);
                if (['image/png', 'image/jpeg', 'image/webp'].includes(file.mime)) {
                    const png = await media.imagePng(buffer); images.push({ type: 'image_url', image_url: { url: 'data:image/png;base64,' + png.toString('base64') } });
                    if (file.student) { const key = randomUUID() + '.png'; await fs.writeFile(location(key), png); imageRefs.push({ id: file.id, storageKey: key }); }
                    attachments.push({ name: file.name, imageId: file.student ? file.id : null });
                } else if (file.mime === 'application/pdf' || file.mime?.includes('wordprocessingml') || /\.(txt|csv|docx|pdf)$/i.test(file.name)) {
                    let content;
                    if (file.mime === 'application/pdf' || /\.pdf$/i.test(file.name)) { const pdf = new PDFParse({ data: buffer }); try { content = (await pdf.getText()).text; } finally { await pdf.destroy(); } }
                    else if (/\.docx$/i.test(file.name)) content = (await mammoth.extractRawText({ buffer: buffer })).value;
                    else content = buffer.toString('utf8');
                    if (!file.student) topicTexts.push(content); chars += content.length; if (chars > 60000) problem(413, 'Reference text exceeds 60,000 characters. Shorten the references before Spin.'); attachments.push({ name: file.name, text: content });
                } else attachments.push({ name: file.name, note: 'Unsupported media: use a written transcript or description in the worksheet.' });
            }
            // Only a German course asks for German worksheets (an English course such as MEM3510 writes in English).
            const english = languageOf(settings) === 'German' ? notGermanFaces(worksheets, required) : [];
            if (english.length) problem(400, `Write these worksheets in German: ${english.join(', ')}.`);
            const offTopic = offTopicFaces(worksheets, topicStems({ sourceMaterial: settings.sourceMaterial, vocabulary: settings.vocabulary, texts: topicTexts }), required);
            if (offTopic.length) problem(400, `These worksheets do not seem related to the chapter material: ${offTopic.join(', ')}. Use the chapter's topics and words, then try Spin again.`);
            if (!Object.values(worksheets).some(v => v.trim()) && !settings.sourceMaterial.trim() && !linkedRecording?.lines?.length && !attachments.length) problem(400, 'Add worksheet answers or instructor source material before Spin.');
            const source = { worksheets, descriptions: answers.map(({face,short_description,long_description}) => ({face,short_description,long_description})), referenceDialogue: linkedRecording, instructorSource: settings.sourceMaterial, attachments };
            return { worksheets, source, imageRefs, providerContent: [{ type: 'text', text: JSON.stringify(source) }, ...images] };
        } catch (error) {
            await Promise.all(imageRefs.map(ref => fs.rm(location(ref.storageKey), { force: true }).catch(() => {})));
            throw error;
        }
    }
    // Clear every saved skit draft for this account (worksheets are not touched).
    app.delete('/api/cycle1/projects', route(async (req, res) => {
        const [links] = await db.execute('SELECT project_id FROM cycle1_tabs WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        if (!links.length) return res.json({ cleared: 0 });
        const p = await project(req, links[0].project_id);
        const token = await acquire(p);
        try {
            const [assets] = await db.execute('SELECT storage_key FROM cycle1_assets WHERE project_id = ? AND storage_key IS NOT NULL', [p.id]);
            const [versions] = await db.execute("SELECT JSON_EXTRACT(inputs, '$.imageRefs') AS refs FROM cycle1_versions WHERE project_id = ?", [p.id]);
            const keys = new Set(assets.map(asset => asset.storage_key));
            for (const row of versions) for (const ref of parse(row.refs) || []) keys.add(ref.storageKey);
            const takeFiles = await takes.filesOf(p.id);   // the student's own recordings go with the skit
            const [result] = await db.execute('DELETE FROM cycle1_projects WHERE id = ? AND workspace_id = ? AND busy_token = ?', [p.id, req.workspaceUser, token]);
            if (!result.affectedRows) problem(409, 'The skit changed before it could be cleared.');
            for (const key of keys) await fs.unlink(location(key)).catch(() => {});
            for (const file of takeFiles) await fs.unlink(file).catch(() => {});
            // The skit's own log goes with it; this entry stays in the draft's full log, so the history shows it was cleared.
            await activityFor(db).fromRequest(req, { area: 'draft', action: 'cleared', label: p.title || null, before: `${p.current_version} version${p.current_version === 1 ? '' : 's'}`, note: 'skit' });
            res.json({ cleared: 1 });
        } finally { await release(p.id, token); }
    }));
    app.get('/api/cycle1/current', recordingContext, route(async (req, res) => {
        const [rows] = await db.execute('SELECT project_id FROM cycle1_tabs WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        // A draft with no skit yet still says what its course makes, so a narrative course opens its narrative workspace.
        const course = options.courseIdFor ? !!(await options.courseIdFor(req.workspaceUser, req.recordingContext)) : true;   // false: no Spin until a course is chosen
        res.json({ ...(rows.length ? await summary(await project(req, rows[0].project_id))
            : { project: null, outputs: options.assignmentFor ? outputsOf((await options.assignmentFor(req.workspaceUser, req.recordingContext)).settings) : outputsOf() }), course });
    }));
    app.get('/api/cycle1/projects/:projectId', route(async (req, res) => res.json(await summary(await project(req)))));
    app.post('/api/cycle1/spin', recordingContext, ...(protection?.ai || []), route(async (req, res) => {
        const key = req.body.requestId; if (!UUID.test(key || '')) problem(400, 'Spin needs a valid request ID.');
        // A draft with no course has no criteria or material to work from: no Spin (and no AI call) until the student chooses one.
        if (options.courseIdFor && !(await options.courseIdFor(req.workspaceUser, req.recordingContext))) {
            const error = new Error(NO_COURSE_SPIN); error.status = 409; error.code = 'NO_COURSE'; throw error;
        }
        // A narrative course has no skit: refuse before anything is stored or Engine 1 is asked (its Spin is /api/narrative/spin).
        if (options.assignmentFor && outputsOf((await options.assignmentFor(req.workspaceUser, req.recordingContext)).settings).type !== 2) {
            const error = new Error('This course makes a narrative, not a skit. Use the narrative Spin.'); error.status = 403; error.code = 'OUTPUT_OFF'; throw error;
        }
        const [prior] = await db.execute('SELECT * FROM cycle1_operations WHERE workspace_id = ? AND request_id = ?', [req.workspaceUser, key]);
        if (prior[0]?.state === 'complete') return res.json(await summary(await project(req, prior[0].project_id)));
        if (prior[0]?.state === 'running') {
            const existing = await project(req, prior[0].project_id);
            if (existing.busy_token && new Date(existing.busy_until) > new Date()) problem(409, 'This Spin is still running. Reopen the draft to check its status.');
            await db.execute("UPDATE cycle1_operations SET state = 'failed' WHERE workspace_id = ? AND request_id = ?", [req.workspaceUser, key]);
        }
        if (options.guardSpin) await options.guardSpin(req);     // e.g. the instructor's "script first" hold
        let p, created = false;
        const [tabs] = await db.execute('SELECT project_id FROM cycle1_tabs WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        if (tabs.length) p = await project(req, tabs[0].project_id);
        else {
            const connection = await db.getConnection();
            const id = randomUUID();
            try { await connection.beginTransaction(); await connection.execute('INSERT INTO cycle1_projects (id, workspace_id) VALUES (?, ?)', [id, req.workspaceUser]); await connection.execute('INSERT INTO cycle1_tabs (workspace_id, context_id, project_id) VALUES (?, ?, ?)', [req.workspaceUser, req.recordingContext, id]); await connection.commit(); }
            catch (error) { await connection.rollback(); if (error.code === 'ER_DUP_ENTRY') problem(409, 'Another Spin started in this tab. Reopen the draft.'); throw error; } finally { connection.release(); }
            p = await project(req, id); created = true;
        }
        const token = await acquire(p); let operationClaimed = false, inputs, saved = false;
        try {
            if (prior[0]) {
                if (prior[0].project_id !== p.id) problem(409, 'This Spin request belongs to another saved draft.');
                const [claimed] = await db.execute("UPDATE cycle1_operations SET state = 'running' WHERE workspace_id = ? AND request_id = ? AND state = 'failed'", [req.workspaceUser, key]);
                if (!claimed.affectedRows) problem(409, 'This Spin is already running or complete. Reopen the draft.');
            } else await db.execute("INSERT INTO cycle1_operations (workspace_id, request_id, project_id, state) VALUES (?, ?, ?, 'running')", [req.workspaceUser, key, p.id]);
            operationClaimed = true;
            const config = await loadSettings(req); inputs = await collectInputs(req, p, config.settings);
            const previous = p.current_version > 0 ? (await version(p)).script : null;
            // A complete script (Script first / Generate Script): the skit keeps its words. Reopening the script lets the Spin rewrite them.
            const fixed = options.fixedScript ? await options.fixedScript(req) : null, scenes = config.settings.cycle1?.sceneCount || 2;
            if (fixed && fixed.length < scenes) problem(400, `Your script has ${fixed.length} line(s), but the skit has ${scenes} scenes. Write at least ${scenes} lines, or reopen the script.`);
            const messages = engineMessages(config.settings, inputs, previous, fixed), signal = AbortSignal.any([AbortSignal.timeout(150000), ...(req.aiSignal ? [req.aiSignal] : [])]);
            let script;
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    const candidate = validateGenerated(await engine(messages, signal), inputs.imageRefs.map(i => i.id));
                    if (candidate.scenes.length !== scenes) problem(422, `Return exactly ${scenes} scenes.`);
                    const changed = fixed && scriptDifference(candidate, fixed);
                    if (changed) problem(422, changed);
                    script = candidate;
                    break;
                } catch (error) {
                    if (signal.aborted || (error.status && error.status !== 422)) throw error;
                    if (attempt === 0) messages.push({ role: 'user', content: `That skit was refused: ${error.message} Return a new structured skit matching the schema, the requested scene count${fixed ? ' and the student’s script lines' : ''}.` });
                }
            }
            if (!script) problem(502, fixed ? 'Engine 1 changed the words of your script twice. Spin again; your previous draft is unchanged.' : 'Engine 1 returned an invalid skit after one repair attempt. Retry Spin; your previous draft is unchanged.');
            const privatePrompt = config.settings.adminInstructions?.trim();
            if (privatePrompt?.length > 30 && JSON.stringify(script).includes(privatePrompt)) problem(502, 'Engine 1 repeated private instructions. Retry generation.');
            // Keep the exact source/configuration snapshot private. Provider image payloads are not duplicated in MySQL.
            const snapshot = { originalVersion: await nextVersion(db, p.id), contextId: req.recordingContext, publishedRevision: config.revision, settings: config.settings, source: inputs.source, worksheets: inputs.worksheets, imageRefs: inputs.imageRefs };
            await storeVersion(p, script, snapshot, req.workspaceUser, token, key, { action: 'spin', rows: [{ after: script.title }] });
            operationClaimed = false; saved = true;
            await syncLinkedRecordings(p, script);
        } catch (error) {
            if (operationClaimed) await db.execute("UPDATE cycle1_operations SET state = 'failed' WHERE workspace_id = ? AND request_id = ?", [req.workspaceUser, key]);
            // Images copied for this Spin belong only to the version it would have saved.
            if (!saved) await Promise.all((inputs?.imageRefs || []).map(ref => fs.rm(location(ref.storageKey), { force: true }).catch(() => {})));
            // The skit this Spin created holds nothing: it goes (with its tab link and this request), so a refused or
            // failed first Spin leaves no empty skit behind and can simply be tried again.
            if (created && !saved) await db.execute('DELETE FROM cycle1_projects WHERE id = ? AND current_version = 0', [p.id]).catch(() => {});
            throw error;
        }
        finally { await release(p.id, token); }
        res.json(await summary(await project(req, p.id)));
    }));
    app.post('/api/cycle1/projects/:projectId/review', recordingContext, route(async (req, res) => {
        const p = await project(req); if (req.body.version !== p.current_version) problem(409, 'This draft has changed. Reopen it before reviewing.');
        const token = await acquire(p);
        try {
            const current = await version(p), script = reviseScript(current.script, req.body.lines);
            if (JSON.stringify(script) !== JSON.stringify(current.script)) await storeVersion(p, script, current.inputs, req.workspaceUser, token, null, { action: 'script', rows: scriptChanges(current.script, script) });
            await syncLinkedRecordings(p, script);
            if (req.body.finish === true && p.reviewed_version !== p.current_version) {
                await db.execute('UPDATE cycle1_projects SET reviewed_version = ? WHERE id = ?', [p.current_version, p.id]);
                await db.execute('UPDATE cycle1_versions SET approved = TRUE WHERE project_id = ? AND version = ?', [p.id, p.current_version]);
                await writeLog(db, p, p.current_version, req.workspaceUser, { action: 'approve' });
            }
        } finally { await release(p.id, token); }
        res.json(await summary(await project(req)));
    }));
    // A draft voice: no media slot (the voice service has its own line); the request waits up to VOICE_WAIT_MS for its turn,
    // then answers with its place in line (429 SERVICE_BUSY, queue 'voice'), and the browser asks again, keeping the place.
    app.post('/api/cycle1/projects/:projectId/audio/:lineId', recordingContext, ...(protection ? [protection.media[1]] : []), route(async (req, res) => {
        const p = await project(req); if (req.body.version !== p.current_version) problem(409, 'Reopen the current script before generating audio.');
        const token = await acquire(p);
        // Stop generating draft audio stops the voice request and frees the draft: through the stop route below, or when
        // the request is closed (a proxy in between may not pass that on, so the client calls the stop route too).
        const stop = new AbortController(); res.on('close', () => { if (!res.writableFinished) stop.abort(); });
        audioStops.set(p.id, stop);
        try {
            const current = await version(p), line = linesOf(current.script).find(l => l.id === req.params.lineId); if (!line) problem(404, 'Dialogue line not found.');
            try { await makeDraftVoice(p, line, stop.signal, { waitMs: voiceWaitMs }); }
            catch (error) {
                if (error.name !== 'QueueWait') throw error;
                const place = error.position + 1;
                res.set('Retry-After', '2');
                return res.status(429).json({ error: `Waiting for the voice service: you are number ${place} in line. It carries on by itself.`, retryAfter: 2, position: place, queue: 'voice', code: 'SERVICE_BUSY' });
            }
        } finally { if (audioStops.get(p.id) === stop) audioStops.delete(p.id); await release(p.id, token); }
        res.json(await summary(await project(req)));
    }));
    app.post('/api/cycle1/projects/:projectId/audio-stop', recordingContext, route(async (req, res) => {
        const p = await project(req), stop = audioStops.get(p.id);
        stop?.abort(); res.json({ stopped: !!stop });
    }));
    // Builds the skit deck a little at a time, right after Spin: the browser calls this again and again and plays each
    // slide as soon as it is ready. One slow step (a picture, a voice or the MP4) per call, plus any quick slides.
    app.post('/api/cycle1/projects/:projectId/build', recordingContext, ...(protection?.media || []), route(async (req, res) => {
        const p = await project(req);
        if (req.body.version !== p.current_version) problem(409, 'This draft has changed. Reopen it before building its slides.');
        if (p.reviewed_version !== p.current_version) problem(409, 'Approve the skit before making its PowerPoint.');
        await needOutput(p, 'pptx');   // the slides are made for the PowerPoint (and its window); the MP4 needs them too
        const token = await acquire(p), started = Date.now(), signal = AbortSignal.timeout(170000);
        try {
            const current = await version(p);
            let slow = false, retry = req.body.retry === true;
            for (;;) {
                const deck = await loadDeck(p, current, retry), action = deck.next();
                if (!action) break;
                const isSlow = action.type === 'image';
                if (isSlow && slow) break;
                await deckStep(p, deck, action, signal);
                if (isSlow) slow = true;
                retry = false;
                if (Date.now() - started > 20000) break;
            }
        } finally { await release(p.id, token); }
        res.json(await summary(await project(req)));
    }));
    app.post('/api/cycle1/projects/:projectId/exports', recordingContext, ...(protection?.media || []), route(async (req, res) => {
        const p = await project(req), kind = req.body.format;
        if (!['pptx', 'mp4'].includes(kind)) problem(400, 'Choose PowerPoint or MP4.');
        if (req.body.version !== p.current_version) problem(409, 'Reopen the current script before exporting.');
        if (p.reviewed_version !== p.current_version) problem(409, 'Approve the skit before exporting it.');
        await needOutput(p, kind);
        const token = await acquire(p);
        try {
            const deck = await loadDeck(p, await version(p));
            if (kind === 'mp4') problem(400, 'Make the MP4 with Create MP4 in the PowerPoint window.');
            if (!deck.view.pptx) await makePptx(p, deck);
        } finally { await release(p.id, token); }
        res.json(await summary(await project(req)));
    }));
    app.get('/api/cycle1/projects/:projectId/assets/:assetId', route(async (req, res) => {
        const p = await project(req); if (!UUID.test(req.params.assetId || '')) problem(404, 'Asset not found.');
        const [rows] = await db.execute("SELECT kind, version, storage_key FROM cycle1_assets WHERE id = ? AND project_id = ? AND status = 'ready'", [req.params.assetId, p.id]);
        if (!rows.length) problem(404, 'Asset not found.'); const asset = rows[0];
        if (asset.kind === 'pptx' || asset.kind === 'mp4') await needOutput(p, asset.kind);
        if (!['audio', 'pptx', 'mp4', 'slide', 'walk-frame', 'walk-sprite'].includes(asset.kind)) problem(404, 'Asset not found.');
        res.set('X-Content-Type-Options', 'nosniff'); res.type({ audio: 'audio/wav', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', mp4: 'video/mp4', slide: 'image/jpeg', 'walk-frame': 'image/jpeg', 'walk-sprite': 'image/png' }[asset.kind]);
        const extension = { audio: 'wav', slide: 'jpg', 'walk-frame': 'jpg', 'walk-sprite': 'png' }[asset.kind] || asset.kind;
        res.set('Content-Disposition', `${['audio', 'slide', 'walk-frame', 'walk-sprite'].includes(asset.kind) || req.query.preview === '1' ? 'inline' : 'attachment'}; filename="cycle1-v${asset.version}.${extension}"`);
        res.sendFile(location(asset.storage_key));
    }));
    // ---------- Step 3: editing the slides of the approved skit ----------
    // An edit is saved as a new version that stays approved, and the PowerPoint window then rebuilds what changed.
    const SLIDE_KEY = /^[A-Za-z0-9_-]{1,80}$/;
    const noteOf = value => { if (value === undefined || value === null) return ''; if (typeof value !== 'string' || value.length > 500) problem(422, 'Keep the reason to 500 characters.'); return value.trim(); };
    app.post('/api/cycle1/projects/:projectId/slides/:slideKey', recordingContext, route(async (req, res) => {
        const p = await project(req);
        if (req.body.version !== p.current_version) problem(409, 'This draft has changed. Reopen the PowerPoint before editing.');
        if (p.reviewed_version !== p.current_version) problem(409, 'Approve the skit before editing its slides.');
        await needOutput(p, 'pptx');   // the slides are edited in the PowerPoint window
        if (!SLIDE_KEY.test(req.params.slideKey)) problem(404, 'Slide not found.');
        const note = noteOf(req.body.note), token = await acquire(p);
        let stale = [];
        try {
            const current = await version(p), { script, label, entries } = editSlide(current.script, req.params.slideKey, req.body.changes, { applyToAll: req.body.applyToAll === true });
            if (entries.length && entries.every(entry => entry.field === 'entering')) {
                await updateVersion(p, script, req.workspaceUser, token, { action: 'edit', rows: entries.map(entry => ({ ...entry, slideKey: req.params.slideKey, label })), note });
                stale = (await unusedAssets(p, p.current_version)).gone;
                await db.execute('DELETE FROM cycle1_assets WHERE project_id = ? AND id IN (' + (stale.map(() => '?').join(', ') || 'NULL') + ')', [p.id, ...stale.map(a => a.id)]);
            } else if (entries.length) {
                await storeVersion(p, script, current.inputs, req.workspaceUser, token, null, { action: 'edit', rows: entries.map(entry => ({ ...entry, slideKey: req.params.slideKey, label })), note, approved: true });
                if (entries.some(entry => entry.field === 'text')) await syncLinkedRecordings(p, script);
            }
        } finally { await release(p.id, token); }
        for (const a of stale) if (a.storage_key) await fs.unlink(location(a.storage_key)).catch(() => {});
        res.json(await summary(await project(req)));
    }));
    // Going to another version makes that version the current one, approved if it was approved; every other version stays saved,
    // so the student can go to it again later. The step is in the log.
    app.post('/api/cycle1/projects/:projectId/revert', recordingContext, route(async (req, res) => {
        const p = await project(req);
        if (req.body.version !== p.current_version) problem(409, 'This draft has changed. Reopen the skit before going to another version.');
        const to = req.body.to;
        if (!Number.isInteger(to) || to < 1 || to === p.current_version) problem(422, 'Choose another version.');
        const note = noteOf(req.body.note), token = await acquire(p), from = p.current_version;
        try {
            const target = await version(p, to).catch(() => problem(422, 'That version is no longer saved.'));
            const [[flag]] = await db.execute('SELECT approved FROM cycle1_versions WHERE project_id = ? AND version = ?', [p.id, to]);
            const reviewed = flag?.approved ? to : null;
            const connection = await db.getConnection();
            try {
                await connection.beginTransaction();
                const [rows] = await connection.execute('SELECT busy_token FROM cycle1_projects WHERE id = ? FOR UPDATE', [p.id]);
                if (rows[0]?.busy_token !== token) problem(409, 'The draft changed. Reopen it before going to another version.');
                await connection.execute('UPDATE cycle1_projects SET current_version = ?, title = ?, reviewed_version = ? WHERE id = ?', [to, target.script.title, reviewed, p.id]);
                await writeLog(connection, p, to, req.workspaceUser, { action: 'revert', rows: [{ before: `version ${from}`, after: `version ${to}` }], note });
                await connection.commit();
            } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
            p.current_version = to; p.reviewed_version = reviewed; p.title = target.script.title;
            await syncLinkedRecordings(p, target.script);
        } finally { await release(p.id, token); }
        res.json(await summary(await project(req)));
    }));
    // Deleting a version removes it for good: its saved skit, its PowerPoint, and every picture, slide or voice that only it
    // used (others are shared with versions that look the same and stay). The current version cannot be deleted, and the
    // deletion itself stays in the log.
    app.post('/api/cycle1/projects/:projectId/versions/:number/delete', recordingContext, route(async (req, res) => {
        const p = await project(req), number = Number(req.params.number);
        if (req.body.version !== p.current_version) problem(409, 'This draft has changed. Reopen the PowerPoint before deleting a version.');
        if (!Number.isInteger(number) || number < 1) problem(404, 'Version not found.');
        if (number === p.current_version) problem(422, 'You cannot delete the version you are using. Go to another version first.');
        const token = await acquire(p);
        let removed = [];
        try {
            const doomed = await version(p, number).catch(() => problem(404, 'That version is no longer saved.'));
            const { gone, keepFiles } = await unusedAssets(p, number, { without: true });
            const connection = await db.getConnection();
            try {
                await connection.beginTransaction();
                const [rows] = await connection.execute('SELECT busy_token, current_version FROM cycle1_projects WHERE id = ? FOR UPDATE', [p.id]);
                if (rows[0]?.busy_token !== token || rows[0].current_version !== p.current_version) problem(409, 'The draft changed. Reopen it before deleting a version.');
                for (const a of gone) await connection.execute('DELETE FROM cycle1_assets WHERE id = ? AND project_id = ?', [a.id, p.id]);
                await connection.execute('DELETE FROM cycle1_versions WHERE project_id = ? AND version = ?', [p.id, number]);
                await writeLog(connection, p, number, req.workspaceUser, { action: 'delete', rows: [{ before: `version ${number}`, after: doomed.script.title }] });
                await connection.commit();
            } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
            removed = [...gone.map(a => a.storage_key).filter(Boolean), ...(doomed.inputs.imageRefs || []).map(ref => ref.storageKey).filter(key => key && !keepFiles.has(key))];
        } finally { await release(p.id, token); }
        for (const key of removed) await fs.unlink(location(key)).catch(() => {});
        res.json(await summary(await project(req)));
    }));
    app.get('/api/cycle1/projects/:projectId/log', route(async (req, res) => {
        const p = await project(req);
        const [rows] = await db.execute('SELECT id, version, editor_id AS editorId, action, slide_key AS slideKey, slide_label AS slide, field, before_text AS `before`, after_text AS `after`, note, created_at AS at FROM cycle1_log WHERE project_id = ? ORDER BY id DESC LIMIT 2000', [p.id]);
        res.json({ entries: rows, you: req.workspaceUser });
    }));
    app.get('/api/cycle1/projects/:projectId/versions', route(async (req, res) => {
        const p = await project(req);
        const [versions] = await db.execute("SELECT version, editor_id AS editorId, created_at AS editedAt, approved, JSON_UNQUOTE(JSON_EXTRACT(script, '$.title')) AS title FROM cycle1_versions WHERE project_id = ? ORDER BY version DESC", [p.id]);
        // What was done to make each version (going to a version or deleting one makes no version, so it is not counted).
        const [counts] = await db.execute("SELECT version, action, COUNT(*) AS n FROM cycle1_log WHERE project_id = ? AND action IN ('spin', 'approve', 'script', 'edit') GROUP BY version, action", [p.id]);
        const [decks] = await db.execute("SELECT id, version FROM cycle1_assets WHERE project_id = ? AND kind = 'pptx' AND status = 'ready' ORDER BY created_at DESC, id DESC", [p.id]);
        const [videos] = await db.execute("SELECT id, version, metadata FROM cycle1_assets WHERE project_id = ? AND kind = 'mp4' AND status = 'ready' ORDER BY created_at DESC, id DESC", [p.id]);
        const outputs = await outputsFor(p);
        res.json({ current: p.current_version, approved: p.reviewed_version, you: req.workspaceUser, outputs, versions: versions.map(v => ({ ...v, approved: !!v.approved,
            actions: Object.fromEntries(counts.filter(c => c.version === v.version).map(c => [c.action, Number(c.n)])),
            pptx: outputs.pptx ? decks.find(d => d.version === v.version)?.id || null : null,
            // The newest video of each kind for this version (your recordings, the draft voices).
            videos: outputs.mp4 ? VOICES.map(voices => ({ voices, id: videos.find(x => x.version === v.version && parse(x.metadata)?.voices === voices)?.id })).filter(x => x.id) : [] })) });
    }));
    app.get('/api/cycle1/projects/:projectId/history', route(async (req, res) => {
        const p = await project(req);
        const [rows] = await db.execute('SELECT version, script, editor_id AS editorId, created_at AS editedAt FROM cycle1_versions WHERE project_id = ? ORDER BY version DESC', [p.id]);
        const [clips] = await db.execute("SELECT id, version, line_id, voice, metadata FROM cycle1_assets WHERE project_id = ? AND kind = 'audio' AND status = 'ready' ORDER BY created_at DESC, id DESC", [p.id]);
        res.json({ versions: rows.map(row => { const script = parse(row.script); return { ...row, script, audio: linesOf(script).map(line => { const found = clips.find(clip => clip.version <= row.version && clip.line_id === line.id && parse(clip.metadata)?.text === line.text); return { lineId: line.id, assetId: found?.id || null, voice: found?.voice || null }; }) }; }) });
    }));
    app.post('/api/cycle1/projects/:projectId/recording', recordingContext, route(async (req, res) => {
        const p = await project(req, req.params.projectId, true), token = await acquire(p);
        try {
            const current = await version(p);
            const [previous] = await db.execute('SELECT data FROM recording_tab_drafts WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
            const [links] = await db.execute('SELECT recording_version FROM cycle1_tabs WHERE workspace_id = ? AND context_id = ? AND project_id = ?', [req.workspaceUser, req.recordingContext, p.id]);
            if (previous.length && links[0]?.recording_version === p.current_version) return res.json({ linked: true, version: p.current_version });
            const data = recordingDraft(current.script, 'cycle1_' + p.id);
            const patch = { scriptId: data.scriptId, scriptText: data.scriptText, speechActs: data.speechActs, scriptDraftLines: data.scriptDraftLines };
            await db.execute('INSERT INTO recording_tab_drafts (workspace_id, context_id, data, revision) VALUES (?, ?, ?, 0) ON DUPLICATE KEY UPDATE data = JSON_MERGE_PATCH(data, CAST(? AS JSON)), revision = revision + 1', [req.workspaceUser, req.recordingContext, JSON.stringify(data), JSON.stringify(patch)]);
            await db.execute('INSERT INTO cycle1_tabs (workspace_id, context_id, project_id, recording_version) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE project_id = ?, recording_version = ?', [req.workspaceUser, req.recordingContext, p.id, p.current_version, p.id, p.current_version]);
            res.json({ linked: true, version: p.current_version });
        } finally { await release(p.id, token); }
    }));
    // "Record your lines": the student's own voice per line (server/cycle1Takes.js). Never sent to an AI service.
    const takes = installTakes(app, { db, root, route, problem, project, version, outputsFor, recordingContext, run: media.run, duration: media.duration, protection });
    // The MP4 with the students' own voices (server/cycle1Video.js): made a step at a time, like the PowerPoint.
    const video = installVideo({ db, root, location, hash, stage, media, putAsset, finishAsset, failAsset, takes, makeDraftVoice, ttsConfigured: () => ttsConfig(env).configured });
    // How far "Record your lines" is: recorded, out of date (the words changed after recording) and not recorded yet.
    async function recordingCount(p, outputs) {
        const { lines } = await takes.overview(p, outputs);
        const count = status => lines.filter(l => l.status === status).length;
        return { recorded: count('recorded'), outdated: count('outdated'), missing: count('missing'), total: lines.length };
    }
    app.get('/api/cycle1/projects/:projectId/video', route(async (req, res) => {
        const p = await project(req); await needOutput(p, 'mp4');
        if (!p.current_version) problem(404, 'There is no skit yet.');
        const outputs = await outputsFor(p), current = await version(p), deck = await loadDeck(p, current);
        res.json({ version: p.current_version, approved: p.reviewed_version === p.current_version, slidesReady: deck.view.done, recording: outputs.recording, allRecorded: outputs.allRecorded,
            speech: ttsConfig(env).configured, recordings: outputs.recording ? await recordingCount(p, outputs) : null, ...(await video.status(p, loadDeck, current)) });
    }));
    app.post('/api/cycle1/projects/:projectId/video', recordingContext, ...(protection?.media || []), route(async (req, res) => {
        const p = await project(req), voices = req.body?.voices;
        if (!VOICES.includes(voices)) problem(400, 'Choose your recordings or the draft voices.');
        if (req.body.version !== p.current_version) problem(409, 'This skit has changed. Reopen it before making the video.');
        if (p.reviewed_version !== p.current_version) problem(409, 'Approve the skit before making its video.');
        await needOutput(p, 'mp4');
        if (voices === 'mine') await needOutput(p, 'recording');
        // The course can ask for every line to be recorded first; the draft-voice video stays open as a preview.
        const outputs = await outputsFor(p);
        if (voices === 'mine' && outputs.allRecorded) {
            const count = await recordingCount(p, outputs), left = count.missing + count.outdated;
            if (left) problem(409, `Your instructor asks for a recording of every line before the video: ${left} line${left === 1 ? '' : 's'} still need${left === 1 ? 's' : ''} one.`);
        }
        const current = await version(p);
        // The video uses the PowerPoint's finished slides, so its pictures are the ones the student approved.
        if (!(await loadDeck(p, current)).view.done) problem(409, 'Let the PowerPoint finish first: the video uses its slides.');
        const token = await acquire(p), stop = new AbortController();
        res.on('close', () => { if (!res.writableFinished) stop.abort(); });
        try { res.json(await video.step(p, loadDeck, current, voices, stop.signal)); }
        finally { await release(p.id, token); }
    }));
    // Finalize (server/finalize.js): what this draft's final package needs and holds, for its current version.
    // checklist: [{ key, ok, label, todo }]; files: [{ name, path }] or [{ name, data }]. Nothing is made here: missing files are named.
    async function finalParts(req) {
        await ensure();
        const [tabs] = await db.execute('SELECT project_id FROM cycle1_tabs WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        if (!tabs.length) return { kind: 'skit', projectId: null, version: 0, checklist: [{ key: 'skit', ok: false, label: 'A skit', todo: 'Make your skit with Spin first.' }], files: [] };
        const p = await project(req, tabs[0].project_id);
        if (!p.current_version) return { kind: 'skit', projectId: p.id, version: 0, checklist: [{ key: 'skit', ok: false, label: 'A skit', todo: 'Make your skit with Spin first.' }], files: [] };
        const outputs = await outputsFor(p), current = await version(p), script = current.script;
        const checklist = [], files = [];
        const names = new Map((script.cast || []).map(speaker => [speaker.id, speaker.name]));
        checklist.push({ key: 'approved', ok: p.reviewed_version === p.current_version, label: 'Skit approved', todo: 'Approve the skit in Review draft.' });
        const text = [script.title, '', ...script.scenes.flatMap(scene => [`${scene.order}. ${scene.title}`, scene.setting || '', ...scene.lines.map(line => `${names.get(line.speakerId) || 'Speaker'}: ${line.text}`), ''])].join('\n');
        files.push({ name: 'skit-script.txt', data: Buffer.from(text, 'utf8') });
        const stored = async id => { const [rows] = await db.execute("SELECT storage_key FROM cycle1_assets WHERE id = ? AND project_id = ? AND status = 'ready'", [id, p.id]); return rows[0]?.storage_key || null; };
        if (outputs.pptx) {
            const deck = await loadDeck(p, current), key = deck.view.pptx && await stored(deck.view.pptx);
            checklist.push({ key: 'pptx', ok: !!key, label: 'PowerPoint made', todo: 'Make the PowerPoint in the PowerPoint window.' });
            if (key) files.push({ name: 'skit.pptx', path: location(key) });
        }
        let lines = [];
        if (outputs.recording) {
            ({ lines } = await takes.overview(p, outputs));
            if (outputs.allRecorded) {
                const left = lines.filter(line => line.status !== 'recorded').length;
                checklist.push({ key: 'recordings', ok: !left, label: 'Every line recorded', todo: `Record ${left} more line${left === 1 ? '' : 's'} in Record your lines.` });
            }
        }
        if (outputs.mp4) {
            const status = await video.status(p, loadDeck, current);
            // With recordings on, the video with the students' own voices; the draft-voice video counts only when the course allows it.
            const voices = outputs.allRecorded || (outputs.recording && status.mine.video) ? 'mine' : 'draft';
            const key = status[voices].video && await stored(status[voices].video);
            checklist.push({ key: 'mp4', ok: !!key, label: 'MP4 made', todo: 'Make the MP4 with Create MP4 in the PowerPoint window.' });
            if (key) files.push({ name: voices === 'mine' ? 'skit-with-our-voices.mp4' : 'skit-draft-voices.mp4', path: location(key) });
        }
        // The chosen take of each line (only takes that still match the line's words), named by scene, line and speaker.
        if (lines.length) {
            const order = new Map(script.scenes.flatMap(scene => scene.lines.map((line, i) => [line.id, `scene${scene.order}-line${String(i + 1).padStart(2, '0')}`])));
            const chosen = lines.map(line => ({ line, take: line.takes.find(t => t.chosen && !t.outdated) })).filter(row => row.take);
            for (const { line, take } of chosen) files.push({ name: `recordings/${order.get(line.lineId) || line.lineId}-${String(line.speaker || 'speaker').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40)}.wav`, path: takes.takeFile(take.id) });
        }
        return { kind: 'skit', projectId: p.id, version: p.current_version, title: script.title, checklist, files };
    }
    return { ensure, root, takes, video, collectInputs, finalParts };
}
module.exports = { installCycle1, SCHEMA };

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const mammoth = require('mammoth');
const { PDFParse } = require('pdf-parse');
const { assertDocumentLimits } = require('./archiveLimits');
const { recordingContext } = require('./recordingContext');
const { FACES, hash, validateGenerated, linesOf, recordingDraft, reviseScript, engineMessages } = require('./cycle1Model');
const { createEngine1, ttsConfig, synthesize } = require('./cycle1Providers');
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
];
const { topicStems, offTopicFaces, notGermanFaces } = require('./topicMatch');
const MIN_WORKSHEET_WORDS = 5;
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function problem(status, message) { const error = new Error(message); error.status = status; throw error; }
function installCycle1(app, db, authenticate, loadSettings, protection, options = {}) {
    const env = options.env || process.env, engine = options.engine || createEngine1(env), speak = options.synthesize || ((text, signal) => synthesize(text, env, signal));
    const imageEngine = options.imageEngine !== undefined ? options.imageEngine : createImageEngine(env);
    const root = path.resolve(options.storageRoot || env.ECS_CYCLE1_STORAGE || path.join(__dirname, 'data/cycle1'));
    let ready;
    const audioStops = new Map();   // the draft voice line being made for each draft, so Stop can cancel it
    const ensure = () => ready || (ready = (async () => {
        for (const sql of SCHEMA) await db.query(sql);
        await fs.mkdir(root, { recursive: true });
        // Nothing can still be running from before this server started (there is one server process), so a lock or a
        // half-made file left by a restart or crash is cleared: the draft is usable at once and the file can be made again.
        await db.query('UPDATE cycle1_projects SET busy_token = NULL, busy_until = NULL WHERE busy_token IS NOT NULL');
        await db.query("UPDATE cycle1_assets SET status = 'failed' WHERE status = 'generating'");
    })().catch(error => { ready = null; throw error; }));
    const location = key => { if (!/^[a-f0-9-]{36}\.(wav|pptx|mp4|png|jpg)$/.test(key || '')) problem(500, 'Invalid stored asset.'); return path.join(root, key); };
    const route = handler => async (req, res) => { try { await handler(req, res); } catch (error) { console.error('Cycle 1:', error.code || error.name); if (!res.headersSent) res.status(error.status || 503).json({ error: error.status ? error.message : 'Cycle 1 could not finish this step. Your last valid saved draft is unchanged. Please retry.', ...(error.retryable === false ? { retryable: false } : {}) }); } };
    app.use('/api/cycle1', authenticate, (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        // Media elements cannot attach the tab header; the cookie still authenticates them.
        if (req.method === 'GET' && /^\/api\/cycle1\/projects\/[^/]+\/assets\/[^/]+$/.test(req.originalUrl.split('?')[0]) && !req.headers['x-ecs-recording-context']) req.headers['x-ecs-recording-context'] = req.query.tab;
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
    async function summary(p) {
        const config = ttsConfig(env);
        if (!p.current_version) return { project: { id: p.id, title: p.title, version: 0, busy: !!p.busy_token && new Date(p.busy_until) > new Date() }, script: null, audio: [], exports: [], tts: { configured: config.configured, engine: config.engine } };
        const current = await version(p), original = await version(p, current.inputs.originalVersion || 1);
        const [assets] = await db.execute('SELECT id, version, kind, line_id, source_hash, voice, provider, status, storage_key, error, created_at FROM cycle1_assets WHERE project_id = ? ORDER BY created_at DESC, id DESC', [p.id]);
        const deck = deckState(p, current, assets);
        return { project: { id: p.id, title: p.title, version: p.current_version, reviewedVersion: p.reviewed_version, busy: !!p.busy_token && new Date(p.busy_until) > new Date() }, script: current.script, original: original.script, editorId: current.editor_id, editedAt: current.created_at,
            audio: linesOf(current.script).map(line => { const voice = voiceFor(current.script, line), sourceHash = audioHash(line, voice); const matches = assets.filter(a => a.kind === 'audio' && a.line_id === line.id && a.source_hash === sourceHash); const found = matches.find(a => a.status === 'ready') || matches[0]; return { lineId: line.id, voice, status: found?.status || 'missing', assetId: found?.status === 'ready' ? found.id : null, error: found?.error || null }; }),
            exports: assets.filter(a => a.kind === 'pptx' || a.kind === 'mp4').map(({ storage_key, ...a }) => a), build: deck.view, tts: { configured: config.configured, engine: config.engine } };
    }
    async function acquire(p) {
        const token = randomUUID();
        const [result] = await db.execute('UPDATE cycle1_projects SET busy_token = ?, busy_until = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE) WHERE id = ? AND current_version = ? AND (busy_token IS NULL OR busy_until <= UTC_TIMESTAMP())', [token, p.id, p.current_version]);
        if (!result.affectedRows) problem(409, 'Another step is running for this draft. Wait for it to finish, then reopen the draft.'); return token;
    }
    async function release(id, token) { await db.execute('UPDATE cycle1_projects SET busy_token = NULL, busy_until = NULL WHERE id = ? AND busy_token = ?', [id, token]); }
    async function storeVersion(p, script, inputs, actor, token, requestKey) {
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const [rows] = await connection.execute('SELECT current_version, busy_token FROM cycle1_projects WHERE id = ? FOR UPDATE', [p.id]);
            if (rows[0]?.busy_token !== token || rows[0].current_version !== p.current_version) problem(409, 'The draft changed. Reopen it before saving.');
            const next = p.current_version + 1;
            await connection.execute('INSERT INTO cycle1_versions (project_id, version, script, inputs, editor_id) VALUES (?, ?, ?, ?, ?)', [p.id, next, JSON.stringify(script), JSON.stringify(inputs), actor]);
            await connection.execute('UPDATE cycle1_projects SET current_version = ?, title = ?, reviewed_version = NULL WHERE id = ?', [next, script.title, p.id]);
            if (requestKey) await connection.execute("UPDATE cycle1_operations SET state = 'complete', result_version = ? WHERE workspace_id = ? AND request_id = ?", [next, actor, requestKey]);
            await connection.commit(); p.current_version = next; p.title = script.title;
        } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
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
    function deckState(p, current, assets, retry = false) {
        const script = current.script, slides = stage.plan(script), voice = voiceFor(), config = ttsConfig(env);
        const jobs = imageEngine ? imageJobs(script).map(job => ({ ...job, hash: imageHash(job) })) : [];
        const byOwner = new Map(jobs.map(job => [job.owner, job]));
        const latest = (kind, sourceHash, lineId) => { const rows = assets.filter(a => a.kind === kind && a.source_hash === sourceHash && (lineId === undefined || a.line_id === lineId)); return rows.find(a => a.status === 'ready') || rows[0] || null; };
        const image = owner => { const job = byOwner.get(owner); return job ? latest('image', job.hash) : null; };
        const studentImage = sceneId => { const scene = script.scenes.find(s => s.id === sceneId); const ref = scene?.imageIds?.[0] && (current.inputs.imageRefs || []).find(r => r.id === scene.imageIds[0]); return ref?.storageKey || null; };
        const ownersOf = slide => slide.kind === 'title' ? slide.stage.map(id => 'speaker:' + id) : ['scene:' + slide.sceneId, ...slide.stage.map(id => 'speaker:' + id), ...(slide.kind === 'line' && slide.hasPicture ? ['line:' + slide.lineId] : [])];
        const used = owner => { const a = image(owner); if (a?.status === 'ready') return a.id; const student = owner.startsWith('scene:') && studentImage(owner.slice(6)); return student ? 'student:' + student : 'drawn'; };
        const rows = slides.map(slide => {
            const text = stage.spokenText(slide), audioKey = text ? audioHash({ text }, voice) : null, scene = script.scenes.find(s => s.id === slide.sceneId);
            const cast = script.cast.filter(s => slide.stage.includes(s.id)).map(s => [s.id, s.name, s.gender || '', s.look || '']);
            const pictureHash = hash(JSON.stringify([stage.RENDER, slide, cast, scene ? [scene.background || '', scene.setting] : null, ownersOf(slide).map(used)]));
            return { slide, text, audioKey, audio: text ? latest('audio', audioKey, slide.key) : null, owners: ownersOf(slide), pictureHash, picture: latest('slide', pictureHash, slide.key) };
        });
        const pictures = [...new Set(rows.flatMap(r => r.owners.map(used)))].sort();
        const pptxHash = hash(JSON.stringify(['deck', p.current_version, stage.RENDER, pictures]));
        const mp4Hash = hash(JSON.stringify(['video', p.current_version, stage.RENDER, pictures, rows.map(r => r.audio?.status === 'ready' ? r.audio.id : null)]));
        const pptx = latest('pptx', pptxHash), mp4 = latest('mp4', mp4Hash), ready = a => a?.status === 'ready';
        const linesWithoutAudio = rows.filter(r => r.slide.kind === 'line' && !ready(r.audio)).length;
        // The next thing to make once the skit is approved: every slide, in order, with its pictures, then the PowerPoint
        // (it has no voice). The draft voices and the MP4 are not part of the build for now.
        const fresh = a => !a || (retry && a.status === 'failed');
        function next() {
            for (const row of rows) {
                for (const owner of row.owners) { const job = byOwner.get(owner); if (job && fresh(image(owner))) return { type: 'image', job }; }
                if (!ready(row.picture)) return { type: 'picture', row };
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
            slides: rows.map(r => ({ key: r.slide.key, kind: r.slide.kind, lineId: r.slide.lineId || null, picture: ready(r.picture) ? r.picture.id : null, audio: ready(r.audio) ? r.audio.id : null, speaks: !!r.text, chars: r.text.length, walkIn: r.slide.entering.length > 0 })),
            images: { configured: !!imageEngine, pending: jobs.filter(j => !image(j.owner)).length, failed: jobs.filter(j => image(j.owner)?.status === 'failed').length },
            speech: config.configured, linesWithoutAudio, pptx: ready(pptx) ? pptx.id : null, mp4: ready(mp4) ? mp4.id : null, done: !next() };
        return { rows, view, next, art, pptxHash, mp4Hash, script };
    }
    async function loadDeck(p, current, retry) {
        const [assets] = await db.execute('SELECT id, version, kind, line_id, source_hash, voice, status, storage_key FROM cycle1_assets WHERE project_id = ? ORDER BY created_at DESC, id DESC', [p.id]);
        return deckState(p, current, assets, retry);
    }
    async function makePptx(p, deck) {
        const id = await putAsset(p, 'pptx', deck.pptxHash, { metadata: { render: stage.RENDER } }), key = id + '.pptx';
        try { await stage.exportPptx(deck.script, p.current_version, location(key), deck.art); await finishAsset(id, key); }
        catch (error) { await failAsset(id); throw error; }
    }
    async function makeMp4(p, deck) {
        const id = await putAsset(p, 'mp4', deck.mp4Hash, { metadata: { audioAssetIds: deck.rows.map(r => r.audio?.status === 'ready' ? r.audio.id : null).filter(Boolean) } }), key = id + '.mp4';
        const clips = new Map(deck.rows.filter(r => r.audio?.status === 'ready').map(r => [r.slide.key, location(r.audio.storage_key)]));
        const work = await fs.mkdtemp(path.join(root, 'encode-'));
        try { await stage.exportMp4(deck.script, location(key), { art: deck.art, audioFor: async slide => clips.get(slide.key) || null, duration: media.duration, run: media.run, work }); await finishAsset(id, key); }
        catch (error) { await failAsset(id); throw error; }
        finally { await fs.rm(work, { recursive: true, force: true }); }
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
        } else if (action.type === 'pptx') await makePptx(p, deck);
    }
    async function collectInputs(req, p, settings) {
        const [answers] = await db.execute('SELECT face, answer, short_description, long_description FROM worksheet_tab_answers WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        const worksheets = Object.fromEntries(FACES.map(face => [face, answers.find(a => a.face === face)?.answer || '']));
        const required = settings.cycle1?.requiredFaces?.length ? settings.cycle1.requiredFaces : FACES;
        for (const face of required) if (worksheets[face].trim().split(/\s+/).filter(Boolean).length < MIN_WORKSHEET_WORDS) problem(400, `Write at least ${MIN_WORKSHEET_WORDS} words in the ${face} worksheet before Spin.`);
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
            const english = notGermanFaces(worksheets, required);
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
    app.get('/api/cycle1/projects', route(async (req, res) => {
        const [rows] = await db.execute('SELECT p.id, p.title, p.current_version AS version, p.reviewed_version AS reviewedVersion, p.updated_at FROM cycle1_projects p JOIN cycle1_tabs t ON t.project_id = p.id AND t.workspace_id = p.workspace_id WHERE p.workspace_id = ? AND t.context_id = ? AND p.current_version > 0 ORDER BY p.updated_at DESC LIMIT 100', [req.workspaceUser, req.recordingContext]); res.json({ projects: rows });
    }));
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
            const [result] = await db.execute('DELETE FROM cycle1_projects WHERE id = ? AND workspace_id = ? AND busy_token = ?', [p.id, req.workspaceUser, token]);
            if (!result.affectedRows) problem(409, 'The skit changed before it could be cleared.');
            for (const key of keys) await fs.unlink(location(key)).catch(() => {});
            res.json({ cleared: 1 });
        } finally { await release(p.id, token); }
    }));
    app.get('/api/cycle1/current', recordingContext, route(async (req, res) => {
        const [rows] = await db.execute('SELECT project_id FROM cycle1_tabs WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        res.json(rows.length ? await summary(await project(req, rows[0].project_id)) : { project: null });
    }));
    app.get('/api/cycle1/projects/:projectId', route(async (req, res) => res.json(await summary(await project(req)))));
    app.post('/api/cycle1/spin', recordingContext, ...(protection?.ai || []), route(async (req, res) => {
        const key = req.body.requestId; if (!UUID.test(key || '')) problem(400, 'Spin needs a valid request ID.');
        const [prior] = await db.execute('SELECT * FROM cycle1_operations WHERE workspace_id = ? AND request_id = ?', [req.workspaceUser, key]);
        if (prior[0]?.state === 'complete') return res.json(await summary(await project(req, prior[0].project_id)));
        if (prior[0]?.state === 'running') {
            const existing = await project(req, prior[0].project_id);
            if (existing.busy_token && new Date(existing.busy_until) > new Date()) problem(409, 'This Spin is still running. Reopen the draft to check its status.');
            await db.execute("UPDATE cycle1_operations SET state = 'failed' WHERE workspace_id = ? AND request_id = ?", [req.workspaceUser, key]);
        }
        if (options.guardSpin) await options.guardSpin(req);     // e.g. the instructor's "script first" hold
        let p;
        const [tabs] = await db.execute('SELECT project_id FROM cycle1_tabs WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        if (tabs.length) p = await project(req, tabs[0].project_id);
        else {
            const connection = await db.getConnection();
            const id = randomUUID();
            try { await connection.beginTransaction(); await connection.execute('INSERT INTO cycle1_projects (id, workspace_id) VALUES (?, ?)', [id, req.workspaceUser]); await connection.execute('INSERT INTO cycle1_tabs (workspace_id, context_id, project_id) VALUES (?, ?, ?)', [req.workspaceUser, req.recordingContext, id]); await connection.commit(); }
            catch (error) { await connection.rollback(); if (error.code === 'ER_DUP_ENTRY') problem(409, 'Another Spin started in this tab. Reopen the draft.'); throw error; } finally { connection.release(); }
            p = await project(req, id);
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
            const messages = engineMessages(config.settings, inputs, previous), signal = AbortSignal.any([AbortSignal.timeout(150000), ...(req.aiSignal ? [req.aiSignal] : [])]);
            let script;
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    const candidate = validateGenerated(await engine(messages, signal), inputs.imageRefs.map(i => i.id));
                    if (candidate.scenes.length !== (config.settings.cycle1?.sceneCount || 2)) problem(422, 'Return exactly the instructor-configured number of scenes.');
                    script = candidate;
                    break;
                } catch (error) {
                    if (signal.aborted || (error.status && error.status !== 422)) throw error;
                    if (attempt === 0) messages.push({ role: 'user', content: 'Return a new structured skit matching the schema and requested scene count.' });
                }
            }
            if (!script) problem(502, 'Engine 1 returned an invalid skit after one repair attempt. Retry Spin; your previous draft is unchanged.');
            const privatePrompt = config.settings.adminInstructions?.trim();
            if (privatePrompt?.length > 30 && JSON.stringify(script).includes(privatePrompt)) problem(502, 'Engine 1 repeated private instructions. Retry generation.');
            // Keep the exact source/configuration snapshot private. Provider image payloads are not duplicated in MySQL.
            const snapshot = { originalVersion: p.current_version + 1, contextId: req.recordingContext, publishedRevision: config.revision, settings: config.settings, source: inputs.source, worksheets: inputs.worksheets, imageRefs: inputs.imageRefs };
            await storeVersion(p, script, snapshot, req.workspaceUser, token, key);
            operationClaimed = false; saved = true;
            await syncLinkedRecordings(p, script);
        } catch (error) {
            if (operationClaimed) await db.execute("UPDATE cycle1_operations SET state = 'failed' WHERE workspace_id = ? AND request_id = ?", [req.workspaceUser, key]);
            // Images copied for this Spin belong only to the version it would have saved.
            if (!saved) await Promise.all((inputs?.imageRefs || []).map(ref => fs.rm(location(ref.storageKey), { force: true }).catch(() => {})));
            throw error;
        }
        finally { await release(p.id, token); }
        res.json(await summary(await project(req, p.id)));
    }));
    app.post('/api/cycle1/projects/:projectId/open', recordingContext, route(async (req, res) => {
        const p = await project(req), current = await version(p); const token = await acquire(p);
        try {
            // Explicitly reopen a saved draft into this tab, preserving every other tab's worksheet data.
            for (const face of FACES) await db.execute(`INSERT INTO worksheet_tab_answers (workspace_id, context_id, face, answer) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE answer = ?`, [req.workspaceUser, req.recordingContext, face, current.inputs.worksheets?.[face] || '', current.inputs.worksheets?.[face] || '']);
            await db.execute('INSERT INTO cycle1_tabs (workspace_id, context_id, project_id) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE project_id = ?, recording_version = NULL', [req.workspaceUser, req.recordingContext, p.id, p.id]);
        } finally { await release(p.id, token); }
        res.json(await summary(p));
    }));
    app.post('/api/cycle1/projects/:projectId/review', recordingContext, route(async (req, res) => {
        const p = await project(req); if (req.body.version !== p.current_version) problem(409, 'This draft has changed. Reopen it before reviewing.');
        const token = await acquire(p);
        try {
            const current = await version(p), script = reviseScript(current.script, req.body.lines);
            if (JSON.stringify(script) !== JSON.stringify(current.script)) await storeVersion(p, script, current.inputs, req.workspaceUser, token);
            await syncLinkedRecordings(p, script);
            if (req.body.finish === true) await db.execute('UPDATE cycle1_projects SET reviewed_version = ? WHERE id = ?', [p.current_version, p.id]);
        } finally { await release(p.id, token); }
        res.json(await summary(await project(req)));
    }));
    app.post('/api/cycle1/projects/:projectId/audio/:lineId', recordingContext, ...(protection?.upload || []), route(async (req, res) => {
        const p = await project(req); if (req.body.version !== p.current_version) problem(409, 'Reopen the current script before generating audio.');
        const token = await acquire(p); let id;
        // Stop generating draft audio stops the voice request and frees the draft: through the stop route below, or when
        // the request is closed (a proxy in between may not pass that on, so the client calls the stop route too).
        const stop = new AbortController(); res.on('close', () => { if (!res.writableFinished) stop.abort(); });
        audioStops.set(p.id, stop);
        try {
            const current = await version(p), line = linesOf(current.script).find(l => l.id === req.params.lineId); if (!line) problem(404, 'Dialogue line not found.');
            const voice = voiceFor(current.script, line), sourceHash = audioHash(line, voice);
            const [previous] = await db.execute("SELECT id FROM cycle1_assets WHERE project_id = ? AND kind = 'audio' AND line_id = ? AND source_hash = ? AND status = 'ready' LIMIT 1", [p.id, line.id, sourceHash]);
            if (!previous.length) {
                id = await putAsset(p, 'audio', sourceHash, { lineId: line.id, voice, metadata: { text: line.text } });
                const key = id + '.wav'; await fs.writeFile(location(key), await speak(line.text, stop.signal)); await media.duration(location(key)); await finishAsset(id, key);
            }
        } catch (error) { if (id) await failAsset(id); throw error; } finally { if (audioStops.get(p.id) === stop) audioStops.delete(p.id); await release(p.id, token); }
        res.json(await summary(await project(req)));
    }));
    app.post('/api/cycle1/projects/:projectId/audio-stop', recordingContext, route(async (req, res) => {
        const p = await project(req), stop = audioStops.get(p.id);
        stop?.abort(); res.json({ stopped: !!stop });
    }));
    // Builds the skit deck a little at a time, right after Spin: the browser calls this again and again and plays each
    // slide as soon as it is ready. One slow step (a picture, a voice or the MP4) per call, plus any quick slides.
    app.post('/api/cycle1/projects/:projectId/build', recordingContext, ...(protection?.upload || []), route(async (req, res) => {
        const p = await project(req);
        if (req.body.version !== p.current_version) problem(409, 'This draft has changed. Reopen it before building its slides.');
        if (p.reviewed_version !== p.current_version) problem(409, 'Approve the skit before making its PowerPoint.');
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
    app.post('/api/cycle1/projects/:projectId/exports', recordingContext, ...(protection?.upload || []), route(async (req, res) => {
        const p = await project(req), kind = req.body.format;
        if (!['pptx', 'mp4'].includes(kind)) problem(400, 'Choose PowerPoint or MP4.');
        if (req.body.version !== p.current_version) problem(409, 'Reopen the current script before exporting.');
        if (p.reviewed_version !== p.current_version) problem(409, 'Approve the skit before exporting it.');
        const token = await acquire(p);
        try {
            const deck = await loadDeck(p, await version(p));
            if (kind === 'mp4' && deck.view.linesWithoutAudio) problem(409, `Generate current audio for ${deck.view.linesWithoutAudio} dialogue line(s) before MP4 export.`);
            if (!deck.view[kind]) await (kind === 'pptx' ? makePptx(p, deck) : makeMp4(p, deck));
        } finally { await release(p.id, token); }
        res.json(await summary(await project(req)));
    }));
    app.get('/api/cycle1/projects/:projectId/assets/:assetId', route(async (req, res) => {
        const p = await project(req); if (!UUID.test(req.params.assetId || '')) problem(404, 'Asset not found.');
        const [rows] = await db.execute("SELECT kind, version, storage_key FROM cycle1_assets WHERE id = ? AND project_id = ? AND status = 'ready'", [req.params.assetId, p.id]);
        if (!rows.length) problem(404, 'Asset not found.'); const asset = rows[0];
        if (!['audio', 'pptx', 'mp4', 'slide'].includes(asset.kind)) problem(404, 'Asset not found.');
        res.set('X-Content-Type-Options', 'nosniff'); res.type({ audio: 'audio/wav', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', mp4: 'video/mp4', slide: 'image/jpeg' }[asset.kind]);
        const extension = { audio: 'wav', slide: 'jpg' }[asset.kind] || asset.kind;
        res.set('Content-Disposition', `${['audio', 'slide'].includes(asset.kind) || req.query.preview === '1' ? 'inline' : 'attachment'}; filename="cycle1-v${asset.version}.${extension}"`);
        res.sendFile(location(asset.storage_key));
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
    return { ensure, root };
}
module.exports = { installCycle1, SCHEMA };

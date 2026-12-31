// Simulation type 1, Narrative with Visualizations: the students' six faces become a written narrative with pictures,
const { activityFor } = require('./activityLog');
// handed in as Word and PDF. One narrative per draft (worksheet tab). The flow follows the skit's:
//   Spin (Engine 1 writes it) → the student reads and edits it (every save is a version, every change is logged)
//   → Approve → Make Word and PDF (the pictures are made first, one per call, then both files) → download.
// Nothing is drawn before approval, so a student's edits are never drawn over; an edit after approval stays approved and
// only the changed pictures are made again. Students' own worksheet pictures can stand in for a section's picture.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const sharp = require('sharp');
const { recordingContext } = require('./recordingContext');
const { outputsOf } = require('./ecsRule/settings');
const { createEngine1 } = require('./cycle1Providers');
const { createImageEngine, PROMPTS } = require('./cycle1Visuals');
const { NARRATIVE_SCHEMA, validateNarrative, editNarrative, narrativeMessages, textOf, words } = require('./narrativeModel');
const { toDocx, toPdf } = require('./narrativeDocs');

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS narrative_projects (id CHAR(36) PRIMARY KEY, workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, title VARCHAR(160) NOT NULL DEFAULT 'Narrative',
        current_version INT NOT NULL DEFAULT 0, approved_version INT NULL, busy_token CHAR(36) NULL, busy_until DATETIME NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_narrative_draft (workspace_id, context_id), FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS narrative_versions (project_id CHAR(36) NOT NULL, version INT NOT NULL, narrative JSON NOT NULL, inputs JSON NOT NULL, editor_id INT NOT NULL,
        approved BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (project_id, version),
        FOREIGN KEY (project_id) REFERENCES narrative_projects(id) ON DELETE CASCADE) ENGINE=InnoDB`,
    // Pictures are shared by every version that draws the same thing (source_hash); the Word and PDF files belong to one version.
    `CREATE TABLE IF NOT EXISTS narrative_assets (id CHAR(36) PRIMARY KEY, project_id CHAR(36) NOT NULL, version INT NOT NULL, kind VARCHAR(8) NOT NULL, source_hash CHAR(64) NOT NULL,
        status VARCHAR(16) NOT NULL, storage_key VARCHAR(100) NULL, error VARCHAR(300) NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX (project_id, kind, source_hash), FOREIGN KEY (project_id) REFERENCES narrative_projects(id) ON DELETE CASCADE) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS narrative_log (id BIGINT AUTO_INCREMENT PRIMARY KEY, project_id CHAR(36) NOT NULL, version INT NOT NULL, editor_id INT NOT NULL, action VARCHAR(16) NOT NULL,
        section_key VARCHAR(80) NULL, section_label VARCHAR(160) NULL, field VARCHAR(40) NULL, before_text TEXT NULL, after_text TEXT NULL, note VARCHAR(500) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX (project_id, id), FOREIGN KEY (project_id) REFERENCES narrative_projects(id) ON DELETE CASCADE) ENGINE=InnoDB`,
];
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const DOC_FORMAT = 'narrative-doc-2';   // change when the Word/PDF layout changes, so saved files are made again
const IMAGE_FIT = 'illustration-1';     // change when the picture prompt or fitting changes
const parse = value => (typeof value === 'string' ? JSON.parse(value) : value);
const hash = value => createHash('sha256').update(value).digest('hex');
function problem(status, message, code) { const error = new Error(message); error.status = status; if (code) error.code = code; throw error; }

function installNarrative(app, db, { authenticate, loadSettings, protection, assignmentFor, collectInputs, storageRoot, env = process.env, engine, imageEngine: givenImages } = {}) {
    const write = engine || createEngine1(env, { schema: NARRATIVE_SCHEMA, name: 'ecs_narrative', what: 'narrative' });
    const imageEngine = givenImages !== undefined ? givenImages : createImageEngine(env);
    const root = path.resolve(storageRoot || env.ECS_CYCLE1_STORAGE || path.join(__dirname, 'data/cycle1'));
    const location = key => { if (!/^[a-f0-9-]{36}\.(jpg|png|docx|pdf)$/.test(key || '')) problem(500, 'Invalid stored file.'); return path.join(root, key); };
    let ready;
    const ensure = () => ready || (ready = (async () => {
        for (const sql of SCHEMA) await db.query(sql);
        await fs.mkdir(root, { recursive: true });
        // Nothing can still be running from before this server started, so a lock or a half-made file left by a restart is cleared.
        await db.query('UPDATE narrative_projects SET busy_token = NULL, busy_until = NULL WHERE busy_token IS NOT NULL');
        await db.query("UPDATE narrative_assets SET status = 'failed', error = 'The server restarted while this was being made. Try again.' WHERE status = 'generating'");
        await db.query('DELETE FROM narrative_projects WHERE current_version = 0');
    })().catch(error => { ready = null; throw error; }));
    const route = handler => async (req, res) => {
        try { await ensure(); await handler(req, res); }
        catch (error) {
            if (!error.status) console.error('Narrative:', error.code || error.name);
            if (!res.headersSent) res.status(error.status || 503).json({ error: error.status ? error.message : 'The narrative could not finish this step. Your last saved version is unchanged. Please try again.', ...(error.code ? { code: error.code } : {}), ...(Array.isArray(error.missing) ? { missing: error.missing } : {}) });
        }
    };
    app.use('/api/narrative', authenticate, (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        // Pictures and downloads are opened by the browser itself, which cannot add the tab header; the cookie still authenticates them.
        if (req.method === 'GET' && /\/(assets|pictures)\/[^/]+$/.test(req.path) && !req.headers['x-ecs-recording-context']) req.headers['x-ecs-recording-context'] = req.query.tab;
        recordingContext(req, res, next);
    });

    const outputsFor = async req => outputsOf(assignmentFor ? (await assignmentFor(req.workspaceUser, req.recordingContext)).settings : undefined);
    async function current(req) {
        const [rows] = await db.execute('SELECT * FROM narrative_projects WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        return rows[0] || null;
    }
    async function project(req) {
        if (!UUID.test(req.params.projectId || '')) problem(404, 'Narrative not found.');
        const p = await current(req);
        if (!p || p.id !== req.params.projectId) problem(404, 'Narrative not found in this draft.');
        return p;
    }
    async function version(p, number = p.current_version) {
        const [rows] = await db.execute('SELECT narrative, inputs, editor_id, approved, created_at FROM narrative_versions WHERE project_id = ? AND version = ?', [p.id, number]);
        if (!rows.length) problem(404, 'That version is no longer saved.');
        return { narrative: parse(rows[0].narrative), inputs: parse(rows[0].inputs), editorId: rows[0].editor_id, approved: !!rows[0].approved, editedAt: rows[0].created_at };
    }
    async function acquire(p) {
        const token = randomUUID();
        const [result] = await db.execute('UPDATE narrative_projects SET busy_token = ?, busy_until = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE) WHERE id = ? AND current_version = ? AND (busy_token IS NULL OR busy_until <= UTC_TIMESTAMP())', [token, p.id, p.current_version]);
        if (!result.affectedRows) problem(409, 'Another step is running for this narrative. Wait for it to finish, then try again.');
        return token;
    }
    const release = (id, token) => db.execute('UPDATE narrative_projects SET busy_token = NULL, busy_until = NULL WHERE id = ? AND busy_token = ?', [id, token]);
    async function writeLog(executor, p, number, actor, { action, rows = [{}], note = '' }) {
        for (const row of rows) await executor.execute('INSERT INTO narrative_log (project_id, version, editor_id, action, section_key, section_label, field, before_text, after_text, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [p.id, number, actor, action, row.key ?? null, row.label ?? null, row.field ?? null, row.before ?? null, row.after ?? null, note || null]);
    }
    // Version numbers only go up, even after going back, so every log entry keeps pointing at its version.
    async function storeVersion(p, narrative, inputs, actor, token, { approved = false, log }) {
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const [rows] = await connection.execute('SELECT current_version, busy_token FROM narrative_projects WHERE id = ? FOR UPDATE', [p.id]);
            if (rows[0]?.busy_token !== token || rows[0].current_version !== p.current_version) problem(409, 'The narrative changed. Reopen it before saving.');
            const [[row]] = await connection.execute('SELECT GREATEST((SELECT COALESCE(MAX(version), 0) FROM narrative_versions WHERE project_id = ?), (SELECT COALESCE(MAX(version), 0) FROM narrative_log WHERE project_id = ?)) + 1 AS next', [p.id, p.id]);
            const next = Number(row.next);
            await connection.execute('INSERT INTO narrative_versions (project_id, version, narrative, inputs, editor_id, approved) VALUES (?, ?, ?, ?, ?, ?)', [p.id, next, JSON.stringify(narrative), JSON.stringify(inputs), actor, approved]);
            await connection.execute('UPDATE narrative_projects SET current_version = ?, title = ?, approved_version = ? WHERE id = ?', [next, narrative.title.slice(0, 160), approved ? next : null, p.id]);
            await writeLog(connection, p, next, actor, log);
            await connection.commit();
            Object.assign(p, { current_version: next, title: narrative.title, approved_version: approved ? next : null });
        } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
    }

    // ---------- Pictures and the two files ----------
    const imageJob = section => ({ role: 'illustration', shape: 'illustration', prompt: PROMPTS.illustration(section.picture) });
    const imageHash = job => hash(JSON.stringify(['narrative-image', job.prompt, imageEngine?.model || '', IMAGE_FIT]));
    // What each section's picture is, for this version: the student's own picture, a drawn one (ready, failed or not made yet), or none.
    function plan(p, v, assets, retry = false) {
        const latest = (kind, sourceHash) => { const rows = assets.filter(a => a.kind === kind && a.source_hash === sourceHash); return rows.find(a => a.status === 'ready') || rows[0] || null; };
        const pictures = v.narrative.sections.map(section => {
            const ref = section.imageId !== null && (v.inputs.imageRefs || []).find(r => r.id === section.imageId);
            if (ref) return { sectionId: section.id, source: 'student', key: ref.storageKey, status: 'ready' };
            if (!section.picture || !imageEngine) return { sectionId: section.id, source: 'none', status: 'none' };
            const job = imageJob(section), sourceHash = imageHash(job), asset = latest('image', sourceHash);
            return { sectionId: section.id, source: 'drawn', job, hash: sourceHash, asset, status: asset?.status || 'missing', key: asset?.status === 'ready' ? asset.storage_key : null };
        });
        const used = pictures.map(pic => (pic.status === 'ready' ? pic.key : pic.source === 'drawn' ? 'failed' : 'none'));
        const docHash = kind => hash(JSON.stringify([kind, DOC_FORMAT, p.current_version, v.narrative, used]));
        const docs = { docx: latest('docx', docHash('docx')), pdf: latest('pdf', docHash('pdf')) };
        const fresh = asset => !asset || (retry && asset.status === 'failed');
        const nextPicture = pictures.find(pic => pic.source === 'drawn' && fresh(pic.asset));
        const docsReady = docs.docx?.status === 'ready' && docs.pdf?.status === 'ready';
        const view = {
            approved: p.approved_version === p.current_version, total: pictures.filter(pic => pic.source !== 'none').length,
            ready: pictures.filter(pic => pic.status === 'ready').length, failed: pictures.filter(pic => pic.status === 'failed').length,
            images: !!imageEngine, docx: docs.docx?.status === 'ready' ? docs.docx.id : null, pdf: docs.pdf?.status === 'ready' ? docs.pdf.id : null,
            done: !nextPicture && docsReady,
        };
        return { pictures, docs, docHash, nextPicture, view };
    }
    async function assetsOf(p) {
        const [rows] = await db.execute('SELECT id, version, kind, source_hash, status, storage_key FROM narrative_assets WHERE project_id = ? ORDER BY created_at DESC, id DESC', [p.id]);
        return rows;
    }
    async function putAsset(p, kind, sourceHash) {
        const id = randomUUID();
        await db.execute("INSERT INTO narrative_assets (id, project_id, version, kind, source_hash, status) VALUES (?, ?, ?, ?, ?, 'generating')", [id, p.id, p.current_version, kind, sourceHash]);
        return id;
    }
    const finish = (id, key) => db.execute("UPDATE narrative_assets SET status = 'ready', storage_key = ?, error = NULL WHERE id = ?", [key, id]);
    const failed = (id, message) => db.execute("UPDATE narrative_assets SET status = 'failed', error = ? WHERE id = ?", [String(message || 'This step failed. Try again.').slice(0, 300), id]);
    async function pictureFiles(made) {
        const out = new Map();
        for (const pic of made.pictures) {
            if (pic.status !== 'ready' || !pic.key) continue;
            const data = await fs.readFile(location(pic.key)), meta = await sharp(data).metadata();
            out.set(pic.sectionId, { data, type: meta.format === 'png' ? 'png' : 'jpg', width: meta.width, height: meta.height });
        }
        return out;
    }

    async function summary(req, p) {
        const outputs = await outputsFor(req);
        if (!p || !p.current_version) return { outputs, project: null, narrative: null };
        const v = await version(p), made = plan(p, v, await assetsOf(p));
        return {
            outputs, project: { id: p.id, title: p.title, version: p.current_version, approvedVersion: p.approved_version, busy: !!p.busy_token && new Date(p.busy_until) > new Date() },
            narrative: v.narrative, editorId: v.editorId, editedAt: v.editedAt, words: words(textOf(v.narrative)),
            pictures: made.pictures.map(pic => ({ sectionId: pic.sectionId, source: pic.source, status: pic.status })), build: made.view,
        };
    }

    // ---------- Routes ----------
    app.get('/api/narrative/current', route(async (req, res) => res.json(await summary(req, await current(req)))));

    app.post('/api/narrative/spin', ...(protection?.ai || []), route(async (req, res) => {
        const key = req.body?.requestId; if (!UUID.test(key || '')) problem(400, 'Spin needs a valid request ID.');
        if (assignmentFor && !(await assignmentFor(req.workspaceUser, req.recordingContext)).id) problem(409, 'Choose your course (top right) before the Spin.', 'NO_COURSE');
        if ((await outputsFor(req)).type !== 1) problem(403, 'This course makes a PowerPoint and MP4 skit, not a narrative.', 'OUTPUT_OFF');
        let p = await current(req), created = false;
        // The same request again (the browser retried after a lost answer): the narrative it already made.
        if (p) {
            const [done] = await db.execute("SELECT 1 FROM narrative_versions WHERE project_id = ? AND JSON_UNQUOTE(JSON_EXTRACT(inputs, '$.requestId')) = ? LIMIT 1", [p.id, key]);
            if (done.length) return res.json(await summary(req, p));
        } else {
            const id = randomUUID();
            try { await db.execute('INSERT INTO narrative_projects (id, workspace_id, context_id) VALUES (?, ?, ?)', [id, req.workspaceUser, req.recordingContext]); }
            catch (error) { if (error.code === 'ER_DUP_ENTRY') problem(409, 'Another Spin started in this draft. Reopen it.'); throw error; }
            p = await current(req); created = true;
        }
        const token = await acquire(p);
        let inputs, saved = false;
        try {
            const config = await loadSettings(req);
            inputs = await collectInputs(req, p, config.settings);
            const previous = p.current_version ? (await version(p)).narrative : null;
            const messages = narrativeMessages(config.settings, inputs, previous);
            const signal = AbortSignal.any([AbortSignal.timeout(240000), ...(req.aiSignal ? [req.aiSignal] : [])]);
            // Up to two repairs. A refused draft (most often: under 600 words) is sent back with the reason, so Engine 1 extends it.
            let narrative;
            for (let attempt = 0; attempt < 3 && !narrative; attempt++) {
                let reply;
                try { reply = await write(messages, signal); narrative = validateNarrative(reply, inputs.imageRefs.map(ref => ref.id)); }
                catch (error) {
                    if (signal.aborted || (error.status && error.status !== 422)) throw error;
                    if (reply !== undefined) messages.push({ role: 'assistant', content: JSON.stringify(reply).slice(0, 30000) });
                    messages.push({ role: 'user', content: `That narrative was refused: ${error.message} Return the whole corrected narrative, matching the schema.` });
                }
            }
            if (!narrative) problem(502, 'Engine 1 could not write a narrative of at least 600 words that meets the rules. Spin again; your previous version is unchanged.');
            const privatePrompt = config.settings.adminInstructions?.trim();
            if (privatePrompt?.length > 30 && textOf(narrative).includes(privatePrompt)) problem(502, 'Engine 1 repeated private instructions. Spin again.');
            const snapshot = { requestId: key, publishedRevision: config.revision, settings: config.settings, source: inputs.source, worksheets: inputs.worksheets, imageRefs: inputs.imageRefs };
            await storeVersion(p, narrative, snapshot, req.workspaceUser, token, { log: { action: 'spin', rows: [{ after: narrative.title }] } });
            saved = true;
        } catch (error) {
            if (!saved) await Promise.all((inputs?.imageRefs || []).map(ref => fs.rm(location(ref.storageKey), { force: true }).catch(() => {})));
            if (created && !saved) await db.execute('DELETE FROM narrative_projects WHERE id = ? AND current_version = 0', [p.id]).catch(() => {});
            throw error;
        } finally { await release(p.id, token); }
        res.json(await summary(req, await current(req)));
    }));

    const noteOf = value => { if (value === undefined || value === null) return ''; if (typeof value !== 'string' || value.length > 500) problem(422, 'Keep the reason to 500 characters.'); return value.trim(); };
    const sameVersion = (req, p) => { if (req.body?.version !== p.current_version) problem(409, 'This narrative has changed. Reopen it before saving.'); };

    // A save of the whole narrative as the student now has it. Only real changes make a new version; it keeps the approval
    // of the version it was made from, and only the changed pictures are made again.
    app.post('/api/narrative/projects/:projectId/edit', route(async (req, res) => {
        const p = await project(req); sameVersion(req, p);
        const note = noteOf(req.body.note), token = await acquire(p);
        try {
            const v = await version(p), { narrative, rows } = editNarrative(v.narrative, req.body);
            if (rows.length) await storeVersion(p, narrative, v.inputs, req.workspaceUser, token, { approved: p.approved_version === p.current_version, log: { action: 'edit', rows, note } });
        } finally { await release(p.id, token); }
        res.json(await summary(req, await current(req)));
    }));
    app.post('/api/narrative/projects/:projectId/approve', route(async (req, res) => {
        const p = await project(req); sameVersion(req, p);
        if (p.approved_version !== p.current_version) {
            await db.execute('UPDATE narrative_projects SET approved_version = ? WHERE id = ? AND current_version = ?', [p.current_version, p.id, p.current_version]);
            await db.execute('UPDATE narrative_versions SET approved = TRUE WHERE project_id = ? AND version = ?', [p.id, p.current_version]);
            await writeLog(db, p, p.current_version, req.workspaceUser, { action: 'approve' });
        }
        res.json(await summary(req, await current(req)));
    }));

    // Makes the Word and PDF files of the approved version, a little at a time: the browser calls this again and again.
    // One picture per call (they are slow), then both files. A picture that fails does not stop the files: its section
    // has no picture, and "retry" tries it again.
    app.post('/api/narrative/projects/:projectId/build', ...(protection?.media || []), route(async (req, res) => {
        const p = await project(req); sameVersion(req, p);
        if (p.approved_version !== p.current_version) problem(409, 'Approve the narrative before making its Word and PDF files.');
        const token = await acquire(p), signal = AbortSignal.timeout(170000);
        try {
            const v = await version(p);
            let made = plan(p, v, await assetsOf(p), req.body?.retry === true);
            if (made.nextPicture) {
                const pic = made.nextPicture, id = await putAsset(p, 'image', pic.hash), key = id + '.jpg';
                try { await fs.writeFile(location(key), await imageEngine.generate(pic.job, signal)); await finish(id, key); }
                catch (error) { console.error('Narrative picture:', error.message); await failed(id, error.status ? error.message : 'The picture could not be made.'); }
                made = plan(p, v, await assetsOf(p));
            }
            if (!made.nextPicture) {
                const files = await pictureFiles(made), meta = { title: v.narrative.title, version: p.current_version };
                for (const [kind, make] of [['docx', toDocx], ['pdf', toPdf]]) {
                    if (made.docs[kind]?.status === 'ready') continue;
                    const id = await putAsset(p, kind, made.docHash(kind)), key = `${id}.${kind}`;
                    try { await fs.writeFile(location(key), await make(v.narrative, files, meta)); await finish(id, key); }
                    catch (error) { await failed(id); throw error; }
                    await activityFor(db).fromRequest(req, { area: 'files', action: kind, label: v.narrative.title, version: p.current_version });
                }
            }
        } finally { await release(p.id, token); }
        res.json(await summary(req, await current(req)));
    }));

    // A section's picture in the version in use (the student's own picture, or a drawn one).
    app.get('/api/narrative/projects/:projectId/pictures/:sectionId', route(async (req, res) => {
        const p = await project(req), v = await version(p);
        const pic = plan(p, v, await assetsOf(p)).pictures.find(item => item.sectionId === req.params.sectionId);
        if (!pic || pic.status !== 'ready') problem(404, 'This section has no picture yet.');
        res.set('X-Content-Type-Options', 'nosniff'); res.type(pic.key.endsWith('.png') ? 'image/png' : 'image/jpeg');
        res.sendFile(location(pic.key));
    }));
    app.get('/api/narrative/projects/:projectId/assets/:assetId', route(async (req, res) => {
        const p = await project(req); if (!UUID.test(req.params.assetId || '')) problem(404, 'File not found.');
        const [rows] = await db.execute("SELECT kind, version, storage_key FROM narrative_assets WHERE id = ? AND project_id = ? AND status = 'ready' AND kind IN ('docx', 'pdf')", [req.params.assetId, p.id]);
        if (!rows.length) problem(404, 'File not found.');
        const { kind, version: number, storage_key: key } = rows[0];
        const name = (p.title || 'narrative').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60).replace(/\s+/g, '-') || 'narrative';
        res.set('X-Content-Type-Options', 'nosniff');
        res.type(kind === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        res.set('Content-Disposition', `${req.query.preview === '1' && kind === 'pdf' ? 'inline' : 'attachment'}; filename="${encodeURIComponent(name)}-v${number}.${kind}"; filename*=UTF-8''${encodeURIComponent(name)}-v${number}.${kind}`);
        res.sendFile(location(key));
    }));

    app.get('/api/narrative/projects/:projectId/versions', route(async (req, res) => {
        const p = await project(req);
        const [rows] = await db.execute("SELECT version, editor_id AS editorId, created_at AS editedAt, approved, JSON_UNQUOTE(JSON_EXTRACT(narrative, '$.title')) AS title FROM narrative_versions WHERE project_id = ? ORDER BY version DESC", [p.id]);
        const [docs] = await db.execute("SELECT id, version, kind FROM narrative_assets WHERE project_id = ? AND kind IN ('docx', 'pdf') AND status = 'ready' ORDER BY created_at DESC, id DESC", [p.id]);
        res.json({ current: p.current_version, approved: p.approved_version, you: req.workspaceUser, versions: rows.map(row => ({ ...row, approved: !!row.approved,
            docx: docs.find(d => d.version === row.version && d.kind === 'docx')?.id || null, pdf: docs.find(d => d.version === row.version && d.kind === 'pdf')?.id || null })) });
    }));
    // Going to another version makes it the one in use, approved if it was; every version stays saved.
    app.post('/api/narrative/projects/:projectId/revert', route(async (req, res) => {
        const p = await project(req); sameVersion(req, p);
        const to = req.body.to;
        if (!Number.isInteger(to) || to < 1 || to === p.current_version) problem(422, 'Choose another version.');
        const token = await acquire(p), from = p.current_version;
        try {
            const target = await version(p, to);
            const connection = await db.getConnection();
            try {
                await connection.beginTransaction();
                const [rows] = await connection.execute('SELECT busy_token FROM narrative_projects WHERE id = ? FOR UPDATE', [p.id]);
                if (rows[0]?.busy_token !== token) problem(409, 'The narrative changed. Reopen it before going to another version.');
                await connection.execute('UPDATE narrative_projects SET current_version = ?, title = ?, approved_version = ? WHERE id = ?', [to, target.narrative.title.slice(0, 160), target.approved ? to : null, p.id]);
                await writeLog(connection, p, to, req.workspaceUser, { action: 'revert', rows: [{ before: `version ${from}`, after: `version ${to}` }], note: noteOf(req.body.note) });
                await connection.commit();
            } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
        } finally { await release(p.id, token); }
        res.json(await summary(req, await current(req)));
    }));
    app.get('/api/narrative/projects/:projectId/log', route(async (req, res) => {
        const p = await project(req);
        const [rows] = await db.execute('SELECT id, version, editor_id AS editorId, action, section_key AS slideKey, section_label AS slide, field, before_text AS `before`, after_text AS `after`, note, created_at AS at FROM narrative_log WHERE project_id = ? ORDER BY id DESC LIMIT 2000', [p.id]);
        res.json({ kind: 'narrative', entries: rows, you: req.workspaceUser });
    }));
    // Clear this draft's narrative: every version, picture and file (the worksheets are kept).
    app.delete('/api/narrative/projects', route(async (req, res) => {
        const p = await current(req);
        if (!p) return res.json({ cleared: 0 });
        const token = await acquire(p);
        try {
            const keys = await filesOf(db, p.id);
            const [result] = await db.execute('DELETE FROM narrative_projects WHERE id = ? AND busy_token = ?', [p.id, token]);
            if (!result.affectedRows) problem(409, 'The narrative changed before it could be cleared.');
            for (const key of keys) await fs.unlink(path.join(root, key)).catch(() => {});
            // The narrative's own log goes with it; this entry stays in the draft's full log, so the history shows it was cleared.
            await activityFor(db).fromRequest(req, { area: 'draft', action: 'cleared', label: p.title || null, before: `${p.current_version} version${p.current_version === 1 ? '' : 's'}`, note: 'narrative' });
            res.json({ cleared: 1 });
        } finally { await release(p.id, token); }
    }));
    // Finalize (server/finalize.js): what this draft's final package needs and holds. Nothing is made here.
    async function finalParts(req) {
        await ensure();
        const p = await current(req);
        if (!p || !p.current_version) return { kind: 'narrative', projectId: p?.id || null, version: 0, checklist: [{ key: 'narrative', ok: false, label: 'A narrative', todo: 'Make your narrative with Spin first.' }], files: [] };
        const v = await version(p), made = plan(p, v, await assetsOf(p)), checklist = [], files = [];
        checklist.push({ key: 'approved', ok: p.approved_version === p.current_version, label: 'Narrative approved', todo: 'Approve the narrative.' });
        for (const kind of ['docx', 'pdf']) {
            const asset = made.docs[kind], ok = asset?.status === 'ready' && !!asset.storage_key;
            checklist.push({ key: kind, ok, label: kind === 'docx' ? 'Word file made' : 'PDF made', todo: 'Make the Word and PDF files of the narrative.' });
            if (ok) files.push({ name: `narrative.${kind}`, path: location(asset.storage_key) });
        }
        files.unshift({ name: 'narrative.txt', data: Buffer.from(textOf(v.narrative), 'utf8') });
        return { kind: 'narrative', projectId: p.id, version: p.current_version, title: v.narrative.title, checklist, files };
    }
    return { ensure, finalParts };
}

// Every stored file of a narrative: its pictures, Word and PDF files, and the copies of the student's worksheet pictures.
async function filesOf(db, projectId) {
    const keys = new Set();
    const [assets] = await db.execute('SELECT storage_key FROM narrative_assets WHERE project_id = ? AND storage_key IS NOT NULL', [projectId]);
    assets.forEach(row => keys.add(row.storage_key));
    const [versions] = await db.execute("SELECT JSON_EXTRACT(inputs, '$.imageRefs') AS refs FROM narrative_versions WHERE project_id = ?", [projectId]);
    for (const row of versions) for (const ref of parse(row.refs) || []) if (ref?.storageKey) keys.add(ref.storageKey);
    return [...keys].filter(key => /^[a-f0-9-]{36}\.(jpg|png|docx|pdf)$/.test(key));
}

module.exports = { installNarrative, filesOf, SCHEMA };

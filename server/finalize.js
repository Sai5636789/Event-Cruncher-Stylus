// Finalize (item 9): the student agrees that the current version is final, the draft locks, and they download one ZIP
// with everything they hand in: the skit's PowerPoint, MP4, script and chosen recordings (simulation type 2) or the
// narrative's Word, PDF and text (type 1), plus the Engine 2 report and the full log, made on the server.
//
//   GET  /api/final           status: final or not, and the checklist of what the course needs first
//   POST /api/final/agree     { version } -> checks, locks, builds the ZIP once (Engine 2 checks again only if something changed)
//   POST /api/final/unlock    back to editing; the ZIP is deleted
//   GET  /api/final/download  the ZIP
//
// The lock is enforced by refuseWhenFinal on every route that changes a draft, not only in the browser.
// Ready for groups (item 10): the row records who agreed; per-member agreement can be added next to it.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const AdmZip = require('adm-zip');
const { recordingContext, CONTEXT } = require('./recordingContext');
const { activityFor } = require('./activityLog');
const { outputsOf } = require('./ecsRule/settings');
const { finalReport } = require('./finalReport');

const SCHEMA = `CREATE TABLE IF NOT EXISTS draft_final (
    workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, kind VARCHAR(10) NOT NULL, project_id CHAR(36) NULL, version INT NOT NULL,
    title VARCHAR(160) NOT NULL DEFAULT '', agreed_by INT NOT NULL, agreed_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3),
    zip_key VARCHAR(80) NULL, zip_size BIGINT NULL, files JSON NULL,
    PRIMARY KEY (workspace_id, context_id), FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB`;
const ZIP_KEY = /^final-[a-f0-9-]{36}\.zip$/;
const LOG_PAGES = 10;
// Packages are built in memory (an MP4 can be tens of MB), so only a few at a time; the rest wait their turn.
const MAX_BUILDS = 2;
// Files that are compressed already are stored as they are: deflating an MP4 again costs time and saves nothing.
const STORED_AS_IS = /\.(mp4|pptx|docx|pdf|zip|jpg|png)$/i;
const parse = value => (typeof value === 'string' ? JSON.parse(value) : value);
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const missingTable = error => error.code === 'ER_NO_SUCH_TABLE';

// The final row of a draft, or null. A database without the table yet has no final drafts.
async function finalOf(db, workspaceId, contextId) {
    try {
        const [rows] = await db.execute('SELECT * FROM draft_final WHERE workspace_id = ? AND context_id = ?', [workspaceId, contextId]);
        return rows[0] || null;
    } catch (error) { if (missingTable(error)) return null; throw error; }
}
const lockedMessage = row => `This draft is final (version ${row.version}). Unlock it to make changes.`;

// Every route that changes a draft. Reading, playing and downloading stay open, and so does stopping draft audio.
const GUARDED = [/^\/api\/(avdata|avfiles|descfiles|face-descriptions)\//, /^\/api\/speech-acts\/(import|save|remove|transfers)$/, /^\/api\/script\//,
    /^\/api\/cycle1\/(?!projects\/[^/]+\/audio-stop$)/, /^\/api\/narrative\//, /^\/api\/engine2\//, /^\/api\/entries/,
    /^\/api\/workspace\/(recording|assignment)$/, /^\/api\/tdp\//];
const guarded = url => GUARDED.some(pattern => pattern.test(url));

// Express middleware for the whole app, installed before the routes. Requests with no draft header are left to their route.
function refuseWhenFinal(db, authenticate) {
    return (req, res, next) => {
        if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || !guarded(req.path)) return next();
        const contextId = req.headers['x-ecs-recording-context'];
        if (typeof contextId !== 'string' || !CONTEXT.test(contextId)) return next();
        authenticate(req, res, async () => {
            try {
                const row = await finalOf(db, req.workspaceUser, contextId);
                if (!row) return next();
                res.status(409).json({ error: lockedMessage(row), code: 'DRAFT_FINAL', version: row.version });
            } catch (error) { console.error('Finalize:', error.code || error.name); res.status(503).json({ error: 'Could not check whether this draft is final. Please try again.' }); }
        });
    };
}

// The files of a final row, as the download and the cleanup see them.
async function finalFiles(db, { workspaceId, contextId = null }) {
    try {
        const [rows] = await db.execute(`SELECT zip_key FROM draft_final WHERE workspace_id = ?${contextId ? ' AND context_id = ?' : ''}`, contextId ? [workspaceId, contextId] : [workspaceId]);
        return rows.map(row => row.zip_key).filter(key => ZIP_KEY.test(key || ''));
    } catch (error) { if (missingTable(error)) return []; throw error; }
}

const safeName = text => String(text || 'final').normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'final';

function installFinalize(app, db, { authenticate, assignmentFor, parts, engine2, root, protection }) {
    let ready;
    const ensure = () => ready || (ready = db.query(SCHEMA).catch(error => { ready = null; throw error; }));
    let building = 0;
    const waiting = [];
    const slot = () => (building < MAX_BUILDS ? (building++, Promise.resolve()) : new Promise(resolve => waiting.push(resolve)));
    const done = () => { const next = waiting.shift(); if (next) next(); else building--; };
    const location = key => { if (!ZIP_KEY.test(key || '')) throw fail(500, 'Invalid stored package.'); return path.join(root, key); };
    const route = handler => async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try { await ensure(); await handler(req, res); }
        catch (error) {
            if (!error.status) console.error('Finalize:', error.code || error.name);
            if (!res.headersSent) res.status(error.status || 503).json({ error: error.status ? error.message : 'Could not finalize this draft. Nothing was changed. Please try again.', ...(error.code && error.status ? { code: error.code } : {}), ...(error.checklist ? { checklist: error.checklist } : {}) });
        }
    };
    // The course type decides which part makes the package: the narrative (type 1) or the skit (type 2).
    async function partsOf(req) {
        const { type } = outputsOf((await assignmentFor(req.workspaceUser, req.recordingContext))?.settings);
        return type === 1 ? parts.narrative(req) : parts.skit(req);
    }
    const shown = row => row && { version: row.version, kind: row.kind, title: row.title, agreedBy: row.agreed_by, agreedAt: row.agreed_at, size: row.zip_size === null ? null : Number(row.zip_size), files: parse(row.files) || [] };
    async function fullLog(req) {
        const entries = [];
        let cursor = null, more = false;
        for (let page = 0; page < LOG_PAGES; page++) {
            const body = await activityFor(db).list(req.workspaceUser, req.recordingContext, { cursor });
            entries.push(...body.entries);
            cursor = body.next; more = !!cursor;
            if (!cursor) break;
        }
        return { entries, more, you: req.workspaceUser };
    }

    app.get('/api/final', authenticate, recordingContext, route(async (req, res) => {
        const row = await finalOf(db, req.workspaceUser, req.recordingContext);
        if (row) return res.json({ final: shown(row) });
        const made = await partsOf(req);
        res.json({ final: null, kind: made.kind, version: made.version, title: made.title || '', checklist: made.checklist, ready: made.version > 0 && made.checklist.every(item => item.ok) });
    }));

    const agreeing = new Set();
    app.post('/api/final/agree', authenticate, recordingContext, ...(protection?.ai || []), route(async (req, res) => {
        const owner = `${req.workspaceUser}:${req.recordingContext}`;
        if (agreeing.has(owner)) throw fail(429, 'Your final package is already being made. Please wait.');
        agreeing.add(owner);
        let key = null, locked = false;
        try {
            if (await finalOf(db, req.workspaceUser, req.recordingContext)) throw fail(409, 'This draft is already final.', { code: 'DRAFT_FINAL' });
            const made = await partsOf(req);
            if (!made.version) throw fail(409, made.checklist[0]?.todo || 'Make your draft with Spin first.', { code: 'FINAL_NOT_READY', checklist: made.checklist });
            if (req.body?.version !== made.version) throw fail(409, 'This draft has changed. Reopen it before finalizing.');
            const missing = made.checklist.filter(item => !item.ok);
            if (missing.length) throw fail(409, `Before you finalize: ${missing.map(item => item.todo).join(' ')}`, { code: 'FINAL_NOT_READY', checklist: made.checklist });
            // Lock first, so nothing changes the draft while the package is made; any failure below unlocks it again.
            await db.execute('INSERT INTO draft_final (workspace_id, context_id, kind, project_id, version, title, agreed_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [req.workspaceUser, req.recordingContext, made.kind, made.projectId, made.version, String(made.title || '').slice(0, 160), req.workspaceUser]);
            locked = true;
            const result = await engine2.finalResult(req);       // reuses the stored check when nothing changed since
            const log = await fullLog(req);
            const report = finalReport({ result, log, title: made.title, version: made.version, kind: made.kind });
            await slot();
            let buffer;
            const names = [];
            try {
                const zip = new AdmZip();
                for (const file of made.files) {
                    const data = file.data || await fs.readFile(file.path).catch(() => { throw fail(409, `${file.name} is no longer on the server. Make it again, then finalize.`); });
                    zip.addFile(file.name, data); names.push(file.name);
                    if (STORED_AS_IS.test(file.name)) zip.getEntry(file.name).header.method = 0;
                }
                zip.addFile('report.html', Buffer.from(report, 'utf8')); names.push('report.html');
            const readme = [`ECS final package`, `${made.kind === 'narrative' ? 'Narrative' : 'Skit'}: ${made.title || ''}`, `Final version: ${made.version}`,
                `Agreed: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC by workspace ${req.workspaceUser}`, '', 'Files:', ...names.map(name => `  ${name}`),
                '', 'report.html holds the Engine 2 report of this version and the full log of the draft. Recordings are the students\' own voices and were never sent to an AI service.'].join('\n');
                zip.addFile('README.txt', Buffer.from(readme, 'utf8')); names.push('README.txt');
                buffer = zip.toBuffer();
            } finally { done(); }
            key = `final-${randomUUID()}.zip`;
            await fs.mkdir(root, { recursive: true });
            await fs.writeFile(location(key), buffer);
            // The draft may not have changed while this was made (a request that started before the lock).
            const again = await partsOf(req);
            if (again.version !== made.version) throw fail(409, 'The draft changed while the package was made. Finalize again.');
            await db.execute('UPDATE draft_final SET zip_key = ?, zip_size = ?, files = ? WHERE workspace_id = ? AND context_id = ?', [key, buffer.length, JSON.stringify(names), req.workspaceUser, req.recordingContext]);
            key = null;
            await activityFor(db).fromRequest(req, { area: 'draft', action: 'final', label: made.title || null, version: made.version });
            res.json({ final: shown(await finalOf(db, req.workspaceUser, req.recordingContext)) });
        } catch (error) {
            if (key) await fs.unlink(location(key)).catch(() => {});
            if (locked) await db.execute('DELETE FROM draft_final WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]).catch(() => {});
            throw error;
        } finally { agreeing.delete(owner); }
    }));

    app.post('/api/final/unlock', authenticate, recordingContext, route(async (req, res) => {
        const row = await finalOf(db, req.workspaceUser, req.recordingContext);
        if (!row) throw fail(409, 'This draft is not final.');
        await db.execute('DELETE FROM draft_final WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        if (row.zip_key) await fs.unlink(location(row.zip_key)).catch(() => {});
        await activityFor(db).fromRequest(req, { area: 'draft', action: 'unlocked', label: row.title || null, version: row.version });
        res.json({ final: null });
    }));

    app.get('/api/final/download', authenticate, recordingContext, route(async (req, res) => {
        const row = await finalOf(db, req.workspaceUser, req.recordingContext);
        if (!row?.zip_key) throw fail(404, 'There is no final package for this draft.');
        res.set('Content-Type', 'application/zip');
        res.set('Content-Disposition', `attachment; filename="${safeName(row.title)}-v${row.version}-final.zip"`);
        res.sendFile(location(row.zip_key), error => { if (error && !res.headersSent) res.status(404).json({ error: 'The final package is no longer on the server. Unlock and finalize again.' }); });
    }));
    return { ensure };
}

module.exports = { installFinalize, refuseWhenFinal, finalOf, finalFiles, guarded, ZIP_KEY, SCHEMA };

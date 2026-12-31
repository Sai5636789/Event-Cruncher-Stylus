const { recordingContext } = require('./recordingContext');
const { activityFor, changedLines } = require('./activityLog');
const { refuseWhenLocked } = require('./facesLock');   // the Speech Acts are part of the What? face, locked after the first Spin
const { speechActsText } = require('./speechActsText');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const WAIT_MS = 20000;
const TOKEN = /^[a-f0-9]{64}$/;
const identifier = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const digest = token => createHash('sha256').update(token).digest();

function readSnapshot(body) {
    if (!body || !identifier(body.sourceScriptId) || !Array.isArray(body.lines) ||
        body.lines.length > 1000) return null;

    const lines = [];
    const ids = new Set();
    for (const line of body.lines) {
        if (!line || !identifier(line.id) || ids.has(line.id) ||
            typeof line.speaker !== 'string' || line.speaker.length > 255 ||
            typeof line.text !== 'string' || line.text.length > 10000) return null;
        ids.add(line.id);
        lines.push({ id: line.id, speaker: line.speaker, text: line.text });
    }
    if (body.scriptText !== undefined && (typeof body.scriptText !== 'string' || body.scriptText.length > 100000)) return null;
    return { sourceScriptId: body.sourceScriptId, lines,
        ...(body.scriptText !== undefined ? { scriptText: body.scriptText } : {}) };
}

function installSpeechActs(app, db, workspaceAuth, speak = require('./cycle1Providers').synthesize, options = {}) {
    const voices = options.voiceQueue || require('./voiceQueue').voiceQueue;
    let schemaReady;
    function ensureSchema() {
        if (!schemaReady) {
            schemaReady = Promise.all([
                db.query(`CREATE TABLE IF NOT EXISTS speech_act_transfers (
                    token_hash BINARY(32) PRIMARY KEY,
                    snapshot JSON NOT NULL,
                    expires_at DATETIME NOT NULL,
                    INDEX (expires_at)
                ) ENGINE=InnoDB`),
                db.query(`CREATE TABLE IF NOT EXISTS speech_act_previews (
                    user_id INT PRIMARY KEY,
                    snapshot JSON NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES workspaces(id) ON DELETE CASCADE
                ) ENGINE=InnoDB`),
                db.query(`CREATE TABLE IF NOT EXISTS recording_tab_previews (
                    workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, snapshot JSON NOT NULL,
                    PRIMARY KEY (workspace_id, context_id),
                    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
                ) ENGINE=InnoDB`),
            ]).catch(error => { schemaReady = undefined; throw error; });
        }
        return schemaReady;
    }

    async function cleanup() {
        await ensureSchema();
        await db.query('DELETE FROM speech_act_transfers WHERE expires_at <= UTC_TIMESTAMP()');
    }
    const prune = () => cleanup().catch(error => console.error('Speech Acts cleanup:', error.message));
    prune();
    setInterval(prune, 60000).unref();

    // Speech Acts are the signed-in account's own data, whichever app (ECS or Recording Space) sends them.
    const authenticate = (req, res, next) => workspaceAuth(req, res, () => { req.speechActsUser = req.workspaceUser; next(); });

    app.use('/api/speech-acts', (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        if (req.method === 'POST' && !req.is('application/json')) {
            return res.status(415).json({ error: 'Expected a JSON request.' });
        }
        next();
    });

    // Bound the number of anonymous drafts kept during the 30-minute claim window.
    let windowEnd = 0;
    let created = 0;
    app.post('/api/speech-acts/transfers', authenticate, async (req, res, next) => {
        const snapshot = readSnapshot(req.body);
        if (!snapshot) return res.status(400).json({ error: 'Invalid Speech Acts dialogue.' });
        if (Date.now() >= windowEnd) { windowEnd = Date.now() + 60000; created = 0; }
        if (created >= 120) return res.status(429).json({ error: 'Please try copying again in a minute.' });
        created++;
        try {
            await ensureSchema();
            const token = randomBytes(32).toString('hex');
            await db.execute(`INSERT INTO speech_act_transfers (token_hash, snapshot, expires_at)
                VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL 30 MINUTE)`, [digest(token), JSON.stringify(snapshot)]);
            res.status(201).json({ token });
        } catch (error) { next(error); }
    });

    app.post('/api/speech-acts/import', authenticate, recordingContext, refuseWhenLocked(db), async (req, res, next) => {
        const { token } = req.body;
        if (typeof token !== 'string' || !TOKEN.test(token)) {
            return res.status(400).json({ error: 'Invalid Speech Acts link.' });
        }
        let connection;
        try {
            await ensureSchema();
            connection = await db.getConnection();
            await connection.beginTransaction();
            const key = digest(token);
            const [rows] = await connection.execute(`SELECT token_hash, snapshot FROM speech_act_transfers
                WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP() FOR UPDATE`, [key]);
            if (!rows.length) {
                await connection.rollback();
                return res.status(410).json({ error: 'This link has expired or has already been used.' });
            }
            await connection.execute(`INSERT INTO recording_tab_previews (workspace_id, context_id, snapshot)
                SELECT ?, ?, snapshot FROM speech_act_transfers WHERE token_hash = ?
                ON DUPLICATE KEY UPDATE snapshot = VALUES(snapshot)`, [req.speechActsUser, req.recordingContext, key]);
            const snapshot = typeof rows[0].snapshot === 'string'
                ? JSON.parse(rows[0].snapshot) : rows[0].snapshot;
            await connection.execute('DELETE FROM speech_act_transfers WHERE token_hash = ?', [key]);
            await connection.commit();
            const whatText = speechActsText(snapshot);
            await activityFor(db).record({ workspaceId: req.speechActsUser, contextId: req.recordingContext, actorId: req.speechActsUser, area: 'script', action: 'acts-imported', label: 'Speech Acts', after: whatText });
            res.json({ imported: true, userId: req.speechActsUser, whatText });
        } catch (error) {
            if (connection) await connection.rollback().catch(() => {});
            next(error);
        } finally {
            if (connection) connection.release();
        }
    });

    app.post('/api/speech-acts/save', authenticate, recordingContext, refuseWhenLocked(db), async (req, res, next) => {
        const snapshot = readSnapshot(req.body);
        if (!snapshot) return res.status(400).json({ error: 'Invalid script dialogue.' });
        try {
            await ensureSchema();
            const [old] = await db.execute('SELECT snapshot FROM recording_tab_previews WHERE workspace_id = ? AND context_id = ?', [req.speechActsUser, req.recordingContext]);
            const previous = old[0]?.snapshot, before = previous ? speechActsText(typeof previous === 'string' ? JSON.parse(previous) : previous) : '';
            await db.execute(`INSERT INTO recording_tab_previews (workspace_id, context_id, snapshot) VALUES (?, ?, ?)
                ON DUPLICATE KEY UPDATE snapshot = VALUES(snapshot)`,
                [req.speechActsUser, req.recordingContext, JSON.stringify(snapshot)]);
            const after = speechActsText(snapshot);
            if (before !== after) await activityFor(db).record({ workspaceId: req.speechActsUser, contextId: req.recordingContext, actorId: req.speechActsUser,
                area: 'script', action: 'acts-saved', label: 'Speech Acts', before, after, noteFor: (a, b) => `${changedLines(a, b)} line(s) changed`, merge: 'acts-preview' });
            res.json({ saved: true });
        } catch (error) { next(error); }
    });

    // A Speech Act deleted in the Recording Space leaves the What? worksheet too (and so the Spin). Only deletions come
    // through here: an edit reaches ECS when the student copies or saves again. A line ECS never had changes nothing,
    // so it passes even when the faces are locked; removing the last line removes the copy.
    const readCopy = async req => {
        const [rows] = await db.execute('SELECT snapshot FROM recording_tab_previews WHERE workspace_id = ? AND context_id = ?', [req.speechActsUser, req.recordingContext]);
        const snapshot = rows[0]?.snapshot;
        return snapshot ? (typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot) : null;
    };
    const removedIds = body => Array.isArray(body?.ids) && body.ids.length && body.ids.length <= 1000 && body.ids.every(identifier) ? new Set(body.ids) : null;
    const removesNothing = async req => {
        const ids = removedIds(req.body);
        if (!ids) return true;
        await ensureSchema();
        const copy = await readCopy(req);
        return !copy?.lines?.some(line => ids.has(line.id));
    };
    app.post('/api/speech-acts/remove', authenticate, recordingContext, refuseWhenLocked(db, { unchanged: removesNothing }), async (req, res, next) => {
        const ids = removedIds(req.body);
        if (!ids) return res.status(400).json({ error: 'Invalid Speech Acts to remove.' });
        try {
            await ensureSchema();
            const copy = await readCopy(req);
            const lines = (copy?.lines || []).filter(line => !ids.has(line.id));
            if (!copy || lines.length === copy.lines.length) return res.json({ removed: 0 });
            if (lines.length) {
                const kept = { ...copy, lines, ...(copy.scriptText !== undefined ? { scriptText: lines.map(line => `${line.speaker}: ${line.text}`).join('\n\n') } : {}) };
                await db.execute('UPDATE recording_tab_previews SET snapshot = ? WHERE workspace_id = ? AND context_id = ?', [JSON.stringify(kept), req.speechActsUser, req.recordingContext]);
            } else {
                await db.execute('DELETE FROM recording_tab_previews WHERE workspace_id = ? AND context_id = ?', [req.speechActsUser, req.recordingContext]);
            }
            const before = speechActsText(copy), after = speechActsText({ lines });
            await activityFor(db).record({ workspaceId: req.speechActsUser, contextId: req.recordingContext, actorId: req.speechActsUser,
                area: 'script', action: 'acts-removed', label: 'Speech Acts', before, after, note: `${copy.lines.length - lines.length} line(s) removed` });
            res.json({ removed: copy.lines.length - lines.length, left: lines.length });
        } catch (error) { next(error); }
    });

    app.get('/api/speech-acts', authenticate, recordingContext, async (req, res, next) => {
        try {
            await ensureSchema();
            const [rows] = await db.execute('SELECT snapshot FROM recording_tab_previews WHERE workspace_id = ? AND context_id = ?', [req.speechActsUser, req.recordingContext]);
            const snapshot = rows[0]?.snapshot;
            const preview = typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot;
            res.json({ imported: !!preview, userId: req.speechActsUser, contextId: req.recordingContext, sourceScriptId: null, lines: [], ...preview });
        } catch (error) { next(error); }
    });

    // Reference voice: the same German Chatterbox voice the skit uses, so a student can hear a line before recording it.
    // Lines are generated ahead of time by a background queue (one at a time, the model is slow on a CPU) and kept
    // on disk, so pressing play is instant and the audio survives restarts. Identical text is generated once for everyone.
    const cacheDir = path.resolve(options.cacheDir || process.env.ECS_SPEECH_CACHE || path.join(process.env.ECS_CYCLE1_STORAGE || path.join(__dirname, 'data/cycle1'), 'speech-cache'));
    // The voice settings are part of the key, so audio made with other settings is not replayed.
    const voice = require('./cycle1Providers').ttsConfig().settings;
    const keyOf = text => createHash('sha256').update(voice + '\u0000' + text).digest('hex');
    const normalize = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    const memory = new Map();          // key -> wav, small LRU in front of the disk
    const jobs = new Map();            // key -> { text, promise, started } for lines waiting or being generated
    const waiting = [];                // keys not started yet: lines a student pressed play on first (in click order), then the rest
    const urgent = new Set();          // keys of waiting lines a student asked for
    const failed = new Map();          // key -> time of the last failure, so a broken service is not hammered
    let working = false;

    async function cached(key) {
        if (memory.has(key)) return memory.get(key);
        try {
            const file = path.join(cacheDir, key + '.wav'), wav = await fs.readFile(file);
            const now = new Date(); fs.utimes(file, now, now).catch(() => {});   // played: kept by the storage cleanup
            remember(key, wav);
            return wav;
        } catch { return null; }
    }
    function remember(key, wav) { memory.set(key, wav); if (memory.size > 50) memory.delete(memory.keys().next().value); }
    async function keep(key, wav) {
        remember(key, wav);
        try { await fs.mkdir(cacheDir, { recursive: true }); const file = path.join(cacheDir, key + '.wav'); await fs.writeFile(file + '.tmp', wav); await fs.rename(file + '.tmp', file); }
        catch (error) { console.error('Speech cache write:', error.code || error.name); }
    }
    function enqueue(text, asked) {
        const key = keyOf(text);
        let job = jobs.get(key);
        if (!job) {
            let resolve, reject;
            const promise = new Promise((ok, no) => { resolve = ok; reject = no; });
            promise.catch(() => {});
            job = { text, promise, resolve, reject, asked: false };
            jobs.set(key, job);
            waiting.push(key);
        }
        if (asked) job.asked = true;
        if (asked && !urgent.has(key)) {
            // Behind earlier play requests, ahead of background preparation: first come, first served.
            const at = waiting.indexOf(key);
            if (at >= 0) {
                waiting.splice(at, 1);
                let place = 0;
                while (place < waiting.length && urgent.has(waiting[place])) place++;
                waiting.splice(place, 0, key);
                urgent.add(key);
            }
        }
        work();
        return job.promise;
    }
    async function work() {
        if (working) return;
        working = true;
        try {
            while (waiting.length) {
                const key = waiting.shift(), job = jobs.get(key);
                urgent.delete(key);
                try {
                    const hit = await cached(key);
                    // Through the voice service's shared line (voiceQueue.js): a line a student pressed play on waits like a
                    // skit's draft voice; background preparation goes after everything else.
                    const wav = hit || await voices.run('reference-voice', () => speak(job.text), { priority: job.asked ? 0 : -1 });
                    if (!hit) await keep(key, wav);
                    failed.delete(key);
                    job.resolve(wav);
                } catch (error) { failed.set(key, Date.now()); job.reject(error); }
                finally { jobs.delete(key); }
            }
        } finally { working = false; }
    }
    const readTexts = list => [...new Set((Array.isArray(list) ? list : []).map(normalize).filter(text => text && text.length <= 1000))].slice(0, 60);

    // Tell the server which lines the student has; it generates the missing ones in the background.
    app.post('/api/speech-acts/prepare', authenticate, async (req, res, next) => {
        try {
            const texts = readTexts(req.body?.lines);
            const status = [];
            for (const text of texts) {
                const key = keyOf(text);
                if (await cached(key)) { status.push('ready'); continue; }
                if (failed.has(key) && Date.now() - failed.get(key) < 60000) { status.push('failed'); continue; }
                enqueue(text, false);
                status.push('preparing');
            }
            res.json({ lines: texts, status });
        } catch (error) { next(error); }
    });

    // Play: instant when prepared; otherwise this line jumps the queue and the request waits for it.
    app.post('/api/speech-acts/speak', authenticate, async (req, res, next) => {
        const text = normalize(req.body?.text);
        if (!text) return res.status(400).json({ error: 'Write a line first.' });
        if (text.length > 1000) return res.status(400).json({ error: 'This line is too long to read aloud (1000 characters max).' });
        try {
            const key = keyOf(text);
            let wav = await cached(key);
            if (!wav) {
                // Do not hold the connection for a long queue (proxies cut idle requests): wait a short while, then
                // answer "preparing" and let the page ask again. The line keeps its place in the queue meanwhile.
                const job = enqueue(text, true);
                wav = await Promise.race([job, new Promise(resolve => setTimeout(resolve, options.waitMs || WAIT_MS, null))]);
                if (!wav) return res.status(202).json({ status: 'preparing' });
            }
            res.set('Content-Type', 'audio/wav').send(wav);
        } catch (error) {
            res.status(error.code === 'TTS_UNREACHABLE' ? 503 : 502).json({ error: error.message || 'Could not generate the voice.' });
        }
    });

    app.use('/api/speech-acts', (error, req, res, next) => {
        console.error('Speech Acts storage:', error.code || error.name);
        res.status(500).json({ error: 'Could not access Speech Acts. Try again.' });
    });
}

module.exports = { installSpeechActs };

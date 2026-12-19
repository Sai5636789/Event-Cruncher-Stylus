const { recordingContext } = require('./recordingContext');
const { speechActsText } = require('./speechActsText');
const { createHash, randomBytes } = require('node:crypto');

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

function installSpeechActs(app, db, workspaceAuth) {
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

    app.post('/api/speech-acts/import', authenticate, recordingContext, async (req, res, next) => {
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
            res.json({ imported: true, userId: req.speechActsUser, whatText: speechActsText(snapshot) });
        } catch (error) {
            if (connection) await connection.rollback().catch(() => {});
            next(error);
        } finally {
            if (connection) connection.release();
        }
    });

    app.post('/api/speech-acts/save', authenticate, recordingContext, async (req, res, next) => {
        const snapshot = readSnapshot(req.body);
        if (!snapshot) return res.status(400).json({ error: 'Invalid script dialogue.' });
        try {
            await ensureSchema();
            await db.execute(`INSERT INTO recording_tab_previews (workspace_id, context_id, snapshot) VALUES (?, ?, ?)
                ON DUPLICATE KEY UPDATE snapshot = VALUES(snapshot)`,
                [req.speechActsUser, req.recordingContext, JSON.stringify(snapshot)]);
            res.json({ saved: true });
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

    app.use('/api/speech-acts', (error, req, res, next) => {
        console.error('Speech Acts storage:', error.code || error.name);
        res.status(500).json({ error: 'Could not access Speech Acts. Try again.' });
    });
}

module.exports = { installSpeechActs };

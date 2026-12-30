const { randomUUID } = require('node:crypto');
const { lockedBy, LOCKED_MESSAGE } = require('./facesLock');
const { activityFor, actsText, changedLines } = require('./activityLog');
const { recordingContext } = require('./recordingContext');
// identity.guard verifies who is calling (university login, or the local-development session).
// This then maps that identity to its one workspace and rejects tabs that were opened for a different account.
function createWorkspaceAuth(db, identity) {
    const authenticate = async (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        try {
            const user = await identity.lookup(req);
            if (!user) return res.status(401).json({ error: 'Open your workspace from the sign-in page first.', code: 'WORKSPACE_LOGIN_REQUIRED', authMode: identity.mode });
            req.workspaceUser = user.id;
            // The expected-workspace header is a consistency check, never a credential: it stops an old tab
            // from reading or saving A's work after the browser has signed in as B.
            const expected = req.headers['x-ecs-workspace-user'];
            if ((expected && expected !== String(req.workspaceUser)) || (!['GET', 'HEAD'].includes(req.method) && !expected)) {
                return res.status(409).json({ error: 'Your account or workspace changed. Reload the page before continuing.', code: 'WORKSPACE_IDENTITY_CHANGED' });
            }
            return bindWorkspace(req, res, next);
        } catch { res.status(503).json({ error: 'Could not verify your workspace. Please try again.' }); }
    };
    return (req, res, next) => identity.guard(req, res, () => authenticate(req, res, next));
}
function bindWorkspace(req, res, next) {
    for (const value of [req.body?.user_id, req.body?.userId, req.query?.user_id, req.query?.userId, req.params?.userId]) {
        if (value !== undefined && String(value) !== String(req.workspaceUser)) return res.status(403).json({ error: 'This data belongs to a different workspace.' });
    }
    req.body = req.body || {};
    req.body.user_id = req.workspaceUser;
    req.body.userId = req.workspaceUser;
    req.query.user_id = String(req.workspaceUser);
    next();
}
function installWorkspaceRecordingStore(app, db, authenticate) {
    let ready;
    const ensure = () => ready || (ready = Promise.all([
        db.query(`CREATE TABLE IF NOT EXISTS workspace_recording_drafts (
            workspace_id INT PRIMARY KEY, data JSON NOT NULL, revision INT NOT NULL DEFAULT 0,
            FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
        ) ENGINE=InnoDB`),
        db.query(`CREATE TABLE IF NOT EXISTS recording_tab_drafts (
            workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, data JSON NOT NULL, revision INT NOT NULL DEFAULT 0,
            PRIMARY KEY (workspace_id, context_id),
            FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
        ) ENGINE=InnoDB`),
    ]).catch(error => { ready = null; throw error; }));
    app.get('/api/workspace/recording/previous', authenticate, async (req, res) => {
        try {
            await ensure();
            const [rows] = await db.execute('SELECT data FROM workspace_recording_drafts WHERE workspace_id = ?', [req.workspaceUser]);
            res.json({ data: rows[0] ? (typeof rows[0].data === 'string' ? JSON.parse(rows[0].data) : rows[0].data) : null });
        } catch { res.status(503).json({ error: 'Could not read the previous shared draft.' }); }
    });
    app.get('/api/workspace/recording', authenticate, recordingContext, async (req, res) => {
        try {
            await ensure();
            const data = { scriptId: 'script_' + randomUUID(), sentenceBankText: '', scriptText: '', scriptDraftLines: [], speechActs: [], savedSentences: [] };
            await db.execute('INSERT IGNORE INTO recording_tab_drafts (workspace_id, context_id, data, revision) VALUES (?, ?, ?, 0)', [req.workspaceUser, req.recordingContext, JSON.stringify(data)]);
            const [rows] = await db.execute('SELECT data, revision FROM recording_tab_drafts WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
            const [previous] = await db.execute('SELECT workspace_id FROM workspace_recording_drafts WHERE workspace_id = ?', [req.workspaceUser]);
            res.json({ userId: req.workspaceUser, contextId: req.recordingContext, data: typeof rows[0].data === 'string' ? JSON.parse(rows[0].data) : rows[0].data, revision: rows[0].revision, previousSharedDraft: !!previous.length });
        } catch { res.status(503).json({ error: 'Could not load your Recording Space.' }); }
    });
    app.put('/api/workspace/recording', authenticate, recordingContext, async (req, res) => {
        const { data, revision } = req.body;
        const text = (x, max) => typeof x === 'string' && x.length <= max;
        const id = x => typeof x === 'string' && /^[\w-]{1,128}$/.test(x);
        const validLines = rows => Array.isArray(rows) && rows.length <= 1000 && new Set(rows.map(x => x?.id)).size === rows.length && rows.every(x => x && id(x.id) && text(x.speaker, 255) && text(x.text, 10000) && (x.category === undefined || text(x.category, 100)));
        if (!data || !id(data.scriptId) || !text(data.sentenceBankText, 100000) || !text(data.scriptText, 100000) || !validLines(data.scriptDraftLines) || !validLines(data.speechActs) ||
            !Array.isArray(data.savedSentences) || data.savedSentences.length > 5000 || !data.savedSentences.every(x => x && id(x.id) && text(x.text, 12000) && text(x.assignment || '', 255) && text(x.savedAt || '', 64)) || !Number.isSafeInteger(revision) || revision < 0) return res.status(400).json({ error: 'Invalid Recording Space draft.' });
        const clean = { scriptId: data.scriptId, sentenceBankText: data.sentenceBankText, scriptText: data.scriptText,
            scriptDraftLines: data.scriptDraftLines, speechActs: data.speechActs, savedSentences: data.savedSentences };
        try {
            await ensure();
            // After the first Spin the Speech Acts are locked with the faces; the rest of the Recording Space (sentence bank,
            // saved sentences) still saves. The Speech Acts the server linked from the skit are what is stored, so an unchanged save passes.
            const [rows] = await db.execute('SELECT data FROM recording_tab_drafts WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
            const stored = rows[0] ? (typeof rows[0].data === 'string' ? JSON.parse(rows[0].data) : rows[0].data) : {};
            const before = actsText(stored.speechActs), after = actsText(clean.speechActs);
            if (before !== after && await lockedBy(db, req.workspaceUser, req.recordingContext)) return res.status(409).json({ error: LOCKED_MESSAGE, code: 'FACES_LOCKED' });
            const [result] = await db.execute("UPDATE recording_tab_drafts SET data = ?, revision = revision + 1 WHERE workspace_id = ? AND context_id = ? AND revision = ? AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.scriptId')) = ?", [JSON.stringify(clean), req.workspaceUser, req.recordingContext, revision, data.scriptId]);
            if (!result.affectedRows) return res.status(409).json({ error: 'This tab has a newer saved draft. Reload to load it. Your local draft is retained.' });
            // The Recording Space saves often: only a change to the Speech Acts is logged, and saves within 10 minutes become one entry.
            if (before !== after) await activityFor(db).fromRequest(req, { area: 'script', action: 'acts-saved', label: 'Speech Acts (Recording Space)', before, after,
                noteFor: (a, b) => `${changedLines(a, b)} line(s) changed`, merge: 'acts-recording' });
            res.json({ saved: true, revision: revision + 1 });
        } catch { res.status(503).json({ error: 'Could not save your Recording Space. Your draft remains in this browser.' }); }
    });
}
module.exports = { createWorkspaceAuth, bindWorkspace, installWorkspaceRecordingStore };

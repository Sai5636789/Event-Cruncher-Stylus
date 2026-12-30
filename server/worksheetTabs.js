const { recordingContext } = require('./recordingContext');
const { bindWorkspace } = require('./workspaceIsolation');
const { refuseWhenLocked } = require('./facesLock');
const { activityFor } = require('./activityLog');

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS worksheet_tab_answers (
        workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, face VARCHAR(8) NOT NULL,
        answer LONGTEXT NOT NULL, short_description LONGTEXT, long_description LONGTEXT,
        PRIMARY KEY (workspace_id, context_id, face),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
    ) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS worksheet_tab_files (
        id INT AUTO_INCREMENT PRIMARY KEY, workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL,
        face VARCHAR(8) NOT NULL, kind VARCHAR(8) NOT NULL,
        file_data LONGBLOB NOT NULL, file_name VARCHAR(255) NOT NULL, file_type VARCHAR(100) NOT NULL,
        INDEX (workspace_id, context_id, face, kind),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
    ) ENGINE=InnoDB`,
];
const FACES = ['who', 'what', 'when', 'where', 'why', 'how'];
const faceName = value => typeof value === 'string' ? value.replace(/_text$/, '') : '';

const FACE_LABEL = { who: 'Who?', what: 'What?', when: 'When?', where: 'Where?', why: 'Why?', how: 'How?' };
function installWorksheetTabs(app, db, authenticate, upload, protectUpload) {
    const log = activityFor(db);
    let ready;
    const ensure = () => ready || (ready = Promise.all(SCHEMA.map(sql => db.query(sql))).catch(error => { ready = null; throw error; }));
    const route = handler => async (req, res) => {
        try { await handler(req, res); }
        catch { if (!res.headersSent) res.status(503).json({ error: 'Could not access this tab’s worksheet. Please try again.' }); }
    };
    const scope = req => [req.workspaceUser, req.recordingContext];
    const validFace = (req, res, value) => {
        const face = faceName(value);
        if (!FACES.includes(face)) { res.status(400).json({ error: 'Invalid worksheet face.' }); return null; }
        return face;
    };
    const owner = (req, res) => {
        if (String(req.params.worksheetUserId) !== String(req.workspaceUser)) {
            res.status(403).json({ error: 'This data belongs to a different workspace.' }); return false;
        }
        return true;
    };
    app.use(['/api/avdata', '/api/avfiles', '/api/descfiles', '/api/face-descriptions'], authenticate, (req, res, next) => {
        // Embedded image/PDF requests cannot attach custom headers. The cookie still authenticates them.
        if (req.method === 'GET' && /^\/api\/(avfiles|descfiles)\/download\/\d+$/.test(req.originalUrl.split('?')[0]) && !req.headers['x-ecs-recording-context']) {
            req.headers['x-ecs-recording-context'] = req.query.tab;
        }
        recordingContext(req, res, next);
    }, async (req, res, next) => {
        try { await ensure(); next(); } catch { res.status(503).json({ error: 'Could not open this tab’s worksheets.' }); }
    });

    // After the first Spin the answers and attachments are locked. Saving an answer unchanged is still fine (the Spin saves first).
    const locked = refuseWhenLocked(db);
    const lockedUnlessSame = refuseWhenLocked(db, { unchanged: async req => {
        const face = faceName(req.body?.face);
        if (!FACES.includes(face)) return false;
        const [rows] = await db.execute('SELECT answer FROM worksheet_tab_answers WHERE workspace_id = ? AND context_id = ? AND face = ?', [...scope(req), face]);
        return (rows[0]?.answer ?? '') === (req.body.text ?? '');
    } });

    app.get('/api/avdata/:worksheetUserId', route(async (req, res) => {
        if (!owner(req, res)) return;
        const [rows] = await db.execute('SELECT face, answer FROM worksheet_tab_answers WHERE workspace_id = ? AND context_id = ?', scope(req));
        const data = { user_id: req.workspaceUser, ...Object.fromEntries(FACES.map(face => [face + '_text', ''])) };
        rows.forEach(row => { data[row.face + '_text'] = row.answer; });
        res.json(data);
    }));
    app.post('/api/avdata/update', lockedUnlessSame, route(async (req, res) => {
        const face = validFace(req, res, req.body.face);
        if (!face) return;
        const text = req.body.text ?? '';
        if (typeof text !== 'string' || text.length > 100000) return res.status(400).json({ error: 'Invalid worksheet answer.' });
        const [old] = await db.execute('SELECT answer FROM worksheet_tab_answers WHERE workspace_id = ? AND context_id = ? AND face = ?', [...scope(req), face]);
        const before = old[0]?.answer ?? '';
        await db.execute(`INSERT INTO worksheet_tab_answers (workspace_id, context_id, face, answer) VALUES (?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE answer = ?`, [...scope(req), face, text, text]);
        // An unchanged save (the Spin saves first) writes nothing to the log.
        if (before !== text) await log.fromRequest(req, { area: 'faces', action: 'answer', target: face, label: FACE_LABEL[face], before, after: text, merge: `answer:${face}` });
        res.json({ message: 'Worksheet saved for this tab.' });
    }));
    app.delete('/api/avdata/clear/:worksheetUserId', locked, route(async (req, res) => {
        if (!owner(req, res)) return;
        await db.execute("UPDATE worksheet_tab_answers SET answer = '' WHERE workspace_id = ? AND context_id = ?", scope(req));
        await db.execute("DELETE FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? AND kind = 'answer'", scope(req));
        await log.fromRequest(req, { area: 'faces', action: 'clear', label: 'All faces' });
        res.json({ message: 'This tab’s worksheet answers and attachments cleared.' });
    }));
    app.get('/api/avdata/files/:worksheetUserId/:worksheetFace', (req, res) => {
        if (!owner(req, res) || !validFace(req, res, req.params.worksheetFace)) return;
        res.status(404).json({ error: 'Use the worksheet attachment list.' });
    });
    app.delete('/api/avdata/delete-file', locked, route(async (req, res) => {
        const face = validFace(req, res, req.body.face);
        if (!face) return;
        const [result] = await db.execute("DELETE FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? AND face = ? AND kind = 'answer'", [...scope(req), face]);
        if (result.affectedRows) await log.fromRequest(req, { area: 'faces', action: 'file-removed', target: face, label: FACE_LABEL[face], before: `${result.affectedRows} file${result.affectedRows === 1 ? '' : 's'}` });
        res.json({ message: 'This tab’s attachments deleted.' });
    }));

    for (const endpoint of ['avfiles', 'descfiles']) {
        const isAnswer = endpoint === 'avfiles';
        app.post(`/api/${endpoint}/upload`, ...(isAnswer ? [locked] : []), ...protectUpload, upload.array('files', 10), bindWorkspace, route(async (req, res) => {
            const face = validFace(req, res, req.body.face);
            if (!face) return;
            const kind = isAnswer ? 'answer' : (req.body.desc_type || 'short');
            if (!['answer', 'short', 'long'].includes(kind) || (!isAnswer && kind === 'answer') || !req.files?.length) return res.status(400).json({ error: 'Invalid worksheet attachments.' });
            if (req.files.some(file => file.originalname.length > 255 || file.mimetype.length > 100)) return res.status(400).json({ error: 'Attachment name or type is too long.' });
            const values = req.files.map(file => [...scope(req), face, kind, file.buffer, file.originalname, file.mimetype]);
            await db.query('INSERT INTO worksheet_tab_files (workspace_id, context_id, face, kind, file_data, file_name, file_type) VALUES ?', [values]);
            await log.fromRequest(req, { area: 'faces', action: isAnswer ? 'file-added' : 'description-file-added', target: face, label: FACE_LABEL[face], after: req.files.map(file => file.originalname).join(', ') });
            res.json({ message: 'Attachments saved for this tab.' });
        }));
        const fileScope = req => [...scope(req), req.params.worksheetFileId];
        const kindFilter = isAnswer ? "kind = 'answer'" : "kind IN ('short', 'long')";
        app.get(`/api/${endpoint}/download/:worksheetFileId`, route(async (req, res) => {
            const [rows] = await db.execute(`SELECT file_data, file_name, file_type FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? AND id = ? AND ${kindFilter}`, fileScope(req));
            if (!rows.length) return res.status(404).json({ error: 'File not found in this tab.' });
            const file = rows[0];
            res.set('Content-Type', file.file_type || 'application/octet-stream');
            res.set('X-Content-Type-Options', 'nosniff');
            // ASCII fallback for old clients plus the RFC 5987 form so non-ASCII names are not shown percent-encoded.
            const fallback = String(file.file_name).replace(/[^\x20-\x7e]|["\\]/g, '_');
            res.set('Content-Disposition', `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(file.file_name)}`);
            res.send(file.file_data);
        }));
        app.delete(`/api/${endpoint}/delete/:worksheetFileId`, ...(isAnswer ? [locked] : []), route(async (req, res) => {
            const [found] = await db.execute(`SELECT face, file_name FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? AND id = ? AND ${kindFilter}`, fileScope(req));
            const [result] = await db.execute(`DELETE FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? AND id = ? AND ${kindFilter}`, fileScope(req));
            if (!result.affectedRows) return res.status(404).json({ error: 'File not found in this tab.' });
            await log.fromRequest(req, { area: 'faces', action: isAnswer ? 'file-removed' : 'description-file-removed', target: found[0]?.face, label: FACE_LABEL[found[0]?.face] || null, before: found[0]?.file_name || 'a file' });
            res.json({ message: 'Attachment deleted.' });
        }));
    }
    app.get('/api/avfiles/:worksheetUserId/:worksheetFace', route(async (req, res) => {
        if (!owner(req, res)) return;
        const face = validFace(req, res, req.params.worksheetFace);
        if (!face) return;
        const [rows] = await db.execute("SELECT id, file_name, file_type FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? AND face = ? AND kind = 'answer' ORDER BY id", [...scope(req), face]);
        res.json(rows);
    }));
    app.get('/api/descfiles/by-face/:worksheetFace/:type', route(async (req, res) => {
        const face = validFace(req, res, req.params.worksheetFace);
        if (!face) return;
        if (!['short', 'long'].includes(req.params.type)) return res.status(400).json({ error: 'Invalid description type.' });
        const [rows] = await db.execute('SELECT id, file_name, file_type FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? AND face = ? AND kind = ? ORDER BY id', [...scope(req), face, req.params.type]);
        res.json(rows);
    }));
    app.get('/api/face-descriptions/:worksheetFace', route(async (req, res) => {
        const face = validFace(req, res, req.params.worksheetFace);
        if (!face) return;
        const [rows] = await db.execute('SELECT short_description, long_description FROM worksheet_tab_answers WHERE workspace_id = ? AND context_id = ? AND face = ?', [...scope(req), face]);
        res.json({ face, short_description: rows[0]?.short_description || '', long_description: rows[0]?.long_description || '', is_locked: false, long_desc_locked: false });
    }));
    for (const type of ['short', 'long']) {
        app.post(`/api/face-descriptions/:worksheetFace/${type}`, route(async (req, res) => {
            const face = validFace(req, res, req.params.worksheetFace);
            if (!face) return;
            const column = `${type}_description`, value = req.body[column];
            if (typeof value !== 'string' || value.length > 100000) return res.status(400).json({ error: 'Invalid worksheet description.' });
            const [old] = await db.execute(`SELECT ${column} AS value FROM worksheet_tab_answers WHERE workspace_id = ? AND context_id = ? AND face = ?`, [...scope(req), face]);
            const before = old[0]?.value ?? '';
            await db.execute(`INSERT INTO worksheet_tab_answers (workspace_id, context_id, face, answer, ${column}) VALUES (?, ?, ?, '', ?)
                ON DUPLICATE KEY UPDATE ${column} = ?`, [...scope(req), face, value, value]);
            if (before !== value) await log.fromRequest(req, { area: 'faces', action: `${type}-description`, target: face, label: FACE_LABEL[face], before, after: value, merge: `${type}-description:${face}` });
            res.json({ message: 'Description saved for this tab.' });
        }));
    }
}
module.exports = { installWorksheetTabs, SCHEMA };

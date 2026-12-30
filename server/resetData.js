const fs = require('node:fs/promises');
const path = require('node:path');
const { STORED } = require('./draftPurge');

// Everything a signed-in person creates lives in these tables. Accounts themselves (workspaces) are never touched.
// [table, owner column, extra condition]
const OWNED = [
    ['narrative_projects', 'workspace_id'],         // narratives (simulation type 1); versions, pictures, Word/PDF records and log cascade from it
    ['cycle1_projects', 'workspace_id'],            // skit drafts; versions, audio/PPTX/MP4 records and tab links cascade from it
    ['cycle1_tabs', 'workspace_id'],
    ['worksheet_tab_answers', 'workspace_id'],
    ['worksheet_tab_files', 'workspace_id', "kind = 'answer'"], // the student's own attachments, not the instructor's face descriptions
    ['recording_tab_drafts', 'workspace_id'],
    ['recording_tab_previews', 'workspace_id'],
    ['workspace_recording_drafts', 'workspace_id'],
    ['tdp_recordings', 'user_id'],                  // the student's recorded voice takes
    ['draft_assignments', 'workspace_id'],         // which assignment each draft runs under
    ['skit_script_state', 'workspace_id'],         // whether each draft's script is built and complete
    ['ecs_entries', 'workspace_id'],               // the tagged entries of each Rule ON draft
    ['engine2_overrides', 'workspace_id'],         // the student's own changes to Engine 2's findings
    ['engine2_results', 'workspace_id'],            // the last worksheet check of each draft
    ['draft_activity', 'workspace_id'],             // the full log of each draft (item 6)
    ['draft_final', 'workspace_id'],                // final drafts and their packages (item 9)
    ['workspace_drafts', 'workspace_id'],
];
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;

function installResetData(app, db, authenticate, options = {}) {
    const env = options.env || process.env;
    const root = path.resolve(options.storageRoot || env.ECS_CYCLE1_STORAGE || path.join(__dirname, 'data/cycle1'));
    const missing = error => { if (error.code !== 'ER_NO_SUCH_TABLE') throw error; };

    // Stored files (audio, PPTX, MP4, uploaded images) that belong to the people being cleared.
    async function storedFiles(account) {
        const where = account === null ? '' : ' WHERE p.workspace_id = ?', params = account === null ? [] : [account];
        const keys = new Set();
        try {
            const [assets] = await db.execute(`SELECT a.storage_key FROM cycle1_assets a JOIN cycle1_projects p ON p.id = a.project_id${where}`, params);
            assets.forEach(row => row.storage_key && keys.add(row.storage_key));
            const [versions] = await db.execute(`SELECT JSON_EXTRACT(v.inputs, '$.imageRefs') AS refs FROM cycle1_versions v JOIN cycle1_projects p ON p.id = v.project_id${where}`, params);
            for (const row of versions) for (const ref of parse(row.refs) || []) if (ref?.storageKey) keys.add(ref.storageKey);
            // The student's recorded takes (take-<id>.wav).
            const [takes] = await db.execute(`SELECT t.storage_key FROM cycle1_takes t JOIN cycle1_projects p ON p.id = t.project_id${where}`, params);
            takes.forEach(row => row.storage_key && keys.add(row.storage_key));
        } catch (error) { missing(error); }
        try {
            const [narratives] = await db.execute(`SELECT id FROM narrative_projects${account === null ? '' : ' WHERE workspace_id = ?'}`, params);
            for (const row of narratives) for (const key of await require('./narrative').filesOf(db, row.id)) keys.add(key);
        } catch (error) { missing(error); }
        if (account !== null) for (const key of await require('./finalize').finalFiles(db, { workspaceId: account })) keys.add(key);
        else { try { const [rows] = await db.execute('SELECT zip_key FROM draft_final'); rows.forEach(row => row.zip_key && keys.add(row.zip_key)); } catch (error) { missing(error); } }
        return [...keys].filter(key => STORED.test(key));
    }
    async function busy(account) {
        try {
            const where = `busy_token IS NOT NULL AND busy_until > UTC_TIMESTAMP()${account === null ? '' : ' AND workspace_id = ?'}`, params = account === null ? [] : [account];
            const [rows] = await db.execute(`SELECT COUNT(*) AS n FROM cycle1_projects WHERE ${where}`, params);
            if (rows[0].n > 0) return true;
            try { const [narratives] = await db.execute(`SELECT COUNT(*) AS n FROM narrative_projects WHERE ${where}`, params); return narratives[0].n > 0; }
            catch (error) { missing(error); return false; }
        } catch (error) { missing(error); return false; }
    }
    // Returns how many rows were removed per table.
    async function wipe(account) {
        const keys = await storedFiles(account);
        const removed = {};
        for (const [table, column, extra] of OWNED) {
            const clauses = [account === null ? null : `${column} = ?`, extra || null].filter(Boolean);
            try {
                const [result] = await db.execute(`DELETE FROM ${table}${clauses.length ? ' WHERE ' + clauses.join(' AND ') : ''}`, account === null ? [] : [account]);
                removed[table] = result.affectedRows;
            } catch (error) { missing(error); }
        }
        let files = 0;
        for (const key of keys) { await fs.unlink(path.join(root, key)).then(() => { files++; }).catch(() => {}); }
        return { removed, files };
    }

    const route = handler => async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try { await handler(req, res); }
        catch (error) { console.error('Reset data:', error.code || error.name); if (!res.headersSent) res.status(500).json({ error: 'Could not clear the data. Please try again.' }); }
    };

    // The signed-in person clears their own worksheets, Spin drafts, recordings and generated audio/PPTX/MP4 files.
    app.post('/api/workspace/reset', authenticate, route(async (req, res) => {
        if (req.body?.confirm !== 'CLEAR') return res.status(400).json({ error: 'Confirm to clear your data.' });
        if (await busy(req.workspaceUser)) return res.status(409).json({ error: 'A skit is being generated. Wait for it to finish, then try again.' });
        res.json({ cleared: true, ...await wipe(req.workspaceUser) });
    }));

    // Local development only (same rule as the dashboard): clears every student's data. Production has no instructor role yet.
    app.post('/api/admin/reset-all-students', route(async (req, res) => {
        if (env.NODE_ENV === 'production' || env.ECS_LOCAL_ADMIN !== 'true') return res.status(403).json({ error: 'Clearing all students is enabled only for local development.' });
        const origin = req.get('Origin');
        if (!['localhost:4000', '127.0.0.1:4000', 'server:4000'].includes(req.get('Host')) ||
            (origin && !['http://localhost:3000', 'http://127.0.0.1:3000'].includes(origin)) || req.get('Sec-Fetch-Site') === 'cross-site') {
            return res.status(403).json({ error: 'Open the dashboard at http://localhost:3000/admin.' });
        }
        if (req.body?.confirm !== 'CLEAR ALL STUDENTS') return res.status(400).json({ error: 'Type CLEAR ALL STUDENTS to confirm.' });
        if (await busy(null)) return res.status(409).json({ error: 'A skit is being generated. Wait for it to finish, then try again.' });
        const result = await wipe(null);
        await fs.rm(path.join(root, 'speech-cache'), { recursive: true, force: true }).catch(() => {});
        res.json({ cleared: true, ...result });
    }));
}
module.exports = { installResetData };

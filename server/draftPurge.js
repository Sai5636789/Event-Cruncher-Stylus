const fs = require('node:fs/promises');
const path = require('node:path');

// Everything a draft saves, keyed by (workspace, draft id). Its skit (cycle1_projects) and the voice takes are
// removed separately below, because a skit can be opened in more than one draft.
const DRAFT_TABLES = ['worksheet_tab_answers', 'worksheet_tab_files', 'recording_tab_drafts', 'recording_tab_previews',
    'cycle1_tabs', 'draft_assignments', 'skit_script_state', 'ecs_entries', 'engine2_results', 'engine2_overrides', 'draft_activity', 'draft_final'];
// Only files ECS itself named: audio, PPTX, MP4, pictures, recorded takes and video pieces.
const STORED = /^((take-)?[a-f0-9-]{36}\.(wav|pptx|mp4|png|jpg|docx|pdf)|final-[a-f0-9-]{36}\.zip)$/;   // final-<id>.zip: the final package (finalize.js)
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const missing = error => { if (error.code !== 'ER_NO_SUCH_TABLE') throw error; };
const list = ids => ids.map(() => '?').join(', ');

class DraftBusy extends Error {}

// Stored files of these skits.
async function skitFiles(db, projectIds) {
    if (!projectIds.length) return [];
    const keys = new Set();
    const read = async (sql, each) => { try { const [rows] = await db.query(sql, projectIds); rows.forEach(each); } catch (error) { missing(error); } };
    await read(`SELECT storage_key FROM cycle1_assets WHERE project_id IN (${list(projectIds)})`, row => row.storage_key && keys.add(row.storage_key));
    await read(`SELECT storage_key FROM cycle1_takes WHERE project_id IN (${list(projectIds)})`, row => row.storage_key && keys.add(row.storage_key));
    await read(`SELECT JSON_EXTRACT(inputs, '$.imageRefs') AS refs FROM cycle1_versions WHERE project_id IN (${list(projectIds)})`,
        row => (parse(row.refs) || []).forEach(ref => ref?.storageKey && keys.add(ref.storageKey)));
    return [...keys].filter(key => STORED.test(key));
}

// Removes one draft and everything it saved: worksheets, attachments, the Recording Space script and its recorded
// voice takes, the skit with its versions, draft voices, PPTX and MP4 files, and the narrative with its pictures, Word and PDF. A skit that another of the person's
// live drafts still has open is kept. Safe to repeat: the draft row goes last, so a half-finished purge is finished
// by the next storage cleanup.
async function purgeDraft(db, root, workspaceId, contextId) {
    let projects = [];
    try {
        const [rows] = await db.query(`SELECT t.project_id FROM cycle1_tabs t WHERE t.workspace_id = ? AND t.context_id = ?
            AND NOT EXISTS (SELECT 1 FROM cycle1_tabs o JOIN workspace_drafts d ON d.workspace_id = o.workspace_id AND d.id = o.context_id
                WHERE o.project_id = t.project_id AND o.context_id <> t.context_id AND d.deleted_at IS NULL)`, [workspaceId, contextId]);
        projects = rows.map(row => row.project_id);
    } catch (error) { missing(error); }
    if (projects.length) {
        const [busy] = await db.query(`SELECT 1 FROM cycle1_projects WHERE id IN (${list(projects)}) AND busy_token IS NOT NULL AND busy_until > UTC_TIMESTAMP() LIMIT 1`, projects);
        if (busy.length) throw new DraftBusy('A skit of this draft is being generated.');
    }
    // The draft's narrative (simulation type 1): one per draft, with its pictures and Word/PDF files.
    let narrative = null;
    try {
        const [rows] = await db.query('SELECT id, busy_token IS NOT NULL AND busy_until > UTC_TIMESTAMP() AS busy FROM narrative_projects WHERE workspace_id = ? AND context_id = ?', [workspaceId, contextId]);
        narrative = rows[0] || null;
    } catch (error) { missing(error); }
    if (narrative && Number(narrative.busy)) throw new DraftBusy('The narrative of this draft is being made.');
    // The Recording Space keeps its takes per script; a draft's script id is its own, or cycle1_<skit> for a skit.
    const scripts = new Set(projects.map(id => 'cycle1_' + id));
    try {
        const [rows] = await db.query(`SELECT JSON_UNQUOTE(JSON_EXTRACT(data, '$.scriptId')) AS script FROM recording_tab_drafts r WHERE workspace_id = ? AND context_id = ?
            AND NOT EXISTS (SELECT 1 FROM recording_tab_drafts o JOIN workspace_drafts d ON d.workspace_id = o.workspace_id AND d.id = o.context_id
                WHERE o.workspace_id = r.workspace_id AND o.context_id <> r.context_id AND d.deleted_at IS NULL
                AND JSON_UNQUOTE(JSON_EXTRACT(o.data, '$.scriptId')) = JSON_UNQUOTE(JSON_EXTRACT(r.data, '$.scriptId')))`, [workspaceId, contextId]);
        rows.forEach(row => row.script && scripts.add(row.script));
    } catch (error) { missing(error); }
    const files = await skitFiles(db, projects);
    if (narrative) files.push(...await require('./narrative').filesOf(db, narrative.id));
    files.push(...await require('./finalize').finalFiles(db, { workspaceId, contextId }));

    const removed = {};
    const remove = async (name, sql, params) => {
        try { const [result] = await db.query(sql, params); if (result.affectedRows) removed[name] = (removed[name] || 0) + result.affectedRows; } catch (error) { missing(error); }
    };
    if (scripts.size) await remove('tdp_recordings', `DELETE FROM tdp_recordings WHERE user_id = ? AND script_id IN (${list([...scripts])})`, [workspaceId, ...scripts]);
    for (const table of DRAFT_TABLES) await remove(table, `DELETE FROM ${table} WHERE workspace_id = ? AND context_id = ?`, [workspaceId, contextId]);
    // Versions, assets, takes, log and operations go with the skit (ON DELETE CASCADE).
    if (narrative) await remove('narrative_projects', 'DELETE FROM narrative_projects WHERE workspace_id = ? AND id = ?', [workspaceId, narrative.id]);
    if (projects.length) await remove('cycle1_projects', `DELETE FROM cycle1_projects WHERE workspace_id = ? AND id IN (${list(projects)})`, [workspaceId, ...projects]);
    let fileCount = 0;
    for (const key of files) await fs.unlink(path.join(root, key)).then(() => { fileCount++; }).catch(() => {});
    await remove('workspace_drafts', 'DELETE FROM workspace_drafts WHERE workspace_id = ? AND id = ?', [workspaceId, contextId]);
    return { removed, files: fileCount };
}

// Every draft that was deleted but whose data is still there (deleted before this existed, or interrupted).
async function purgeDeletedDrafts(db, root, log = console) {
    let drafts = [];
    try { [drafts] = await db.query('SELECT workspace_id, id FROM workspace_drafts WHERE deleted_at IS NOT NULL LIMIT 500'); } catch (error) { missing(error); }
    let purged = 0, files = 0;
    for (const draft of drafts) {
        try { const result = await purgeDraft(db, root, draft.workspace_id, draft.id); purged++; files += result.files; }
        catch (error) { if (!(error instanceof DraftBusy)) log.error('Deleted draft not cleared:', error.code || error.name); }
    }
    return { drafts: purged, files };
}

module.exports = { purgeDraft, purgeDeletedDrafts, skitFiles, DraftBusy, STORED };

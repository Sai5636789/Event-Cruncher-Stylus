// The full log of a draft (item 6): everything done in one draft tab, from the first face answer on. It belongs to the
// draft (account + tab), not to the skit or narrative project, so the faces can be logged before the first Spin. The
// skit's and the narrative's own logs (cycle1_log, narrative_log: Spin, approve, edits, versions) stay where they are
// and are read together with this one, in time order. Every entry says who did it, so a shared group draft later
// shows each member. Audio is never stored here: a recording is logged as an event (line, length), nothing more.
const AREAS = ['faces', 'script', 'draft', 'report', 'recordings', 'files', 'comments'];
const TEXT_CAP = 2000;           // before and after text, each
const MERGE_MINUTES = 10;        // repeated saves of the same thing by the same person become one entry
const PAGE = 100;
const SCHEMA = `CREATE TABLE IF NOT EXISTS draft_activity (
    id BIGINT AUTO_INCREMENT PRIMARY KEY, workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, actor_id INT NOT NULL,
    area VARCHAR(16) NOT NULL, action VARCHAR(24) NOT NULL, target VARCHAR(80) NULL, label VARCHAR(200) NULL,
    before_text TEXT NULL, after_text TEXT NULL, note VARCHAR(500) NULL, version INT NULL, merge_key VARCHAR(120) NULL,
    created_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3), updated_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3),
    INDEX (workspace_id, context_id, id),
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB`;

const cap = (value, size = TEXT_CAP) => {
    if (value === undefined || value === null) return null;
    const text = String(value);
    return text.length > size ? text.slice(0, size - 1) + '…' : text;
};

function createActivityLog(db) {
    let ready;
    const ensure = () => ready || (ready = db.query(SCHEMA).catch(error => { ready = null; throw error; }));

    // One entry. `merge` (a key such as "answer:who") folds a save into the draft's newest entry when that entry is the
    // same thing, by the same person, changed in the last 10 minutes: its "before" stays, its "after" becomes this one.
    // A change undone that way (after equals before) removes the entry. Logging never stops the student's save:
    // a failed write is reported in the server log and the save goes on.
    // `noteFor(before, after)` (optional) writes the note from the entry's own before and after, so a merged entry's note
    // ("3 line(s) changed") counts from its first save.
    async function record({ workspaceId, contextId, actorId, area, action, target = null, label = null, before = null, after = null, note = null, noteFor = null, version = null, merge = null }) {
        if (!workspaceId || !contextId || !AREAS.includes(area)) return;
        try {
            await ensure();
            const row = [cap(target, 80), cap(label, 200), cap(before), cap(after), cap(noteFor ? noteFor(before ?? '', after ?? '') : note, 500), version ?? null];
            if (merge) {
                const [[last]] = await db.execute(`SELECT id, actor_id, merge_key, before_text, updated_at > NOW(3) - INTERVAL ${MERGE_MINUTES} MINUTE AS recent
                    FROM draft_activity WHERE workspace_id = ? AND context_id = ? ORDER BY id DESC LIMIT 1`, [workspaceId, contextId]);
                if (last && last.merge_key === merge && Number(last.actor_id) === Number(actorId) && Number(last.recent)) {
                    if ((last.before_text ?? null) === row[3]) await db.execute('DELETE FROM draft_activity WHERE id = ?', [last.id]);
                    else await db.execute('UPDATE draft_activity SET after_text = ?, label = ?, note = ?, version = ?, updated_at = NOW(3) WHERE id = ?', [row[3], row[1], noteFor ? cap(noteFor(last.before_text ?? '', after ?? ''), 500) : row[4], row[5], last.id]);
                    return;
                }
            }
            await db.execute(`INSERT INTO draft_activity (workspace_id, context_id, actor_id, area, action, target, label, before_text, after_text, note, version, merge_key)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [workspaceId, contextId, actorId, area, action, ...row, merge]);
        } catch (error) { console.error('Activity log:', error.code || error.name, area, action); }
    }
    // For work that belongs to a skit project but runs outside a request with a tab (takes imported from the Recording
    // Space): the entry goes to each draft tab linked to that project.
    async function forProject(projectId, workspaceId, entry) {
        try {
            const [tabs] = await db.execute('SELECT context_id FROM cycle1_tabs WHERE project_id = ? AND workspace_id = ?', [projectId, workspaceId]);
            for (const tab of tabs) await record({ workspaceId, contextId: tab.context_id, actorId: workspaceId, ...entry });
        } catch (error) { console.error('Activity log:', error.code || error.name, entry.area, entry.action); }
    }
    // The same, from a request that has passed authenticate and recordingContext.
    const fromRequest = (req, entry) => record({ workspaceId: req.workspaceUser, contextId: req.recordingContext, actorId: req.workspaceUser, ...entry });

    // Newest first, PAGE at a time. `cursor` is the `next` of the previous page; `area` filters ('draft' includes the
    // skit's and narrative's own logs).
    async function list(workspaceId, contextId, { cursor = null, area = null } = {}) {
        await ensure();
        const own = `SELECT 'a' AS src, id, actor_id AS editorId, area, action, target, label, NULL AS field, before_text AS \`before\`, after_text AS \`after\`, note, version, updated_at AS at
            FROM draft_activity WHERE workspace_id = ? AND context_id = ?`;
        const skit = `SELECT 's', l.id, l.editor_id, 'draft', l.action, l.slide_key, l.slide_label, l.field, l.before_text, l.after_text, l.note, l.version, l.created_at
            FROM cycle1_log l JOIN cycle1_tabs t ON t.project_id = l.project_id WHERE t.workspace_id = ? AND t.context_id = ?`;
        const narrative = `SELECT 'n', l.id, l.editor_id, 'draft', l.action, l.section_key, l.section_label, l.field, l.before_text, l.after_text, l.note, l.version, l.created_at
            FROM narrative_log l JOIN narrative_projects p ON p.id = l.project_id WHERE p.workspace_id = ? AND p.context_id = ?`;
        const after = parseCursor(cursor);
        const run = async parts => {
            const where = [], params = parts.flatMap(() => [workspaceId, contextId]);
            if (after) { where.push('(x.at < ? OR (x.at = ? AND (x.src < ? OR (x.src = ? AND x.id < ?))))'); params.push(after.at, after.at, after.src, after.src, after.id); }
            if (area) { where.push('x.area = ?'); params.push(area); }
            const [rows] = await db.query(`SELECT x.*, DATE_FORMAT(x.at, '%Y-%m-%d %H:%i:%s.%f') AS cursorAt FROM (${parts.join(' UNION ALL ')}) x
                ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY x.at DESC, x.src DESC, x.id DESC LIMIT ${PAGE + 1}`, params);
            return rows;
        };
        let rows;
        try { rows = await run([own, skit, narrative]); }
        catch (error) {
            // A server that has not made the skit or narrative tables yet (they are created when first used).
            if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
            rows = await run([own]);
        }
        const page = rows.slice(0, PAGE), last = page[page.length - 1];
        return {
            entries: page.map(({ src, cursorAt, ...row }) => ({ ...row, id: `${src}${row.id}`, kind: src === 's' ? 'skit' : src === 'n' ? 'narrative' : 'activity', editorId: Number(row.editorId) })),
            next: rows.length > PAGE && last ? `${last.cursorAt}|${last.src}|${last.id}` : null,
        };
    }
    return { record, fromRequest, forProject, list, ensure };
}

function parseCursor(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6})\|([asn])\|(\d{1,19})$/.exec(value);
    return match ? { at: match[1], src: match[2], id: match[3] } : null;
}

// One log per database handle, so every module that writes to it shares the same table check.
const logs = new WeakMap();
function activityFor(db) {
    if (!logs.has(db)) logs.set(db, createActivityLog(db));
    return logs.get(db);
}

// GET /api/drafts/log: the full log of the student's current draft tab.
function installActivityLog(app, log, { authenticate, recordingContext }) {
    app.get('/api/drafts/log', authenticate, recordingContext, async (req, res) => {
        const area = typeof req.query.area === 'string' && AREAS.includes(req.query.area) ? req.query.area : null;
        try { res.json({ ...(await log.list(req.workspaceUser, req.recordingContext, { cursor: req.query.cursor, area })), you: req.workspaceUser }); }
        catch (error) { console.error('Activity log:', error.code || error.name, 'list'); res.status(503).json({ error: 'Could not load the log. Please try again.' }); }
    });
}

// Words in a text, for "35 → 48 words" next to a changed answer.
const wordCount = text => String(text || '').trim().split(/\s+/).filter(Boolean).length;
// Speech Acts as one text per line ("Hans: Hallo!"), for before and after, and how many lines changed.
const actsText = acts => (Array.isArray(acts) ? acts : []).map(act => `${String(act?.speaker || '').trim()}: ${String(act?.text || '').trim()}`).join('\n');
function changedLines(before, after) {
    const a = before ? before.split('\n') : [], b = after ? after.split('\n') : [];
    let changed = Math.abs(a.length - b.length);
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) changed++;
    return changed;
}

module.exports = { activityFor, createActivityLog, installActivityLog, AREAS, TEXT_CAP, MERGE_MINUTES, SCHEMA, wordCount, actsText, changedLines, parseCursor };

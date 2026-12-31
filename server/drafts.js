const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { recordingContext, CONTEXT } = require('./recordingContext');
const { purgeDraft, DraftBusy } = require('./draftPurge');

const MAX_DRAFTS = 200;
// Every table that stores a draft's content, keyed by (workspace, draft id).
const CONTEXT_TABLES = ['worksheet_tab_answers', 'worksheet_tab_files', 'recording_tab_drafts', 'recording_tab_previews', 'cycle1_tabs'];
const validTitle = value => typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= 80;

// A draft is one saved piece of work (worksheets + Recording Space + Cycle 1) that belongs to the signed-in
// account, like a conversation in Claude: any tab or device can list it, open it by link, rename it or delete it.
function installDrafts(app, db, authenticate, options = {}) {
    const root = path.resolve(options.storageRoot || process.env.ECS_CYCLE1_STORAGE || path.join(__dirname, 'data/cycle1'));
    let ready;
    const ensure = () => ready || (ready = (async () => {
        await db.query(`CREATE TABLE IF NOT EXISTS workspace_drafts (
            workspace_id INT NOT NULL, id CHAR(36) NOT NULL, title VARCHAR(80) NOT NULL DEFAULT 'Untitled draft',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            deleted_at TIMESTAMP NULL, PRIMARY KEY (workspace_id, id), INDEX (workspace_id, deleted_at, updated_at),
            FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
        ) ENGINE=InnoDB`);
        // Work saved before drafts existed (one set per browser tab) becomes a draft of its account. Safe to repeat.
        for (const table of CONTEXT_TABLES) {
            try {
                await db.query(`INSERT IGNORE INTO workspace_drafts (workspace_id, id, title) SELECT DISTINCT workspace_id, context_id, 'Earlier draft' FROM ${table}`);
            } catch (error) { if (error.code !== 'ER_NO_SUCH_TABLE') throw error; }
        }
    })().catch(error => { ready = null; throw error; }));

    // Every request that names a draft must name one of this account's live drafts.
    recordingContext.useVerifier(async req => {
        await ensure();
        const [rows] = await db.execute('SELECT 1 FROM workspace_drafts WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL', [req.workspaceUser, req.recordingContext]);
        if (!rows.length) return false;
        if (!['GET', 'HEAD'].includes(req.method)) db.execute('UPDATE workspace_drafts SET updated_at = CURRENT_TIMESTAMP WHERE workspace_id = ? AND id = ?', [req.workspaceUser, req.recordingContext]).catch(() => {});
        return true;
    });

    const route = handler => async (req, res) => {
        try { await ensure(); await handler(req, res); }
        catch { if (!res.headersSent) res.status(503).json({ error: 'Could not access your drafts. Please try again.' }); }
    };
    const present = row => ({ id: row.id, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at });
    const draftId = (req, res) => CONTEXT.test(req.params.id) ? req.params.id : (res.status(404).json({ error: 'Draft not found.' }), null);

    // Which course (assignment) each draft belongs to, so a student in several courses can tell their drafts apart.
    // The assignment tables are created by assignments.js; if they are not there yet, drafts simply show no course.
    async function courses(workspaceId) {
        try {
            await app.locals.assignmentsReady?.();
            const [rows] = await db.execute(`SELECT d.context_id, a.id, a.name, a.\`rule\` AS rule FROM draft_assignments d JOIN ecs_assignments a ON a.id = d.assignment_id
                WHERE d.workspace_id = ? AND a.archived = 0`, [workspaceId]);
            return new Map(rows.map(row => [row.context_id, { id: row.id, name: row.name, rule: row.rule }]));
        } catch { return new Map(); }
    }
    app.get('/api/drafts', authenticate, route(async (req, res) => {
        const [rows] = await db.execute(`SELECT id, title, created_at, updated_at FROM workspace_drafts
            WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC, created_at DESC LIMIT ${MAX_DRAFTS}`, [req.workspaceUser]);
        const byDraft = await courses(req.workspaceUser);
        res.json({ drafts: rows.map(row => ({ ...present(row), course: byDraft.get(row.id) || null })) });
    }));
    app.post('/api/drafts', authenticate, route(async (req, res) => {
        let title = req.body?.title;
        if (title !== undefined && !validTitle(title)) return res.status(400).json({ error: 'Give the draft a name of 1–80 characters.' });
        if (title === undefined) {
            // Unnamed drafts are numbered, so they can be told apart in the list: the next number after the highest in use.
            const [named] = await db.execute("SELECT title FROM workspace_drafts WHERE workspace_id = ? AND deleted_at IS NULL AND title LIKE 'Untitled draft%'", [req.workspaceUser]);
            const used = named.map(row => /^Untitled draft(?: (\d+))?$/.exec(row.title)).filter(Boolean).map(m => Number(m[1] || 1));
            title = `Untitled draft ${Math.max(0, ...used) + 1}`;
        }
        const [[{ total }]] = await db.execute('SELECT COUNT(*) AS total FROM workspace_drafts WHERE workspace_id = ? AND deleted_at IS NULL', [req.workspaceUser]);
        if (total >= MAX_DRAFTS) return res.status(409).json({ error: `You can keep up to ${MAX_DRAFTS} drafts. Delete one first.` });
        const id = randomUUID();
        let course = req.body?.assignmentId;
        if (course !== undefined && course !== null && (typeof course !== 'string' || !/^[a-f0-9-]{36}$/.test(course))) return res.status(400).json({ error: 'Choose a course from the list.' });
        const enrolment = app.locals.studentCourses;
        // A student's new drafts are in their own course; naming another course is refused.
        if (!course && enrolment) course = await enrolment.studentCourse(req.workspaceUser);
        if (course) {
            await app.locals.assignmentsReady?.();
            const [found] = await db.execute('SELECT 1 FROM ecs_assignments WHERE id = ? AND archived = 0', [course]);
            if (!found.length) return res.status(404).json({ error: 'That course is no longer available.' });
            if (enrolment && !(await enrolment.claimCourse(req.workspaceUser, course))) return res.status(403).json(enrolment.OTHER_COURSE);
        }
        await db.execute('INSERT INTO workspace_drafts (workspace_id, id, title) VALUES (?, ?, ?)', [req.workspaceUser, id, title.trim()]);
        if (course) {
            // A draft started "in a course" must not be left behind without one.
            try { await db.execute('INSERT INTO draft_assignments (workspace_id, context_id, assignment_id) VALUES (?, ?, ?)', [req.workspaceUser, id, course]); }
            catch (error) { await db.execute('DELETE FROM workspace_drafts WHERE workspace_id = ? AND id = ?', [req.workspaceUser, id]).catch(() => {}); throw error; }
        }
        const [rows] = await db.execute('SELECT id, title, created_at, updated_at FROM workspace_drafts WHERE workspace_id = ? AND id = ?', [req.workspaceUser, id]);
        res.status(201).json({ draft: { ...present(rows[0]), course: (await courses(req.workspaceUser)).get(id) || null } });
    }));
    app.put('/api/drafts/:id', authenticate, route(async (req, res) => {
        const id = draftId(req, res); if (!id) return;
        if (!validTitle(req.body?.title)) return res.status(400).json({ error: 'Give the draft a name of 1–80 characters.' });
        const [result] = await db.execute('UPDATE workspace_drafts SET title = ? WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL', [req.body.title.trim(), req.workspaceUser, id]);
        if (!result.affectedRows) return res.status(404).json({ error: 'Draft not found.' });
        res.json({ renamed: true, id, title: req.body.title.trim() });
    }));
    // Deleting ends access to the draft at once, then removes everything it saved: worksheets, attachments,
    // recorded voice takes, the skit, its draft voices, PPTX and MP4 files. It cannot be undone. If its skit is
    // being generated right now, the rest is removed by the next storage cleanup.
    app.delete('/api/drafts/:id', authenticate, route(async (req, res) => {
        const id = draftId(req, res); if (!id) return;
        // A final draft is handed-in work: it is deleted only after Unlock (server/finalize.js).
        const final = await require('./finalize').finalOf(db, req.workspaceUser, id);
        if (final) return res.status(409).json({ error: `This draft is final (version ${final.version}). Unlock it before deleting it.`, code: 'DRAFT_FINAL' });
        const [result] = await db.execute('UPDATE workspace_drafts SET deleted_at = CURRENT_TIMESTAMP WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL', [req.workspaceUser, id]);
        if (!result.affectedRows) return res.status(404).json({ error: 'Draft not found.' });
        let cleared = true;
        try { await purgeDraft(db, root, req.workspaceUser, id); }
        catch (error) { cleared = false; if (!(error instanceof DraftBusy)) console.error('Draft data not cleared yet:', error.code || error.name); }
        res.json({ deleted: true, id, cleared });
    }));
    return { ensure };
}
module.exports = { installDrafts, MAX_DRAFTS };

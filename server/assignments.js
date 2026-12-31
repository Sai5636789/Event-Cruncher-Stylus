const { randomUUID } = require('node:crypto');
const { recordingContext } = require('./recordingContext');
const { DISPLAY_ONLY, SPIN_DEFAULTS, RULES, SIMULATION_TYPES, TYPE_IDS, typeOf, normalizeSpinSettings, normalizeRequirements, emptyRequirements, scoringOf } = require('./ecsRule/settings');

const MAX_ASSIGNMENTS = 50;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const DEFAULT_ASSIGNMENT = Object.freeze({ id: null, name: 'Default (no assignment chosen)', rule: 'off', settings: SPIN_DEFAULTS, requirements: emptyRequirements(), version: 1, locked: false, corpus: null });

// An assignment is one way of running the ECS for a class: the rule switch (ON for historical simulations,
// OFF for the German skits) and the manager's spin settings. A student's draft is tied to one assignment.
//
// Locking: the first time a student's work is scored under an assignment (a skit spin, a worksheet check or an Engine 2 check of entries)
// that version locks. Its rule, scoring settings, requirements and the corpus map are saved as a snapshot. Changing any of them later
// makes a new version for new drafts; drafts that already started keep the version they started with. Display-only settings and the
// name stay editable.
// A student belongs to one course: the first course they choose is theirs (student_courses), so they only ever see that
// course's questions. To change it they send a request, which an administrator accepts or rejects (course_change_requests).
function installAssignments(app, db, { adminGuard, authenticate, loadCorpusMap = async () => ({ answers: {} }), removeDraft = null }) {
    let ready;
    const ensure = () => ready || (ready = (async () => {
        await db.query(`CREATE TABLE IF NOT EXISTS ecs_assignments (
            id CHAR(36) PRIMARY KEY, name VARCHAR(80) NOT NULL, \`rule\` VARCHAR(3) NOT NULL DEFAULT 'off', settings JSON NOT NULL,
            archived TINYINT(1) NOT NULL DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            INDEX (archived, name)) ENGINE=InnoDB`);
        // Added later: safe to repeat.
        for (const sql of ['ALTER TABLE ecs_assignments ADD COLUMN version INT NOT NULL DEFAULT 1', 'ALTER TABLE ecs_assignments ADD COLUMN locked_at TIMESTAMP NULL',
            'ALTER TABLE ecs_assignments ADD COLUMN requirements JSON NULL']) {
            try { await db.query(sql); } catch (error) { if (error.code !== 'ER_DUP_FIELDNAME') throw error; }
        }
        await db.query(`CREATE TABLE IF NOT EXISTS ecs_assignment_versions (
            assignment_id CHAR(36) NOT NULL, version INT NOT NULL, \`rule\` VARCHAR(3) NOT NULL, settings JSON NOT NULL, requirements JSON NOT NULL, corpus JSON NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (assignment_id, version)) ENGINE=InnoDB`);
        await db.query(`CREATE TABLE IF NOT EXISTS draft_assignments (
            workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, assignment_id CHAR(36) NOT NULL,
            PRIMARY KEY (workspace_id, context_id),
            FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB`);
        try { await db.query('ALTER TABLE draft_assignments ADD COLUMN version INT NULL'); } catch (error) { if (error.code !== 'ER_DUP_FIELDNAME') throw error; }
        await db.query(`CREATE TABLE IF NOT EXISTS student_courses (
            workspace_id INT PRIMARY KEY, assignment_id CHAR(36) NOT NULL, chosen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB`);
        await db.query(`CREATE TABLE IF NOT EXISTS course_change_requests (
            id INT AUTO_INCREMENT PRIMARY KEY, workspace_id INT NOT NULL, login VARCHAR(256) NOT NULL,
            from_id CHAR(36) NOT NULL, to_id CHAR(36) NOT NULL, reason VARCHAR(300) NOT NULL DEFAULT '',
            status VARCHAR(8) NOT NULL DEFAULT 'pending', seen TINYINT(1) NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, decided_at TIMESTAMP NULL, INDEX (status), INDEX (workspace_id),
            FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB`);
    })().catch(error => { ready = null; throw error; }));
    const route = handler => async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try { await ensure(); await handler(req, res); }
        catch (error) { console.error('Assignments:', error.code || error.name); if (!res.headersSent) res.status(503).json({ error: 'Could not access assignments. Please try again.' }); }
    };
    const present = row => ({ id: row.id, name: row.name, rule: row.rule, settings: { ...SPIN_DEFAULTS, ...parse(row.settings) },
        requirements: normalizeRequirements(parse(row.requirements)) || emptyRequirements(), version: row.version || 1, locked: !!row.locked_at, corpus: null, updatedAt: row.updated_at });

    // The assignment a draft runs under, as it is for THIS draft: a locked version (or the version the draft started with) comes from its
    // snapshot, including the corpus map it locked with. A draft with none (or an archived one) runs with the defaults: Rule OFF.
    async function assignmentFor(workspaceId, contextId) {
        await ensure();
        const [rows] = await db.execute(`SELECT a.*, d.version AS pinned FROM draft_assignments d JOIN ecs_assignments a ON a.id = d.assignment_id
            WHERE d.workspace_id = ? AND d.context_id = ? AND a.archived = 0`, [workspaceId, contextId]);
        if (!rows.length) return { ...DEFAULT_ASSIGNMENT };
        const live = present(rows[0]);
        const version = rows[0].pinned && rows[0].pinned !== live.version ? rows[0].pinned : (live.locked ? live.version : null);
        if (version === null) return live;
        const [snaps] = await db.execute('SELECT * FROM ecs_assignment_versions WHERE assignment_id = ? AND version = ?', [live.id, version]);
        if (!snaps.length) return live;
        const snap = snaps[0], corpus = parse(snap.corpus);
        return { ...live, rule: snap.rule, version, locked: true, requirements: normalizeRequirements(parse(snap.requirements)) || emptyRequirements(),
            settings: { ...SPIN_DEFAULTS, ...parse(snap.settings), ...Object.fromEntries(DISPLAY_ONLY.map(key => [key, live.settings[key]])) }, corpus: corpus?.answers || {} };
    }

    // Called when this draft's work is scored for real. Locks the assignment's current version (saving its snapshot) and pins the draft to it.
    async function lockFor(workspaceId, contextId) {
        await ensure();
        const [rows] = await db.execute(`SELECT a.*, d.version AS pinned FROM draft_assignments d JOIN ecs_assignments a ON a.id = d.assignment_id
            WHERE d.workspace_id = ? AND d.context_id = ? AND a.archived = 0`, [workspaceId, contextId]);
        if (!rows.length) return;
        const row = rows[0], live = present(row);
        // A draft pinned to an earlier version is scored under that version: it must not lock the newer one no draft has started yet.
        if (!row.locked_at && (!row.pinned || row.pinned === live.version)) {
            const corpus = await loadCorpusMap(live.id);
            await db.execute('INSERT IGNORE INTO ecs_assignment_versions (assignment_id, version, `rule`, settings, requirements, corpus) VALUES (?, ?, ?, ?, ?, ?)',
                [live.id, live.version, live.rule, JSON.stringify(live.settings), JSON.stringify(live.requirements), JSON.stringify({ answers: corpus.answers || {} })]);
            await db.execute('UPDATE ecs_assignments SET locked_at = CURRENT_TIMESTAMP WHERE id = ? AND version = ? AND locked_at IS NULL', [live.id, live.version]);
        }
        if (!row.pinned) await db.execute('UPDATE draft_assignments SET version = ? WHERE workspace_id = ? AND context_id = ? AND version IS NULL', [live.version, workspaceId, contextId]);
    }

    // ---- Manager (same local-development guard as the dashboard) ----
    const readBody = body => {
        const name = typeof body?.name === 'string' ? body.name.trim() : '';
        const rule = body?.rule;
        const settings = normalizeSpinSettings(body?.settings);
        const requirements = normalizeRequirements(body?.requirements);
        if (name.length < 1 || name.length > 80 || !RULES.includes(rule) || !settings || !requirements) return null;
        return { name, rule, settings, requirements };
    };
    app.get('/api/admin/assignments', adminGuard, route(async (req, res) => {
        const [rows] = await db.execute(`SELECT a.*, (SELECT COUNT(*) FROM draft_assignments d WHERE d.assignment_id = a.id) AS drafts
            FROM ecs_assignments a WHERE a.archived = 0 ORDER BY a.name, a.created_at`);
        res.json({ assignments: rows.map(row => ({ ...present(row), drafts: Number(row.drafts) })), defaults: SPIN_DEFAULTS, requirements: emptyRequirements() });
    }));
    app.post('/api/admin/assignments', adminGuard, route(async (req, res) => {
        const input = readBody(req.body);
        if (!input) return res.status(400).json({ error: 'Give the assignment a name (1–80 characters), a rule (on or off), settings within range and requirements of 0–20 per kind.' });
        const [[{ total }]] = await db.execute('SELECT COUNT(*) AS total FROM ecs_assignments WHERE archived = 0');
        if (total >= MAX_ASSIGNMENTS) return res.status(409).json({ error: `Keep at most ${MAX_ASSIGNMENTS} assignments. Remove one first.` });
        const id = randomUUID();
        await db.execute('INSERT INTO ecs_assignments (id, name, `rule`, settings, requirements) VALUES (?, ?, ?, ?, ?)', [id, input.name, input.rule, JSON.stringify(input.settings), JSON.stringify(input.requirements)]);
        const [rows] = await db.execute('SELECT * FROM ecs_assignments WHERE id = ?', [id]);
        res.status(201).json({ assignment: present(rows[0]) });
    }));
    app.put('/api/admin/assignments/:id', adminGuard, route(async (req, res) => {
        if (!ID.test(req.params.id)) return res.status(404).json({ error: 'Assignment not found.' });
        const input = readBody(req.body);
        if (!input) return res.status(400).json({ error: 'Give the assignment a name (1–80 characters), a rule (on or off), settings within range and requirements of 0–20 per kind.' });
        const [current] = await db.execute('SELECT * FROM ecs_assignments WHERE id = ? AND archived = 0', [req.params.id]);
        if (!current.length) return res.status(404).json({ error: 'Assignment not found.' });
        const old = present(current[0]);
        // A locked version keeps what its students started with: a change to the rule, scoring settings or requirements starts a new version.
        const newVersion = old.locked && scoringOf(old) !== scoringOf(input);
        const [result] = await db.execute(`UPDATE ecs_assignments SET name = ?, \`rule\` = ?, settings = ?, requirements = ?${newVersion ? ', version = version + 1, locked_at = NULL' : ''}
            WHERE id = ? AND version = ? AND archived = 0`, [input.name, input.rule, JSON.stringify(input.settings), JSON.stringify(input.requirements), req.params.id, old.version]);
        if (!result.affectedRows) return res.status(409).json({ error: 'Someone else just changed this assignment. Reload and try again.' });
        const [rows] = await db.execute('SELECT * FROM ecs_assignments WHERE id = ?', [req.params.id]);
        res.json({ assignment: present(rows[0]), newVersion });
    }));
    // The simulation type, chosen at the top of Under the Hood and saved at once. Like the student outputs it is display only:
    // it never locks the assignment or starts a new version, and students see it straight away. Types not ready yet are refused.
    app.put('/api/admin/assignments/:id/type', adminGuard, route(async (req, res) => {
        if (!ID.test(req.params.id)) return res.status(404).json({ error: 'Assignment not found.' });
        const type = req.body?.simulationType;
        if (!TYPE_IDS.includes(type)) return res.status(400).json({ error: SIMULATION_TYPES.some(item => item.id === type) ? 'This simulation type is under construction.' : 'Choose a simulation type from the list.' });
        const [current] = await db.execute('SELECT * FROM ecs_assignments WHERE id = ? AND archived = 0', [req.params.id]);
        if (!current.length) return res.status(404).json({ error: 'Assignment not found.' });
        const settings = { ...present(current[0]).settings, simulationType: type };
        const [result] = await db.execute('UPDATE ecs_assignments SET settings = ? WHERE id = ? AND version = ? AND archived = 0', [JSON.stringify(settings), req.params.id, current[0].version || 1]);
        if (!result.affectedRows) return res.status(409).json({ error: 'Someone else just changed this assignment. Reload and try again.' });
        const [rows] = await db.execute('SELECT * FROM ecs_assignments WHERE id = ?', [req.params.id]);
        res.json({ assignment: present(rows[0]) });
    }));
    // Start a new version without changing anything else, so new drafts pick up a corpus map edited after the lock.
    app.post('/api/admin/assignments/:id/new-version', adminGuard, route(async (req, res) => {
        if (!ID.test(req.params.id)) return res.status(404).json({ error: 'Assignment not found.' });
        const [result] = await db.execute('UPDATE ecs_assignments SET version = version + 1, locked_at = NULL WHERE id = ? AND archived = 0 AND locked_at IS NOT NULL', [req.params.id]);
        if (!result.affectedRows) return res.status(409).json({ error: 'This assignment is not locked, so it already uses the latest settings and corpus map.' });
        const [rows] = await db.execute('SELECT * FROM ecs_assignments WHERE id = ?', [req.params.id]);
        res.json({ assignment: present(rows[0]), newVersion: true });
    }));
    // Removing hides it from the list; drafts that used it fall back to the defaults. Saved work is untouched.
    app.delete('/api/admin/assignments/:id', adminGuard, route(async (req, res) => {
        if (!ID.test(req.params.id)) return res.status(404).json({ error: 'Assignment not found.' });
        const [result] = await db.execute('UPDATE ecs_assignments SET archived = 1 WHERE id = ? AND archived = 0', [req.params.id]);
        if (!result.affectedRows) return res.status(404).json({ error: 'Assignment not found.' });
        res.json({ removed: true });
    }));

    // The student's own course (null until they choose one; a course that was removed counts as none).
    async function studentCourse(workspaceId) {
        await ensure();
        const [rows] = await db.execute(`SELECT s.assignment_id FROM student_courses s JOIN ecs_assignments a ON a.id = s.assignment_id AND a.archived = 0
            WHERE s.workspace_id = ?`, [workspaceId]);
        return rows.length ? rows[0].assignment_id : null;
    }
    // Makes `id` the student's course if they have none yet. False if they already belong to another course.
    async function claimCourse(workspaceId, id) {
        const current = await studentCourse(workspaceId);
        if (current) return current === id;
        await db.execute(`INSERT INTO student_courses (workspace_id, assignment_id) VALUES (?, ?)
            ON DUPLICATE KEY UPDATE assignment_id = VALUES(assignment_id), chosen_at = CURRENT_TIMESTAMP`, [workspaceId, id]);
        return true;
    }
    const OTHER_COURSE = { error: 'You are already in another course. Use “Change course” to ask your instructor.' };

    const NAMES = `r.id, r.login, r.reason, r.status, r.created_at AS createdAt, r.decided_at AS decidedAt,
        r.from_id AS fromId, f.name AS fromName, r.to_id AS toId, t.name AS toName
        FROM course_change_requests r LEFT JOIN ecs_assignments f ON f.id = r.from_id LEFT JOIN ecs_assignments t ON t.id = r.to_id`;

    // ---- Administrator: course change requests ----
    app.get('/api/admin/course-requests', adminGuard, route(async (req, res) => {
        const [rows] = await db.execute(`SELECT ${NAMES} WHERE r.status = 'pending' ORDER BY r.created_at`);
        res.json({ requests: rows });
    }));
    // The student's drafts in the course they are leaving, deleted like a draft the student deletes (everything it saved).
    // A final draft is handed-in work and is kept (it is deleted only after Unlock). Returns { removed, keptFinal }.
    async function removeOldDrafts(workspaceId, courseId) {
        if (!removeDraft || !courseId) return { removed: 0, keptFinal: 0 };
        const [rows] = await db.execute(`SELECT d.id FROM workspace_drafts d JOIN draft_assignments a ON a.workspace_id = d.workspace_id AND a.context_id = d.id
            WHERE d.workspace_id = ? AND d.deleted_at IS NULL AND a.assignment_id = ?`, [workspaceId, courseId]);
        let removed = 0, keptFinal = 0;
        for (const { id } of rows) {
            if (await require('./finalize').finalOf(db, workspaceId, id)) { keptFinal++; continue; }
            await db.execute('UPDATE workspace_drafts SET deleted_at = CURRENT_TIMESTAMP WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL', [workspaceId, id]);
            removed++;
            // A busy draft (a Spin running) is finished by the storage cleanup, as when a student deletes one.
            await removeDraft(workspaceId, id).catch(error => { if (error.name !== 'DraftBusy' && error.constructor?.name !== 'DraftBusy') console.error('Old course draft not cleared yet:', error.code || error.name); });
        }
        return { removed, keptFinal };
    }
    // Accept moves the student into the new course and deletes their drafts in the old one (a final draft is kept); they
    // start again in a new draft with the new course's criteria. Reject keeps their course and drafts.
    app.post('/api/admin/course-requests/:id', adminGuard, route(async (req, res) => {
        const id = Number(req.params.id), decision = req.body?.decision;
        if (!Number.isInteger(id) || !['accept', 'reject'].includes(decision)) return res.status(400).json({ error: 'Accept or reject a request from the list.' });
        const [rows] = await db.execute(`SELECT ${NAMES} WHERE r.id = ? AND r.status = 'pending'`, [id]);
        if (!rows.length) return res.status(404).json({ error: 'That request was already decided or withdrawn.' });
        const request = rows[0];
        const [[{ workspace_id: workspaceId }]] = await db.execute('SELECT workspace_id FROM course_change_requests WHERE id = ?', [id]);
        if (decision === 'accept') {
            const [found] = await db.execute('SELECT 1 FROM ecs_assignments WHERE id = ? AND archived = 0', [request.toId]);
            if (!found.length) return res.status(409).json({ error: `${request.toName || 'That course'} was removed. Reject the request instead.` });
            await db.execute(`INSERT INTO student_courses (workspace_id, assignment_id) VALUES (?, ?)
                ON DUPLICATE KEY UPDATE assignment_id = VALUES(assignment_id), chosen_at = CURRENT_TIMESTAMP`, [workspaceId, request.toId]);
        }
        const [result] = await db.execute(`UPDATE course_change_requests SET status = ?, decided_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'`,
            [decision === 'accept' ? 'accepted' : 'rejected', id]);
        if (!result.affectedRows) return res.status(404).json({ error: 'That request was already decided or withdrawn.' });
        if (decision !== 'accept') return res.json({ decided: decision });
        res.json({ decided: decision, ...(await removeOldDrafts(workspaceId, request.fromId)) });
    }));

    // ---- Student: asking to change course ----
    // The waiting request, or a decision the student has not dismissed yet.
    app.get('/api/workspace/course-request', authenticate, route(async (req, res) => {
        const [rows] = await db.execute(`SELECT ${NAMES} WHERE r.workspace_id = ? AND (r.status = 'pending' OR r.seen = 0) ORDER BY r.id DESC LIMIT 1`, [req.workspaceUser]);
        const row = rows[0];
        res.json({ request: row ? { id: row.id, status: row.status, toName: row.toName, fromName: row.fromName, reason: row.reason } : null });
    }));
    app.post('/api/workspace/course-request', authenticate, route(async (req, res) => {
        const to = req.body?.assignmentId, reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
        const from = await studentCourse(req.workspaceUser);
        if (!from) return res.status(400).json({ error: 'Choose your course first.' });
        if (typeof to !== 'string' || !ID.test(to) || to === from) return res.status(400).json({ error: 'Choose the course you want to move to.' });
        const [found] = await db.execute('SELECT 1 FROM ecs_assignments WHERE id = ? AND archived = 0', [to]);
        if (!found.length) return res.status(404).json({ error: 'That course is no longer available.' });
        const [waiting] = await db.execute(`SELECT 1 FROM course_change_requests WHERE workspace_id = ? AND status = 'pending'`, [req.workspaceUser]);
        if (waiting.length) return res.status(409).json({ error: 'You already have a request waiting for your instructor.' });
        await db.execute(`UPDATE course_change_requests SET seen = 1 WHERE workspace_id = ?`, [req.workspaceUser]);
        await db.execute(`INSERT INTO course_change_requests (workspace_id, login, from_id, to_id, reason) VALUES (?, ?, ?, ?, ?)`,
            [req.workspaceUser, String(req.workspaceLogin || '').slice(0, 256) || `account ${req.workspaceUser}`, from, to, reason]);
        res.status(201).json({ requested: true });
    }));
    // Withdraws a waiting request, or dismisses a decision the student has read.
    app.delete('/api/workspace/course-request', authenticate, route(async (req, res) => {
        await db.execute(`UPDATE course_change_requests SET status = IF(status = 'pending', 'withdrawn', status), seen = 1 WHERE workspace_id = ? AND (status = 'pending' OR seen = 0)`, [req.workspaceUser]);
        res.json({ done: true });
    }));

    // ---- Student ----
    // Once a student has a course, only that course is listed.
    app.get('/api/assignments', authenticate, route(async (req, res) => {
        const course = await studentCourse(req.workspaceUser);
        const [all] = await db.execute('SELECT id, name, `rule`, settings FROM ecs_assignments WHERE archived = 0 ORDER BY name, created_at');
        const rows = all.map(row => ({ id: row.id, name: row.name, rule: row.rule, type: typeOf(parse(row.settings)) }));
        res.json({ assignments: course ? rows.filter(row => row.id === course) : rows, course,
            otherCourses: course ? rows.filter(row => row.id !== course).map(row => ({ id: row.id, name: row.name })) : [] });
    }));
    app.get('/api/workspace/assignment', authenticate, recordingContext, route(async (req, res) => {
        res.json({ assignment: await assignmentFor(req.workspaceUser, req.recordingContext) });
    }));
    app.put('/api/workspace/assignment', authenticate, recordingContext, route(async (req, res) => {
        const id = req.body?.assignmentId;
        if (id === null) {
            if (await studentCourse(req.workspaceUser)) return res.status(409).json({ error: 'Your drafts follow your course.' });
            const [pinned] = await db.execute('SELECT 1 FROM draft_assignments WHERE workspace_id = ? AND context_id = ? AND version IS NOT NULL', [req.workspaceUser, req.recordingContext]);
            if (pinned.length) return res.status(409).json({ error: 'This draft has already been checked under its course. Start a new draft to work in a different course.' });
            await db.execute('DELETE FROM draft_assignments WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        } else {
            if (typeof id !== 'string' || !ID.test(id)) return res.status(400).json({ error: 'Choose an assignment from the list.' });
            const [found] = await db.execute('SELECT 1 FROM ecs_assignments WHERE id = ? AND archived = 0', [id]);
            if (!found.length) return res.status(404).json({ error: 'That assignment is no longer available.' });
            if (!(await claimCourse(req.workspaceUser, id))) return res.status(403).json(OTHER_COURSE);
            // Once a draft has been scored under a course it stays in that course: start a new draft for another course.
            const [pinned] = await db.execute('SELECT 1 FROM draft_assignments WHERE workspace_id = ? AND context_id = ? AND version IS NOT NULL AND assignment_id <> ?', [req.workspaceUser, req.recordingContext, id]);
            if (pinned.length) return res.status(409).json({ error: 'This draft has already been checked under its course. Start a new draft to work in a different course.' });
            await db.execute('INSERT INTO draft_assignments (workspace_id, context_id, assignment_id) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE version = IF(assignment_id = VALUES(assignment_id), version, NULL), assignment_id = VALUES(assignment_id)', [req.workspaceUser, req.recordingContext, id]);
        }
        res.json({ assignment: await assignmentFor(req.workspaceUser, req.recordingContext) });
    }));

    // The assignment id a draft runs under (null if none), so course content (criteria, corpus map) can follow it.
    async function courseIdFor(workspaceId, contextId) {
        await ensure();
        const [rows] = await db.execute('SELECT d.assignment_id FROM draft_assignments d JOIN ecs_assignments a ON a.id = d.assignment_id WHERE d.workspace_id = ? AND d.context_id = ? AND a.archived = 0', [workspaceId, contextId]);
        return rows.length ? rows[0].assignment_id : null;
    }
    // A course's question level and mass weights, as the instructor has them now (for the corpus map). None: level 1, weights off.
    async function levelFor(courseId) {
        if (!courseId || !ID.test(courseId)) return { level: SPIN_DEFAULTS.level, weights: SPIN_DEFAULTS.weights };
        await ensure();
        const [rows] = await db.execute('SELECT settings FROM ecs_assignments WHERE id = ?', [courseId]);
        const settings = rows.length ? { ...SPIN_DEFAULTS, ...parse(rows[0].settings) } : SPIN_DEFAULTS;
        return { level: settings.level, weights: settings.weights };
    }
    return { assignmentFor, lockFor, ensure, courseIdFor, levelFor, studentCourse, claimCourse, OTHER_COURSE };
}
module.exports = { installAssignments, DEFAULT_ASSIGNMENT };

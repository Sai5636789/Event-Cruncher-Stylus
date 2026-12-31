// Student outputs on a course, against the real assignment routes and a throwaway MySQL database:
// they never lock the course or start a version, and a draft pinned to a locked version still follows them.
// Run with:  ECS_INTEGRATION=1 node --test assignments.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const mysql = require('mysql2/promise');
const { installAssignments } = require('./assignments');
const { outputsOf } = require('./ecsRule/settings');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_assign_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
const TAB = randomUUID();
let admin, db, server, base, student, api, purged = [];

async function call(method, url, body) {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
}
before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 5 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    student = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('s', 64))"))[0].insertId;
    const app = express(); app.use(express.json());
    api = installAssignments(app, db, { adminGuard: (req, res, next) => next(), authenticate: (req, res, next) => { req.workspaceUser = student; next(); },
        removeDraft: async (workspaceId, id) => { purged.push(id); } });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    if (!enabled) return;
    server?.close(); await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end();
});

test('Student outputs can change on a locked course without a new version, and its students follow the change', { skip: !enabled }, async () => {
    let r = await call('POST', '/api/admin/assignments', { name: 'German Skits', rule: 'off', settings: {} });
    assert.equal(r.status, 201);
    const course = r.body.assignment;
    assert.deepEqual(outputsOf(course.settings), { type: 2, pptx: true, mp4: false, report: true, reportDetail: 'full', recording: true, allRecorded: false }, 'the defaults are today\'s behaviour');

    // A student's draft is scored under it: the course locks and the draft is pinned to version 1.
    await db.execute('INSERT INTO draft_assignments (workspace_id, context_id, assignment_id) VALUES (?, ?, ?)', [student, TAB, course.id]);
    await api.lockFor(student, TAB);
    assert.equal((await api.assignmentFor(student, TAB)).locked, true);

    // Turning the PowerPoint and the report off is not a scoring change: same version, still locked, and the student sees it.
    r = await call('PUT', `/api/admin/assignments/${course.id}`, { name: course.name, rule: 'off', settings: { ...course.settings, outputPptx: false, outputMp4: true, outputReport: false }, requirements: course.requirements });
    assert.equal(r.status, 200); assert.equal(r.body.newVersion, false); assert.equal(r.body.assignment.version, 1); assert.equal(r.body.assignment.locked, true);
    assert.equal(r.body.assignment.settings.outputMp4, false, 'MP4 needs the PowerPoint');
    assert.deepEqual(outputsOf((await api.assignmentFor(student, TAB)).settings), { type: 2, pptx: false, mp4: false, report: false, reportDetail: 'off', recording: true, allRecorded: false });

    // A scoring change does start version 2; the draft pinned to version 1 keeps its scoring but follows the outputs.
    r = await call('PUT', `/api/admin/assignments/${course.id}`, { name: course.name, rule: 'off', settings: { ...r.body.assignment.settings, spinFactor: 1.5, outputPptx: true, outputMp4: true, outputReport: true }, requirements: course.requirements });
    assert.equal(r.body.newVersion, true); assert.equal(r.body.assignment.version, 2);
    const pinned = await api.assignmentFor(student, TAB);
    assert.equal(pinned.version, 1); assert.equal(pinned.settings.spinFactor, 1);
    assert.deepEqual(outputsOf(pinned.settings), { type: 2, pptx: true, mp4: true, report: true, reportDetail: 'full', recording: true, allRecorded: false });

    // Settings that are not true or false are refused.
    r = await call('PUT', `/api/admin/assignments/${course.id}`, { name: course.name, rule: 'off', settings: { outputPptx: 'yes' }, requirements: course.requirements });
    assert.equal(r.status, 400);
});

test('Simulation type: saved at once on a locked course without a new version; students see it; 3 and 4 are refused; a narrative course has no PowerPoint or MP4', { skip: !enabled }, async () => {
    let r = await call('POST', '/api/admin/assignments', { name: 'MEM 3510', rule: 'on', settings: { outputMp4: true } });
    const course = r.body.assignment, tab = randomUUID();
    assert.equal(course.settings.simulationType, 2, 'new courses start as PowerPoint and MP4');
    await db.execute('INSERT INTO draft_assignments (workspace_id, context_id, assignment_id) VALUES (?, ?, ?)', [student, tab, course.id]);
    await api.lockFor(student, tab);

    r = await call('PUT', `/api/admin/assignments/${course.id}/type`, { simulationType: 1 });
    assert.equal(r.status, 200); assert.equal(r.body.assignment.version, 1); assert.equal(r.body.assignment.locked, true);
    assert.equal(r.body.assignment.settings.simulationType, 1);
    assert.equal(r.body.assignment.settings.outputMp4, true, 'the other settings are kept');
    const pinned = await api.assignmentFor(student, tab);
    assert.equal(pinned.settings.simulationType, 1, 'the draft on the locked version follows the type');
    assert.deepEqual(outputsOf(pinned.settings), { type: 1, pptx: false, mp4: false, report: true, reportDetail: 'full', recording: true, allRecorded: false });

    for (const bad of [3, 4]) {
        r = await call('PUT', `/api/admin/assignments/${course.id}/type`, { simulationType: bad });
        assert.equal(r.status, 400); assert.equal(r.body.error, 'This simulation type is under construction.');
    }
    assert.equal((await call('PUT', `/api/admin/assignments/${course.id}/type`, { simulationType: '1' })).status, 400);
    assert.equal((await call('PUT', `/api/admin/assignments/${randomUUID()}/type`, { simulationType: 1 })).status, 404);
    assert.equal((await api.assignmentFor(student, tab)).settings.simulationType, 1, 'a refused change changes nothing');

    // Students see each course's type.
    const listed = (await call('GET', '/api/assignments')).body.assignments.find(row => row.id === course.id);
    assert.equal(listed.type, 1);
});

test('accepting a course change deletes the student\'s drafts in the old course, keeps final ones, and leaves other drafts alone', { skip: !enabled }, async () => {
    await db.query(`CREATE TABLE IF NOT EXISTS workspace_drafts (workspace_id INT NOT NULL, id CHAR(36) NOT NULL, title VARCHAR(80) NOT NULL, deleted_at TIMESTAMP NULL, PRIMARY KEY (workspace_id, id))`);
    await db.query(require('./finalize').SCHEMA);
    const from = (await call('POST', '/api/admin/assignments', { name: 'Old course', rule: 'off', settings: {} })).body.assignment.id;
    const to = (await call('POST', '/api/admin/assignments', { name: 'New course', rule: 'on', settings: {} })).body.assignment.id;
    await db.execute('DELETE FROM student_courses WHERE workspace_id = ?', [student]);
    await db.execute('INSERT INTO student_courses (workspace_id, assignment_id) VALUES (?, ?)', [student, from]);
    const [plain, final, noCourse] = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of [plain, final, noCourse]) await db.execute('INSERT INTO workspace_drafts (workspace_id, id, title) VALUES (?, ?, ?)', [student, id, 'Entwurf']);
    for (const id of [plain, final]) await db.execute('INSERT INTO draft_assignments (workspace_id, context_id, assignment_id) VALUES (?, ?, ?)', [student, id, from]);
    await db.execute("INSERT INTO draft_final (workspace_id, context_id, kind, version, agreed_by) VALUES (?, ?, 'skit', 1, ?)", [student, final, student]);

    assert.equal((await call('POST', '/api/workspace/course-request', { assignmentId: to, reason: 'falscher Kurs' })).status, 201);
    const [request] = (await call('GET', '/api/admin/course-requests')).body.requests;
    purged = [];
    const r = await call('POST', `/api/admin/course-requests/${request.id}`, { decision: 'accept' });
    assert.deepEqual(r.body, { decided: 'accept', removed: 1, keptFinal: 1 });
    assert.deepEqual(purged, [plain], 'everything saved in the old draft is cleared');
    const [rows] = await db.execute('SELECT id, deleted_at IS NOT NULL AS gone FROM workspace_drafts WHERE workspace_id = ?', [student]);
    assert.deepEqual(Object.fromEntries(rows.map(row => [row.id, !!row.gone])), { [plain]: true, [final]: false, [noCourse]: false });
    assert.equal(await api.studentCourse(student), to);

    // A rejected request deletes nothing.
    await call('POST', '/api/workspace/course-request', { assignmentId: from, reason: 'zurück' });
    const [back] = (await call('GET', '/api/admin/course-requests')).body.requests;
    purged = [];
    assert.deepEqual((await call('POST', `/api/admin/course-requests/${back.id}`, { decision: 'reject' })).body, { decided: 'reject' });
    assert.deepEqual(purged, []);
});

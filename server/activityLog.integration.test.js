// The full log of a draft (item 6) against the real worksheet and Recording Space routes and a throwaway MySQL database:
// one entry per real change (none for an unchanged save), repeated saves merged, the skit's own log read with it in
// time order, filters and pages, each student sees only their own draft, 150 students at once, and a failed log
// write never stops a save. Run with:  ECS_INTEGRATION=1 node --test activityLog.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const express = require('express');
const mysql = require('mysql2/promise');
const { createBoundedUpload } = require('./boundedUpload');
const { installWorksheetTabs } = require('./worksheetTabs');
const { installWorkspaceRecordingStore } = require('./workspaceIsolation');
const { activityFor, installActivityLog, createActivityLog } = require('./activityLog');
const { recordingContext } = require('./recordingContext');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_activity_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
let admin, db, server, base, alice, bob;

async function call(method, url, body, { user = alice, tab, form } = {}) {
    const headers = { 'X-Test-User': String(user), 'X-ECS-Recording-Context': tab };
    if (!form) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + url, { method, headers, body: form || (body === undefined ? undefined : JSON.stringify(body)) });
    return { status: response.status, body: await response.json().catch(() => ({})) };
}
const save = (face, text, as) => call('POST', '/api/avdata/update', { face: `${face}_text`, text }, as);
const logOf = async (as, query = '') => (await call('GET', '/api/drafts/log' + query, undefined, as)).body;

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 20 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    alice = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('a', 64))"))[0].insertId;
    bob = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('b', 64))"))[0].insertId;
    // The skit's own log, as cycle1.js makes it (only the columns the full log reads), and the narrative tables.
    await db.query('CREATE TABLE cycle1_projects (id CHAR(36) PRIMARY KEY, workspace_id INT NOT NULL, current_version INT NOT NULL DEFAULT 0)');
    await db.query('CREATE TABLE cycle1_tabs (workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, project_id CHAR(36) NOT NULL, PRIMARY KEY (workspace_id, context_id), FOREIGN KEY (project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE)');
    await db.query(`CREATE TABLE cycle1_log (id BIGINT AUTO_INCREMENT PRIMARY KEY, project_id CHAR(36) NOT NULL, version INT NOT NULL, editor_id INT NOT NULL, action VARCHAR(16) NOT NULL, slide_key VARCHAR(80) NULL,
        slide_label VARCHAR(160) NULL, field VARCHAR(40) NULL, before_text TEXT NULL, after_text TEXT NULL, note VARCHAR(500) NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE)`);
    await db.query('CREATE TABLE narrative_projects (id CHAR(36) PRIMARY KEY, workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, current_version INT NOT NULL DEFAULT 0, UNIQUE KEY (workspace_id, context_id))');
    await db.query(`CREATE TABLE narrative_log (id BIGINT AUTO_INCREMENT PRIMARY KEY, project_id CHAR(36) NOT NULL, version INT NOT NULL, editor_id INT NOT NULL, action VARCHAR(16) NOT NULL, section_key VARCHAR(80) NULL,
        section_label VARCHAR(160) NULL, field VARCHAR(40) NULL, before_text TEXT NULL, after_text TEXT NULL, note VARCHAR(500) NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    const app = express(); app.use(express.json());
    const authenticate = (req, res, next) => { req.workspaceUser = Number(req.headers['x-test-user']); next(); };
    installWorkspaceRecordingStore(app, db, authenticate);
    installWorksheetTabs(app, db, authenticate, createBoundedUpload('files'), []);
    installActivityLog(app, activityFor(db), { authenticate, recordingContext });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    if (!enabled) return;
    server?.close(); await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end();
});

test('a face answer: one entry with the full before and after; an unchanged save adds nothing; saves within 10 minutes merge; undoing removes it', { skip: !enabled }, async () => {
    const tab = randomUUID(), as = { tab };
    assert.equal((await save('who', 'Hans und Alice sind Studenten.', as)).status, 200);
    let log = await logOf(as);
    assert.equal(log.entries.length, 1);
    assert.deepEqual(['area', 'action', 'target', 'label', 'before', 'after', 'kind'].map(k => log.entries[0][k]), ['faces', 'answer', 'who', 'Who?', '', 'Hans und Alice sind Studenten.', 'activity']);
    assert.equal(log.entries[0].editorId, alice); assert.equal(log.you, alice);
    await save('who', 'Hans und Alice sind Studenten.', as);                                   // unchanged (the Spin saves first)
    assert.equal((await logOf(as)).entries.length, 1);
    await save('who', 'Hans, Florian und Alice sind Studenten in Gainesville.', as);           // a second change, a minute later: merged
    log = await logOf(as);
    assert.equal(log.entries.length, 1);
    assert.deepEqual([log.entries[0].before, log.entries[0].after], ['', 'Hans, Florian und Alice sind Studenten in Gainesville.']);
    await save('what', 'Sie essen zusammen.', as);                                              // another face is its own entry
    await save('who', 'Hans und Alice.', as);                                                   // and breaks the merge: Who? starts a new entry
    log = await logOf(as);
    assert.deepEqual(log.entries.map(e => e.target), ['who', 'what', 'who']);
    assert.equal(log.entries[0].before, 'Hans, Florian und Alice sind Studenten in Gainesville.');
    await save('who', 'Hans, Florian und Alice sind Studenten in Gainesville.', as);           // undone within the window: the entry goes
    assert.deepEqual((await logOf(as)).entries.map(e => e.target), ['what', 'who']);
    // The full text is kept, up to 2,000 characters each.
    const long = 'Wort '.repeat(600);
    await save('why', long, as);
    const why = (await logOf(as)).entries[0];
    assert.equal(why.after.length, 2000); assert.ok(why.after.endsWith('…'));
});

test('files on a face are logged by name; an older entry is never merged after 10 minutes', { skip: !enabled }, async () => {
    const tab = randomUUID(), as = { tab };
    const form = new FormData(); form.append('face', 'where'); form.append('files', new Blob(['Karte'], { type: 'text/plain' }), 'karte.txt');
    assert.equal((await call('POST', '/api/avfiles/upload', undefined, { ...as, form })).status, 200);
    const [[file]] = await db.query('SELECT id FROM worksheet_tab_files WHERE context_id = ?', [tab]);
    assert.equal((await call('DELETE', `/api/avfiles/delete/${file.id}`, undefined, as)).status, 200);
    let log = await logOf(as);
    assert.deepEqual(log.entries.map(e => [e.action, e.label, e.before || e.after]), [['file-removed', 'Where?', 'karte.txt'], ['file-added', 'Where?', 'karte.txt']]);
    await save('how', 'Mit dem Fahrrad.', as);
    await db.query('UPDATE draft_activity SET updated_at = NOW(3) - INTERVAL 11 MINUTE WHERE context_id = ?', [tab]);
    await save('how', 'Mit dem Bus.', as);
    log = await logOf(as, '?area=faces');
    assert.deepEqual(log.entries.slice(0, 2).map(e => [e.before, e.after]), [['Mit dem Fahrrad.', 'Mit dem Bus.'], ['', 'Mit dem Fahrrad.']]);
});

test('the Recording Space: only Speech Acts changes are logged, merged, with how many lines changed since the first save', { skip: !enabled }, async () => {
    const tab = randomUUID(), as = { tab };
    let { body } = await call('GET', '/api/workspace/recording', undefined, as);
    let revision = body.revision, data = body.data;
    const put = async change => { data = { ...data, ...change }; const r = await call('PUT', '/api/workspace/recording', { data, revision }, as); revision = r.body.revision; return r; };
    await put({ sentenceBankText: 'Wortschatz' });                                              // not the Speech Acts: nothing logged
    assert.equal((await logOf(as)).entries.length, 0);
    await put({ speechActs: [{ id: 'a1', speaker: 'Hans', text: 'Hallo!' }] });
    await put({ speechActs: [{ id: 'a1', speaker: 'Hans', text: 'Hallo!' }, { id: 'a2', speaker: 'Alice', text: 'Hi, Hans!' }] });
    await put({ speechActs: [{ id: 'a1', speaker: 'Hans', text: 'Hallo, Alice!' }, { id: 'a2', speaker: 'Alice', text: 'Hi, Hans!' }] });
    const log = await logOf(as);
    assert.equal(log.entries.length, 1);
    assert.deepEqual([log.entries[0].area, log.entries[0].action, log.entries[0].before, log.entries[0].after, log.entries[0].note],
        ['script', 'acts-saved', '', 'Hans: Hallo, Alice!\nAlice: Hi, Hans!', '2 line(s) changed']);
});

test('the skit\'s own log is read with it in time order; filters and pages of 100; each student sees only their own draft', { skip: !enabled }, async () => {
    const tab = randomUUID(), as = { tab }, project = randomUUID();
    await save('who', 'Alice kommt aus Deutschland.', as);
    await db.query('INSERT INTO cycle1_projects (id, workspace_id, current_version) VALUES (?, ?, 1)', [project, alice]);
    await db.query('INSERT INTO cycle1_tabs (workspace_id, context_id, project_id) VALUES (?, ?, ?)', [alice, tab, project]);
    await db.query("INSERT INTO cycle1_log (project_id, version, editor_id, action, after_text, created_at) VALUES (?, 1, ?, 'spin', 'Neue Freunde', NOW() + INTERVAL 1 SECOND)", [project, alice]);
    await activityFor(db).record({ workspaceId: alice, contextId: tab, actorId: alice, area: 'report', action: 'checked', label: 'Engine 2', note: '1 done · 0 partly · 2 missing · 3 wrong' });
    await db.query('UPDATE draft_activity SET updated_at = NOW(3) + INTERVAL 2 SECOND WHERE context_id = ? AND area = ?', [tab, 'report']);
    let log = await logOf(as);
    assert.deepEqual(log.entries.map(e => [e.kind, e.area, e.action]), [['activity', 'report', 'checked'], ['skit', 'draft', 'spin'], ['activity', 'faces', 'answer']]);
    assert.deepEqual((await logOf(as, '?area=draft')).entries.map(e => e.action), ['spin']);
    // Bob, and Alice in another tab, see none of it.
    assert.equal((await logOf({ user: bob, tab })).entries.length, 0);
    assert.equal((await logOf({ tab: randomUUID() })).entries.length, 0);
    // 250 more entries: pages of 100, newest first, each entry once.
    const values = Array.from({ length: 250 }, (_, i) => [alice, tab, alice, 'recordings', 'recorded', `l${i}`, `Zeile ${i}`]);
    await db.query('INSERT INTO draft_activity (workspace_id, context_id, actor_id, area, action, target, label) VALUES ?', [values]);
    const seen = [];
    let cursor = '';
    do { log = await logOf(as, cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''); seen.push(...log.entries.map(e => e.id)); cursor = log.next; } while (cursor);
    assert.equal(seen.length, 253); assert.equal(new Set(seen).size, 253);
    assert.equal((await logOf(as, '?cursor=nonsense')).entries.length, 100, 'a bad cursor starts from the newest');
});

test('150 students save at the same moment: every save lands and each gets exactly its own entry', { skip: !enabled }, async () => {
    const students = [];
    for (let i = 0; i < 150; i++) students.push({ user: (await db.query('INSERT INTO workspaces (token_hash) VALUES (?)', [String(i).padStart(64, 'c')]))[0].insertId, tab: randomUUID() });
    const agent = new http.Agent({ keepAlive: true, maxSockets: 100 });
    const post = ({ user, tab }, text) => new Promise((resolve, reject) => {
        const body = JSON.stringify({ face: 'who_text', text });
        const request = http.request(base + '/api/avdata/update', { method: 'POST', agent, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Test-User': String(user), 'X-ECS-Recording-Context': tab } },
            response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
        request.on('error', reject); request.end(body);
    });
    const started = Date.now();
    const statuses = await Promise.all(students.map((s, i) => post(s, `Ich bin Student ${i}.`)));
    const ms = Date.now() - started;
    agent.destroy();
    assert.deepEqual([...new Set(statuses)], [200]);
    const [rows] = await db.query(`SELECT workspace_id, context_id, COUNT(*) AS n, MAX(after_text) AS text FROM draft_activity WHERE workspace_id IN (${students.map(() => '?').join(',')}) GROUP BY workspace_id, context_id`, students.map(s => s.user));
    assert.equal(rows.length, 150);
    for (const row of rows) {
        const i = students.findIndex(s => s.user === row.workspace_id && s.tab === row.context_id);
        assert.ok(i >= 0); assert.equal(Number(row.n), 1); assert.equal(row.text, `Ich bin Student ${i}.`);
    }
    console.log(`150 saves with their log entries in ${ms} ms`);
});

test('a log that cannot be written never stops the save', { skip: !enabled }, async () => {
    const broken = createActivityLog({ query: async () => { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); }, execute: async () => { throw new Error('down'); } });
    const errors = [], original = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    try { await broken.record({ workspaceId: alice, contextId: randomUUID(), actorId: alice, area: 'faces', action: 'answer', after: 'x' }); }
    finally { console.error = original; }
    assert.match(errors[0], /Activity log: ECONNREFUSED faces answer/);
});

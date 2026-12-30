// The faces lock against the real worksheet and Recording Space routes and a throwaway MySQL database: after the first
// Spin (a skit or a narrative) answers, attachments and Speech Acts are refused, an unchanged save still passes, clearing
// unlocks, the empty-face check names the faces, and 150 students saving at once all get the right answer.
// Run with:  ECS_INTEGRATION=1 node --test facesLock.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const express = require('express');
const mysql = require('mysql2/promise');
const { createBoundedUpload } = require('./boundedUpload');
const { installWorksheetTabs } = require('./worksheetTabs');
const { installWorkspaceRecordingStore } = require('./workspaceIsolation');
const { emptyFaces, requireAllFaces, lockedBy } = require('./facesLock');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_lock_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
let admin, db, server, base, alice;
const TAB = randomUUID(), NARRATIVE_TAB = randomUUID();

async function call(method, url, body, { user = alice, tab = TAB, form } = {}) {
    const headers = { 'X-Test-User': String(user), 'X-ECS-Recording-Context': tab };
    if (!form) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + url, { method, headers, body: form || (body === undefined ? undefined : JSON.stringify(body)) });
    return { status: response.status, body: await response.json().catch(() => ({})) };
}
const save = (face, text, as) => call('POST', '/api/avdata/update', { face: `${face}_text`, text }, as);
const attach = (face, as) => { const form = new FormData(); form.append('face', face); form.append('files', new Blob(['Notizen'], { type: 'text/plain' }), 'notes.txt'); return call('POST', '/api/avfiles/upload', undefined, { ...as, form }); };
const spun = async (tab = TAB) => {
    const id = randomUUID();
    await db.query('INSERT INTO cycle1_projects (id, workspace_id, current_version) VALUES (?, ?, 1)', [id, alice]);
    await db.query('INSERT INTO cycle1_tabs (workspace_id, context_id, project_id) VALUES (?, ?, ?)', [alice, tab, id]);
    return id;
};

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 10 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    alice = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('a', 64))"))[0].insertId;
    // Only the columns the lock reads; the real tables are made by cycle1.js and narrative.js.
    await db.query('CREATE TABLE cycle1_projects (id CHAR(36) PRIMARY KEY, workspace_id INT NOT NULL, current_version INT NOT NULL DEFAULT 0)');
    await db.query('CREATE TABLE cycle1_tabs (workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, project_id CHAR(36) NOT NULL, PRIMARY KEY (workspace_id, context_id), FOREIGN KEY (project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE)');
    await db.query('CREATE TABLE narrative_projects (id CHAR(36) PRIMARY KEY, workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, current_version INT NOT NULL DEFAULT 0, UNIQUE KEY (workspace_id, context_id))');
    const app = express(); app.use(express.json());
    const authenticate = (req, res, next) => { req.workspaceUser = Number(req.headers['x-test-user']); next(); };
    installWorkspaceRecordingStore(app, db, authenticate);
    installWorksheetTabs(app, db, authenticate, createBoundedUpload('files'), []);
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    if (!enabled) return;
    server?.close(); await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end();
});

test('the empty-face check: 5 words or a file in every face, and the message names the empty ones', { skip: !enabled }, async () => {
    assert.equal((await save('who', 'Hans und Alice und Florian')).status, 200);
    assert.equal((await save('what', 'zu kurz')).status, 200);
    assert.equal((await attach('when')).status, 200);
    assert.deepEqual(await emptyFaces(db, alice, TAB), ['what', 'where', 'why', 'how']);
    await assert.rejects(requireAllFaces(db, alice, TAB), error => error.status === 400 && error.code === 'FACES_EMPTY'
        && error.message === 'Still empty: What?, Where?, Why?, How?. Write at least 5 words or attach a file in every face before the Spin.');
    for (const face of ['what', 'where', 'why', 'how']) await save(face, `Das ist die Antwort für ${face} hier.`);
    await requireAllFaces(db, alice, TAB);
    assert.equal(await lockedBy(db, alice, TAB), null);
});

test('after the first Spin: answers, attachments and Speech Acts are refused; an unchanged save passes; clearing unlocks', { skip: !enabled }, async () => {
    // The Recording Space draft of this tab, before the Spin: Speech Acts can change.
    let draft = (await call('GET', '/api/workspace/recording')).body;
    const acts = [{ id: 'a1', speaker: 'Hans', text: 'Hallo!' }];
    let r = await call('PUT', '/api/workspace/recording', { data: { ...draft.data, speechActs: acts }, revision: draft.revision });
    assert.equal(r.status, 200);

    const project = await spun();
    assert.equal(await lockedBy(db, alice, TAB), 'skit');
    r = await save('who', 'Jemand ganz anderes jetzt hier');
    assert.equal(r.status, 409); assert.equal(r.body.code, 'FACES_LOCKED'); assert.match(r.body.error, /locked after the first Spin/);
    assert.equal((await save('who', 'Hans und Alice und Florian')).status, 200, 'the Spin saves first: an unchanged answer passes');
    assert.equal((await attach('why')).body.code, 'FACES_LOCKED');
    assert.equal((await call('DELETE', '/api/avdata/delete-file', { face: 'when' })).status, 409);
    assert.equal((await call('DELETE', `/api/avdata/clear/${alice}`)).status, 409);
    const [[file]] = await db.query("SELECT id FROM worksheet_tab_files WHERE context_id = ? AND face = 'when'", [TAB]);
    assert.equal((await call('DELETE', `/api/avfiles/delete/${file.id}`)).status, 409);
    const [[{ n }]] = await db.query('SELECT COUNT(*) AS n FROM worksheet_tab_files WHERE context_id = ?', [TAB]);
    assert.equal(n, 1, 'nothing was removed');

    // Speech Acts: a change is refused, the rest of the Recording Space still saves.
    draft = (await call('GET', '/api/workspace/recording')).body;
    r = await call('PUT', '/api/workspace/recording', { data: { ...draft.data, speechActs: [{ id: 'a1', speaker: 'Hans', text: 'Tschüss!' }] }, revision: draft.revision });
    assert.equal(r.status, 409); assert.equal(r.body.code, 'FACES_LOCKED');
    r = await call('PUT', '/api/workspace/recording', { data: { ...draft.data, sentenceBankText: 'neue Sätze' }, revision: draft.revision });
    assert.equal(r.status, 200);

    // Clearing the skit unlocks the faces.
    await db.query('DELETE FROM cycle1_projects WHERE id = ?', [project]);
    assert.equal((await save('who', 'Jemand ganz anderes jetzt hier')).status, 200);
});

test('a narrative locks its draft too, and only that draft', { skip: !enabled }, async () => {
    await db.query('INSERT INTO narrative_projects (id, workspace_id, context_id, current_version) VALUES (?, ?, ?, 1)', [randomUUID(), alice, NARRATIVE_TAB]);
    assert.equal((await save('who', 'Eine neue Antwort hier jetzt', { tab: NARRATIVE_TAB })).status, 409);
    assert.equal((await save('who', 'Eine neue Antwort hier jetzt', { tab: randomUUID() })).status, 200);
    // A narrative whose first Spin did not finish (version 0) does not lock.
    const other = randomUUID();
    await db.query('INSERT INTO narrative_projects (id, workspace_id, context_id, current_version) VALUES (?, ?, ?, 0)', [randomUUID(), alice, other]);
    assert.equal((await save('who', 'Noch eine Antwort für den Test', { tab: other })).status, 200);
});

test('150 students saving at the same time: every unlocked save lands, every locked one is refused', { skip: !enabled }, async () => {
    const tabs = Array.from({ length: 150 }, () => randomUUID());
    for (const tab of tabs.slice(0, 50)) await spun(tab);                       // a third of them already spun
    const started = Date.now();
    // All 150 in flight at once, over a pool of keep-alive connections like the proxy in front of the server keeps
    // (macOS, where this runs, resets more than 128 brand-new connections at once; the server container queues 4096).
    const agent = new http.Agent({ keepAlive: true, maxSockets: 100 });
    const send = (tab, text) => new Promise((resolve, reject) => {
        const body = JSON.stringify({ face: 'what_text', text });
        const request = http.request(base + '/api/avdata/update', { method: 'POST', agent, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Test-User': String(alice), 'X-ECS-Recording-Context': tab } },
            response => { response.resume(); response.on('end', () => resolve({ status: response.statusCode })); });
        request.on('error', reject); request.end(body);
    });
    const results = await Promise.all(tabs.map((tab, i) => send(tab, `Antwort Nummer ${i} von vielen Studenten`)));
    agent.destroy();
    const took = Date.now() - started;
    assert.deepEqual(results.slice(0, 50).map(r => r.status), Array(50).fill(409));
    assert.deepEqual(results.slice(50).map(r => r.status), Array(100).fill(200));
    const [[{ n }]] = await db.query("SELECT COUNT(*) AS n FROM worksheet_tab_answers WHERE face = 'what' AND answer LIKE 'Antwort Nummer %'");
    assert.equal(n, 100);
    assert.ok(took < 10000, `150 saves took ${took} ms`);
});

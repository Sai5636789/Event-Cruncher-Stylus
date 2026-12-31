// Speech Acts deleted in the Recording Space leave the ECS copy (the What? worksheet and the Spin), against the real
// routes and a throwaway MySQL database.
// Run with:  ECS_INTEGRATION=1 node --test speechActs.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const mysql = require('mysql2/promise');
const { installSpeechActs } = require('./speechActs');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_acts_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
let admin, db, server, base, alice;

async function call(method, url, body, tab) {
    const headers = { 'X-Test-User': String(alice), 'X-ECS-Recording-Context': tab, 'Content-Type': 'application/json' };
    const response = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => ({})) };
}
const lines = [{ id: 'a1', speaker: 'Hans', text: 'Hallo!' }, { id: 'a2', speaker: 'Alice', text: 'Hi, Hans!' }, { id: 'a3', speaker: 'Hans', text: 'Tschüss!' }];

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 5 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    alice = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('a', 64))"))[0].insertId;
    // Only the columns the faces lock reads.
    await db.query('CREATE TABLE cycle1_projects (id CHAR(36) PRIMARY KEY, workspace_id INT NOT NULL, current_version INT NOT NULL DEFAULT 0)');
    await db.query('CREATE TABLE cycle1_tabs (workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, project_id CHAR(36) NOT NULL, PRIMARY KEY (workspace_id, context_id))');
    const app = express(); app.use(express.json());
    const authenticate = (req, res, next) => { req.workspaceUser = Number(req.headers['x-test-user']); next(); };
    installSpeechActs(app, db, authenticate, async () => Buffer.alloc(0), { voiceQueue: { add: () => {} }, cacheDir: `/tmp/${DB}` });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    if (!enabled) return;
    server?.close(); await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end();
});

test('a deleted Speech Act leaves the ECS copy; the last one removes the copy', { skip: !enabled }, async () => {
    const tab = randomUUID();
    assert.equal((await call('POST', '/api/speech-acts/save', { sourceScriptId: 's1', lines, scriptText: 'old text' }, tab)).status, 200);

    let r = await call('POST', '/api/speech-acts/remove', { ids: ['a2'] }, tab);
    assert.deepEqual(r.body, { removed: 1, left: 2 });
    let copy = (await call('GET', '/api/speech-acts', undefined, tab)).body;
    assert.deepEqual(copy.lines.map(line => line.id), ['a1', 'a3']);
    assert.equal(copy.scriptText, 'Hans: Hallo!\n\nHans: Tschüss!', 'the shown text follows the remaining lines');

    r = await call('POST', '/api/speech-acts/remove', { ids: ['never-copied'] }, tab);
    assert.deepEqual(r.body, { removed: 0 }, 'a line ECS never had changes nothing');

    await call('POST', '/api/speech-acts/remove', { ids: ['a1', 'a3'] }, tab);
    copy = (await call('GET', '/api/speech-acts', undefined, tab)).body;
    assert.equal(copy.imported, false, 'no copy is left, so the worksheet hides the Speech Acts box');

    const [log] = await db.query("SELECT note FROM draft_activity WHERE context_id = ? AND action = 'acts-removed' ORDER BY id", [tab]);
    assert.deepEqual(log.map(row => row.note), ['1 line(s) removed', '2 line(s) removed']);
    assert.equal((await call('POST', '/api/speech-acts/remove', { ids: ['bad id!'] }, tab)).status, 400);
});

test('after the first Spin a removal is refused, unless ECS never had that line', { skip: !enabled }, async () => {
    const tab = randomUUID(), project = randomUUID();
    await call('POST', '/api/speech-acts/save', { sourceScriptId: 's1', lines }, tab);
    await db.query('INSERT INTO cycle1_projects (id, workspace_id, current_version) VALUES (?, ?, 1)', [project, alice]);
    await db.query('INSERT INTO cycle1_tabs (workspace_id, context_id, project_id) VALUES (?, ?, ?)', [alice, tab, project]);

    const r = await call('POST', '/api/speech-acts/remove', { ids: ['a1'] }, tab);
    assert.equal(r.status, 409); assert.equal(r.body.code, 'FACES_LOCKED');
    assert.deepEqual((await call('POST', '/api/speech-acts/remove', { ids: ['other'] }, tab)).body, { removed: 0 });
    assert.equal((await call('GET', '/api/speech-acts', undefined, tab)).body.lines.length, 3, 'nothing was removed');
});

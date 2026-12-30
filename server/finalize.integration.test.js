// Finalize (item 9) against the real worksheet, draft and log routes and a throwaway MySQL database: the checklist, Agree
// builds the ZIP and locks the draft (the server refuses changes, not only the screen), the download, Unlock, another
// student kept out, a final draft not deleted, and 150 students finalizing at once.
// Run with:  ECS_INTEGRATION=1 node --test finalize.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const mysql = require('mysql2/promise');
const AdmZip = require('adm-zip');
const { createBoundedUpload } = require('./boundedUpload');
const { installWorksheetTabs } = require('./worksheetTabs');
const { installDrafts } = require('./drafts');
const { activityFor, installActivityLog } = require('./activityLog');
const { recordingContext } = require('./recordingContext');
const { installFinalize, refuseWhenFinal } = require('./finalize');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_final_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
const agent = new http.Agent({ keepAlive: true, maxSockets: 100 });
let admin, db, server, base, root, alice, bob, many = [];
const state = new Map();        // per draft: what the stand-in skit has ({ version, approved, pptx })
const checks = [];              // Engine 2 calls

// Through one keep-alive pool (macOS accepts only 128 waiting connections at once).
function call(method, url, body, { user = alice, tab } = {}) {
    const headers = { 'X-Test-User': String(user), 'Content-Type': 'application/json', ...(tab ? { 'X-ECS-Recording-Context': tab } : {}) };
    const data = body === undefined ? null : JSON.stringify(body);
    return new Promise((resolve, reject) => {
        const req = http.request(base + url, { method, headers: data ? { ...headers, 'Content-Length': Buffer.byteLength(data) } : headers, agent }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const raw = Buffer.concat(chunks), json = String(res.headers['content-type'] || '').includes('json');
                resolve({ status: res.statusCode, headers: { get: name => res.headers[name.toLowerCase()] }, body: json ? JSON.parse(raw.toString() || '{}') : raw });
            });
        });
        req.on('error', reject);
        req.end(data || undefined);
    });
}
const newDraft = async user => (await call('POST', '/api/drafts', { title: 'Skit' }, { user })).body.draft?.id || (await call('POST', '/api/drafts', {}, { user })).body.id;

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 30 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    alice = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('a', 64))"))[0].insertId;
    bob = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('b', 64))"))[0].insertId;
    for (let i = 0; i < 150; i++) many.push((await db.query('INSERT INTO workspaces (token_hash) VALUES (?)', [String(i).padStart(64, 'x')]))[0].insertId);
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ecs-final-'));
    const pptx = path.join(root, 'stand-in.pptx');
    await fs.writeFile(pptx, Buffer.from('PK-stand-in-powerpoint'));
    const app = express(); app.use(express.json());
    const authenticate = (req, res, next) => { req.workspaceUser = Number(req.headers['x-test-user']); next(); };
    app.use(refuseWhenFinal(db, authenticate));
    installDrafts(app, db, authenticate, { storageRoot: root });
    installWorksheetTabs(app, db, authenticate, createBoundedUpload('files'), []);
    installActivityLog(app, activityFor(db), { authenticate, recordingContext });
    // A stand-in skit (the real one needs the AI and the media services): its checklist and files follow `state`.
    const skit = async req => {
        const s = state.get(req.recordingContext) || { version: 0 };
        if (!s.version) return { kind: 'skit', projectId: null, version: 0, checklist: [{ key: 'skit', ok: false, label: 'A skit', todo: 'Make your skit with Spin first.' }], files: [] };
        return { kind: 'skit', projectId: null, version: s.version, title: 'Ein Tag in Berlin', files: [{ name: 'skit-script.txt', data: Buffer.from('Anna: Hallo!') }, ...(s.pptx ? [{ name: 'skit.pptx', path: pptx }] : [])],
            checklist: [{ key: 'approved', ok: !!s.approved, label: 'Skit approved', todo: 'Approve the skit in Review draft.' }, { key: 'pptx', ok: !!s.pptx, label: 'PowerPoint made', todo: 'Make the PowerPoint in the PowerPoint window.' }] };
    };
    const engine2 = { finalResult: async req => { checks.push(req.recordingContext); return { assignment: { name: 'German Skits' }, checkedAt: new Date().toISOString(), detail: 'full', counts: { done: 6, partial: 0, missing: 0, wrong: 0 }, items: [] }; } };
    installFinalize(app, db, { authenticate, assignmentFor: async () => ({ settings: { simulationType: 2 } }), engine2, parts: { skit, narrative: skit }, root });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    if (!enabled) return;
    server?.close(); await db?.end(); agent.destroy();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end();
    await fs.rm(root, { recursive: true, force: true });
});

test('the checklist names what is missing, and Agree is refused until it is all there', { skip: !enabled }, async () => {
    const tab = await newDraft(alice);
    let r = await call('GET', '/api/final', undefined, { tab });
    assert.equal(r.status, 200);
    assert.equal(r.body.version, 0);
    state.set(tab, { version: 2, approved: true, pptx: false });
    r = await call('GET', '/api/final', undefined, { tab });
    assert.equal(r.body.ready, false);
    assert.equal(r.body.checklist.find(item => item.key === 'pptx').ok, false);
    r = await call('POST', '/api/final/agree', { version: 2 }, { tab });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'FINAL_NOT_READY');
    assert.match(r.body.error, /Make the PowerPoint/);
    state.set(tab, { version: 2, approved: true, pptx: true });
    r = await call('POST', '/api/final/agree', { version: 1 }, { tab });   // an old page
    assert.equal(r.status, 409);
    assert.match(r.body.error, /changed/);
    assert.equal((await db.query('SELECT COUNT(*) AS n FROM draft_final'))[0][0].n, 0);
});

test('Agree locks the draft on the server, the ZIP holds everything, Unlock opens it again', { skip: !enabled }, async () => {
    const tab = await newDraft(alice), other = await newDraft(alice);
    assert.equal((await call('POST', '/api/avdata/update', { face: 'who_text', text: 'Anna und Mario fahren nach Berlin.' }, { tab })).status, 200);
    state.set(tab, { version: 3, approved: true, pptx: true });
    let r = await call('POST', '/api/final/agree', { version: 3 }, { tab });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.final.version, 3);
    assert.deepEqual(r.body.final.files, ['skit-script.txt', 'skit.pptx', 'report.html', 'README.txt']);
    // Locked: a change to this draft is refused with the reason; reading is open; the student's other draft is not locked.
    r = await call('POST', '/api/avdata/update', { face: 'who_text', text: 'Etwas anderes.' }, { tab });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'DRAFT_FINAL');
    assert.match(r.body.error, /final \(version 3\)\. Unlock it/);
    assert.equal((await call('GET', '/api/drafts/log', undefined, { tab })).status, 200);
    assert.equal((await call('POST', '/api/avdata/update', { face: 'who_text', text: 'Anderer Entwurf hier.' }, { tab: other })).status, 200);
    r = await call('POST', '/api/final/agree', { version: 3 }, { tab });
    assert.equal(r.status, 409);                                              // already final
    // The download is the ZIP, with the report made on the server and the log in it.
    r = await call('GET', '/api/final/download', undefined, { tab });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-disposition'), /Ein-Tag-in-Berlin-v3-final\.zip/);
    const zip = new AdmZip(r.body);
    assert.equal(zip.readAsText('skit-script.txt'), 'Anna: Hallo!');
    assert.equal(zip.readAsText('skit.pptx'), 'PK-stand-in-powerpoint');
    assert.equal(zip.getEntry('skit.pptx').header.method, 0);                // already compressed: stored as it is
    assert.match(zip.readAsText('report.html'), /German Skits[\s\S]*Who\? answer changed/);
    assert.match(zip.readAsText('README.txt'), /Final version: 3/);
    // Another student cannot see or download it, nor unlock it.
    assert.equal((await call('GET', '/api/final/download', undefined, { user: bob, tab })).status, 404);
    // A final draft is not deleted.
    r = await call('DELETE', `/api/drafts/${tab}`);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'DRAFT_FINAL');
    // The log says who agreed; Unlock removes the package and opens the draft again.
    const actions = (await call('GET', '/api/drafts/log', undefined, { tab })).body.entries.map(e => e.action);
    assert.ok(actions.includes('final'));
    const [[row]] = await db.query('SELECT zip_key FROM draft_final WHERE context_id = ?', [tab]);
    assert.equal((await call('POST', '/api/final/unlock', {}, { tab })).status, 200);
    await assert.rejects(fs.access(path.join(root, row.zip_key)));
    assert.equal((await call('POST', '/api/avdata/update', { face: 'who_text', text: 'Jetzt wieder offen und neu.' }, { tab })).status, 200);
    assert.ok((await call('GET', '/api/drafts/log', undefined, { tab })).body.entries.some(e => e.action === 'unlocked'));
    assert.equal((await call('DELETE', `/api/drafts/${tab}`)).status, 200);
});

test('150 students finalize at the same moment: each gets their own package, once', { skip: !enabled }, async () => {
    const tabs = await Promise.all(many.map(user => newDraft(user)));
    tabs.forEach(tab => state.set(tab, { version: 1, approved: true, pptx: true }));
    const started = Date.now();
    const results = await Promise.all(many.map((user, i) => call('POST', '/api/final/agree', { version: 1 }, { user, tab: tabs[i] })));
    const ms = Date.now() - started;
    assert.deepEqual([...new Set(results.map(r => r.status))], [200]);
    const [rows] = await db.query(`SELECT workspace_id, zip_key FROM draft_final WHERE context_id IN (${tabs.map(() => '?').join(', ')})`, tabs);
    assert.equal(rows.length, 150);
    assert.equal(new Set(rows.map(row => row.zip_key)).size, 150);
    const sample = await call('GET', '/api/final/download', undefined, { user: many[77], tab: tabs[77] });
    assert.equal(new AdmZip(sample.body).getEntries().length, 4);
    console.log(`150 packages in ${ms} ms`);
});

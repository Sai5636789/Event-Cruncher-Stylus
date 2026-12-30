// Deleting a draft removes everything it saved, rows and files, and nothing of the person's other drafts.
// Run with:  ECS_INTEGRATION=1 node --test draftPurge.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const mysql = require('mysql2/promise');
const { installDrafts } = require('./drafts');
const { createStorageCleanup } = require('./storageCleanup');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_purge_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
let admin, db, server, storage, user, other, base;

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 5 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    user = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('a', 64))"))[0].insertId;
    other = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('b', 64))"))[0].insertId;
    for (const sql of require('./cycle1').SCHEMA) await db.query(sql);
    await db.query(require('./cycle1Takes').SCHEMA);
    await db.query(`CREATE TABLE tdp_recordings (id INT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, script_id VARCHAR(128) NOT NULL,
        speech_act_id VARCHAR(128) NOT NULL, audio_data LONGBLOB NOT NULL)`);
    await db.query('CREATE TABLE draft_assignments (workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, assignment_id CHAR(36) NOT NULL, PRIMARY KEY (workspace_id, context_id))');
    storage = fs.mkdtempSync(path.join(os.tmpdir(), 'ecs-purge-'));
    const app = express(); app.use(express.json());
    const drafts = installDrafts(app, db, (req, res, next) => { req.workspaceUser = Number(req.get('X-User')); next(); }, { storageRoot: storage });
    await drafts.ensure();
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    if (!enabled) return;
    server?.close(); await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end();
    fs.rmSync(storage, { recursive: true, force: true });
});

const file = name => { fs.writeFileSync(path.join(storage, name), 'x'); return path.join(storage, name); };
const count = async (sql, params) => (await db.query(sql, params))[0][0].n;
// One draft with a worksheet answer, a Recording Space script with a recorded take, a skit with a draft voice, a picture
// and a recorded line.
async function draftWithWork(owner, { project = randomUUID(), busy = false, newProject = true } = {}) {
    const id = randomUUID(), script = 'script_' + randomUUID();
    await db.execute('INSERT INTO workspace_drafts (workspace_id, id, title) VALUES (?, ?, ?)', [owner, id, 'D']);
    await db.execute("INSERT INTO worksheet_tab_answers (workspace_id, context_id, face, answer) VALUES (?, ?, 'who', 'Anna')", [owner, id]);
    await db.execute("INSERT INTO worksheet_tab_files (workspace_id, context_id, face, kind, file_data, file_name, file_type) VALUES (?, ?, 'who', 'short', 'x', 'a.txt', 'text/plain')", [owner, id]);
    await db.execute('INSERT INTO recording_tab_drafts (workspace_id, context_id, data) VALUES (?, ?, ?)', [owner, id, JSON.stringify({ scriptId: script })]);
    await db.execute("INSERT INTO tdp_recordings (user_id, script_id, speech_act_id, audio_data) VALUES (?, ?, 'a1', 'voice')", [owner, script]);
    await db.execute("INSERT INTO draft_assignments (workspace_id, context_id, assignment_id) VALUES (?, ?, ?)", [owner, id, randomUUID()]);
    const files = [];
    if (newProject) {
        await db.execute(`INSERT INTO cycle1_projects (id, workspace_id, current_version, busy_token, busy_until) VALUES (?, ?, 1, ?, ${busy ? 'UTC_TIMESTAMP() + INTERVAL 10 MINUTE' : 'NULL'})`,
            [project, owner, busy ? randomUUID() : null]);
        const picture = randomUUID() + '.png', voice = randomUUID(), take = randomUUID();
        files.push(file(picture), file(voice + '.wav'), file(`take-${take}.wav`));
        await db.execute("INSERT INTO cycle1_versions (project_id, version, script, inputs, editor_id) VALUES (?, 1, '{}', ?, ?)", [project, JSON.stringify({ imageRefs: [{ storageKey: picture }] }), owner]);
        await db.execute("INSERT INTO cycle1_assets (id, project_id, version, kind, source_hash, status, storage_key) VALUES (?, ?, 1, 'audio', REPEAT('0', 64), 'ready', ?)", [voice, project, voice + '.wav']);
        await db.execute("INSERT INTO cycle1_takes (id, project_id, workspace_id, line_id, line_text, text_hash, storage_key, duration_ms) VALUES (?, ?, ?, 'l1', 'Hallo', REPEAT('0', 64), ?, 1000)", [take, project, owner, `take-${take}.wav`]);
        await db.execute("INSERT INTO tdp_recordings (user_id, script_id, speech_act_id, audio_data) VALUES (?, ?, 'a1', 'voice')", [owner, 'cycle1_' + project]);
    }
    await db.execute('INSERT INTO cycle1_tabs (workspace_id, context_id, project_id) VALUES (?, ?, ?)', [owner, id, project]);
    return { id, project, script, files };
}
async function left({ id, project, script }, owner = user) {
    return {
        draft: await count('SELECT COUNT(*) AS n FROM workspace_drafts WHERE id = ?', [id]),
        rows: await count(`SELECT (SELECT COUNT(*) FROM worksheet_tab_answers WHERE context_id = ?) + (SELECT COUNT(*) FROM worksheet_tab_files WHERE context_id = ?)
            + (SELECT COUNT(*) FROM recording_tab_drafts WHERE context_id = ?) + (SELECT COUNT(*) FROM draft_assignments WHERE context_id = ?) + (SELECT COUNT(*) FROM cycle1_tabs WHERE context_id = ?) AS n`, [id, id, id, id, id]),
        voices: await count('SELECT COUNT(*) AS n FROM tdp_recordings WHERE user_id = ? AND script_id IN (?, ?)', [owner, script, 'cycle1_' + project]),
        skit: await count('SELECT (SELECT COUNT(*) FROM cycle1_projects WHERE id = ?) + (SELECT COUNT(*) FROM cycle1_takes WHERE project_id = ?) + (SELECT COUNT(*) FROM cycle1_assets WHERE project_id = ?) AS n', [project, project, project]),
    };
}
const remove = (id, owner = user) => fetch(`${base}/api/drafts/${id}`, { method: 'DELETE', headers: { 'X-User': String(owner) } }).then(async r => ({ status: r.status, body: await r.json() }));

test('deleting a draft removes its worksheets, recordings, skit and files; other drafts and other people keep theirs', { skip: !enabled }, async () => {
    const gone = await draftWithWork(user), kept = await draftWithWork(user), theirs = await draftWithWork(other);
    const answer = await remove(gone.id);
    assert.deepEqual(answer, { status: 200, body: { deleted: true, id: gone.id, cleared: true } });
    assert.deepEqual(await left(gone), { draft: 0, rows: 0, voices: 0, skit: 0 });
    for (const f of gone.files) assert.equal(fs.existsSync(f), false, `${path.basename(f)} removed`);
    for (const [draft, owner] of [[kept, user], [theirs, other]]) {
        assert.deepEqual(await left(draft, owner), { draft: 1, rows: 5, voices: 2, skit: 3 });
        for (const f of draft.files) assert.equal(fs.existsSync(f), true);
    }
    assert.equal((await remove(theirs.id)).status, 404, 'someone else\'s draft cannot be deleted');
    assert.equal((await remove(gone.id)).status, 404);
});

test('a skit still open in another live draft is kept', { skip: !enabled }, async () => {
    const first = await draftWithWork(user), second = await draftWithWork(user, { project: first.project, newProject: false });
    assert.equal((await remove(second.id)).body.cleared, true);
    assert.equal((await left(second)).rows, 0);
    assert.equal((await left(first)).skit, 3, 'the shared skit stays');
    for (const f of first.files) assert.equal(fs.existsSync(f), true);
    assert.equal((await remove(first.id)).body.cleared, true);
    assert.deepEqual(await left(first), { draft: 0, rows: 0, voices: 0, skit: 0 });
});

test('a draft whose skit is being generated is hidden at once and cleared by the storage cleanup later; so are drafts deleted before', { skip: !enabled }, async () => {
    const busy = await draftWithWork(user, { busy: true }), earlier = await draftWithWork(user);
    await db.execute('UPDATE workspace_drafts SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?', [earlier.id]);
    const answer = await remove(busy.id);
    assert.deepEqual(answer.body, { deleted: true, id: busy.id, cleared: false });
    assert.equal((await count('SELECT COUNT(*) AS n FROM workspace_drafts WHERE id = ? AND deleted_at IS NULL', [busy.id])), 0, 'hidden');
    assert.equal((await left(busy)).skit, 3, 'nothing removed under a running step');
    const quiet = { log() {}, warn() {}, error() {} };
    const cleanup = createStorageCleanup({ db, root: storage, env: {}, log: quiet });
    await cleanup.sweep();
    assert.deepEqual(await left(earlier), { draft: 0, rows: 0, voices: 0, skit: 0 });
    assert.equal((await left(busy)).skit, 3, 'still busy: still kept');
    await db.execute('UPDATE cycle1_projects SET busy_token = NULL, busy_until = NULL WHERE id = ?', [busy.project]);
    assert.equal((await cleanup.sweep()).drafts, 1);
    assert.deepEqual(await left(busy), { draft: 0, rows: 0, voices: 0, skit: 0 });
    for (const f of [...busy.files, ...earlier.files]) assert.equal(fs.existsSync(f), false);
});

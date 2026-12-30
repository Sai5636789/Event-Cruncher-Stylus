// Step 3 PowerPoint editing against the real skit routes and a throwaway MySQL database: approval, slide edits,
// the running log, going back, the version list, the PowerPoint rebuild, locks and account isolation.
// Run with:  ECS_INTEGRATION=1 node --test cycle1Edits.integration.test.js
// (uses MYSQL_HOST/MYSQL_USER/MYSQL_PASSWORD, defaulting to the local Docker MySQL on 127.0.0.1)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const mysql = require('mysql2/promise');
const { installCycle1 } = require('./cycle1');
const { validateGenerated, linesOf } = require('./cycle1Model');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_edit_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
const TAB = randomUUID(), OTHER_TAB = randomUUID();
let admin, db, server, base, storage, alice, other, projectId;
let courseSettings = {};   // the draft's course settings (Under the Hood → Student outputs)

const skit = () => validateGenerated({
    title: 'Neu in Gainesville',
    cast: [{ key: 'h', name: 'Hans', gender: 'male', look: '' }, { key: 'a', name: 'Alice', gender: 'female', look: '' }, { key: 'f', name: 'Florian', gender: 'male', look: '' }],
    scenes: [{ title: 'Auf der Terrasse', setting: 'Terrasse', background: 'a sunny terrace', pose: 'sitting', onStage: ['h', 'a', 'f'], entering: ['a'], narration: 'Hans sitzt auf der Terrasse.', imageIds: [], lines: [
        { speakerKey: 'h', text: 'Hallo! Was machst du heute?', stageDirection: 'winkt', thoughtPicture: '', thoughtWords: 'Heute?', reactions: [{ speakerKey: 'a', icon: 'question' }] },
        { speakerKey: 'a', text: 'Ich habe Bratwurst gegessen.', stageDirection: '', thoughtPicture: '', thoughtWords: '', reactions: [] },
    ] }],
});
async function call(method, url, body, { user = alice, tab = TAB } = {}) {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Test-User': String(user), 'X-ECS-Recording-Context': tab }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
}
const post = (url, body, as) => call('POST', url, body, as), get = (url, as) => call('GET', url, undefined, as);
const edit = (key, changes, version, note) => post(`/api/cycle1/projects/${projectId}/slides/${key}`, { version, changes, note });
const linesFor = script => linesOf(script).map(l => ({ id: l.id, text: l.text, comment: l.comment || '' }));
const log = async () => (await get(`/api/cycle1/projects/${projectId}/log`)).body.entries;

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 5 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    alice = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('a', 64))"))[0].insertId;
    other = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('b', 64))"))[0].insertId;
    storage = fs.mkdtempSync(path.join(os.tmpdir(), 'ecs-edit-'));
    const app = express(); app.use(express.json());
    const authenticate = (req, res, next) => { req.workspaceUser = Number(req.headers['x-test-user']); next(); };
    installCycle1(app, db, authenticate, async () => ({ settings: { criteria: {}, vocabulary: [] }, revision: 1 }), null,
        { env: {}, imageEngine: null, storageRoot: storage, assignmentFor: async () => ({ settings: courseSettings }), engine: async () => { throw new Error('Engine 1 is not used here'); }, synthesize: async (text, signal) => { if (text !== 'WAIT') throw new Error('no voices here'); await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('Draft audio was stopped.'), { status: 503, code: 'TTS_STOPPED' })))); } });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
    await get('/api/cycle1/current');   // creates the tables
    projectId = randomUUID();
    await db.execute('INSERT INTO cycle1_projects (id, workspace_id, title, current_version) VALUES (?, ?, ?, 1)', [projectId, alice, 'Neu in Gainesville']);
    await db.execute('INSERT INTO cycle1_tabs (workspace_id, context_id, project_id) VALUES (?, ?, ?)', [alice, TAB, projectId]);
    await db.execute('INSERT INTO cycle1_versions (project_id, version, script, inputs, editor_id) VALUES (?, 1, ?, ?, ?)', [projectId, JSON.stringify(skit()), JSON.stringify({ originalVersion: 1, imageRefs: [] }), alice]);
});
after(async () => {
    if (!enabled) return;
    server?.close(); await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end();
    fs.rmSync(storage, { recursive: true, force: true });
});

test('slide edits: approval first, a new approved version per real change, and every change in the log', { skip: !enabled }, async () => {
    let state = (await get(`/api/cycle1/projects/${projectId}`)).body;
    const first = linesOf(state.script)[0].id;
    // Not approved yet: no editing and no PowerPoint.
    let r = await edit(first, { text: 'Hallo!' }, 1);
    assert.equal(r.status, 409); assert.match(r.body.error, /Approve the skit before editing/);
    assert.match((await post(`/api/cycle1/projects/${projectId}/build`, { version: 1 })).body.error, /Approve the skit/);

    // Approve: logged once; approving again, unchanged, logs nothing and saves no version.
    r = await post(`/api/cycle1/projects/${projectId}/review`, { version: 1, finish: true, lines: linesFor(state.script) });
    assert.equal(r.body.project.version, 1); assert.equal(r.body.project.reviewedVersion, 1);
    await post(`/api/cycle1/projects/${projectId}/review`, { version: 1, finish: true, lines: linesFor(state.script) });
    assert.deepEqual((await log()).map(e => e.action), ['approve']);

    // A real edit: version 2, still approved, with the reason and readable values in the log.
    r = await edit(first, { text: 'Hallo! Was machst du morgen?', thoughtWords: 'Morgen?' }, 1, 'morgen passt besser');
    assert.equal(r.status, 200);
    state = r.body;
    assert.equal(state.project.version, 2); assert.equal(state.project.reviewedVersion, 2);
    assert.equal(linesOf(state.script)[0].text, 'Hallo! Was machst du morgen?');
    const entries = await log();
    assert.deepEqual(entries.slice(0, 2).map(e => [e.action, e.version, e.slide, e.field, e.before, e.after, e.note, e.editorId]), [
        ['edit', 2, 'Slide 3 · Hans', 'thoughtWords', 'Heute?', 'Morgen?', 'morgen passt besser', alice],
        ['edit', 2, 'Slide 3 · Hans', 'text', 'Hallo! Was machst du heute?', 'Hallo! Was machst du morgen?', 'morgen passt besser', alice],
    ]);
    assert.equal(entries[0].slideKey, first);

    // The same values again: no version, no log entry.
    r = await edit(first, { text: 'Hallo! Was machst du morgen?' }, 2);
    assert.equal(r.body.project.version, 2); assert.equal((await log()).length, 3);

    // A refused edit changes nothing and leaves the draft unlocked.
    r = await edit(first, { reactions: [{ speakerId: linesOf(state.script)[0].speakerId, icon: 'heart' }] }, 2);
    assert.equal(r.status, 422); assert.match(r.body.error, /own line/);
    assert.equal((await get(`/api/cycle1/projects/${projectId}`)).body.project.busy, false);

    // An old version number is refused; so are unknown slides and an over-long reason.
    assert.equal((await edit(first, { text: 'Hallo' }, 1)).status, 409);
    assert.equal((await edit('line_missing', { text: 'Hallo' }, 2)).status, 422);
    assert.equal((await edit('bad key!', { text: 'Hallo' }, 2)).status, 404);
    assert.equal((await edit(first, { text: 'Hallo' }, 2, 'x'.repeat(501))).status, 422);
    assert.equal((await get(`/api/cycle1/projects/${projectId}`)).body.project.version, 2);
});

test('another account cannot read, edit, switch versions in or see the log of this skit', { skip: !enabled }, async () => {
    const state = (await get(`/api/cycle1/projects/${projectId}`)).body, key = linesOf(state.script)[0].id;
    const as = { user: other, tab: OTHER_TAB };
    for (const r of [
        await post(`/api/cycle1/projects/${projectId}/slides/${key}`, { version: state.project.version, changes: { text: 'Hack' } }, as),
        await post(`/api/cycle1/projects/${projectId}/revert`, { version: state.project.version, to: 1 }, as),
        await get(`/api/cycle1/projects/${projectId}/log`, as),
        await get(`/api/cycle1/projects/${projectId}/versions`, as),
    ]) assert.equal(r.status, 404);
    // The same account in a tab the skit is not linked to sees nothing either.
    assert.equal((await get(`/api/cycle1/projects/${projectId}/log`, { user: alice, tab: OTHER_TAB })).status, 404);
    assert.equal(linesOf((await get(`/api/cycle1/projects/${projectId}`)).body.script)[0].text, 'Hallo! Was machst du morgen?');
});

test('a running step locks the draft: the edit waits its turn instead of overwriting', { skip: !enabled }, async () => {
    const state = (await get(`/api/cycle1/projects/${projectId}`)).body, key = linesOf(state.script)[0].id;
    await db.execute('UPDATE cycle1_projects SET busy_token = ?, busy_until = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE id = ?', [randomUUID(), projectId]);
    const r = await edit(key, { stageDirection: 'lacht' }, state.project.version);
    assert.equal(r.status, 409); assert.match(r.body.error, /Another step is running/);
    await db.execute('UPDATE cycle1_projects SET busy_token = NULL, busy_until = NULL WHERE id = ?', [projectId]);
    assert.equal((await edit(key, { stageDirection: 'lacht' }, state.project.version)).status, 200);
});

test('scene edits, the PowerPoint rebuild after an edit, and the version list', { skip: !enabled }, async () => {
    let state = (await get(`/api/cycle1/projects/${projectId}`)).body;
    const names = Object.fromEntries(state.script.cast.map(s => [s.name, s.id])), narration = state.build.slides[1].key;
    // Florian only watches: he can leave the stage. Hans speaks: he cannot.
    let r = await edit(narration, { onStage: [names.Hans, names.Alice], background: 'a rainy terrace' }, state.project.version);
    assert.equal(r.status, 200); state = r.body;
    assert.deepEqual(state.script.scenes[0].onStage, [names.Hans, names.Alice]);
    r = await edit(narration, { onStage: [names.Alice] }, state.project.version);
    assert.equal(r.status, 422); assert.match(r.body.error, /Hans speaks/);

    // The approved, edited version builds its slides and PowerPoint (drawn pictures: no image service here).
    for (let i = 0; i < 40 && !state.build.done; i++) {
        r = await post(`/api/cycle1/projects/${projectId}/build`, { version: state.project.version });
        assert.equal(r.status, 200, r.body.error); state = r.body;
    }
    assert.ok(state.build.done && state.build.pptx);
    assert.equal(state.build.ready, state.build.total);

    const versions = (await get(`/api/cycle1/projects/${projectId}/versions`)).body;
    assert.equal(versions.current, state.project.version); assert.equal(versions.approved, state.project.version);
    assert.deepEqual(versions.versions.map(v => v.version), [4, 3, 2, 1]);
    assert.equal(versions.versions[0].pptx, state.build.pptx);
    assert.deepEqual(versions.versions[0].actions, { edit: 2 });
    assert.deepEqual(versions.versions[3].actions, { approve: 1 });
    assert.equal(versions.versions[3].title, 'Neu in Gainesville');
});

test('going to another version makes it the one in use; every version stays saved and the step is logged', { skip: !enabled }, async () => {
    let state = (await get(`/api/cycle1/projects/${projectId}`)).body;
    const builtPptx = state.build.pptx, v1 = (await db.execute('SELECT script FROM cycle1_versions WHERE project_id = ? AND version = 1', [projectId]))[0][0].script;
    for (const to of [0, state.project.version, 99, '1', 1.5]) assert.equal((await post(`/api/cycle1/projects/${projectId}/revert`, { version: state.project.version, to })).status, 422, String(to));
    let r = await post(`/api/cycle1/projects/${projectId}/revert`, { version: 4, to: 1, note: 'zurück zum Anfang' });
    assert.equal(r.status, 200); state = r.body;
    assert.equal(state.project.version, 1); assert.equal(state.project.reviewedVersion, 1);
    assert.deepEqual(state.script, typeof v1 === 'string' ? JSON.parse(v1) : v1);
    const [entry] = await log();
    assert.deepEqual([entry.action, entry.version, entry.before, entry.after, entry.note], ['revert', 1, 'version 4', 'version 1', 'zurück zum Anfang']);
    let versions = (await get(`/api/cycle1/projects/${projectId}/versions`)).body;
    assert.deepEqual(versions.versions.map(v => v.version), [4, 3, 2, 1]);
    assert.equal(versions.current, 1);
    assert.deepEqual(versions.versions[3].actions, { approve: 1 });          // going to a version is not counted as work on it
    // Forward again to version 4: its PowerPoint is still there, nothing is made again.
    r = await post(`/api/cycle1/projects/${projectId}/revert`, { version: 1, to: 4 });
    assert.equal(r.body.project.version, 4); assert.equal(r.body.build.pptx, builtPptx); assert.equal(r.body.build.done, true);
    // Back to 1 and edit: the new version gets the next free number, 5; versions 2–4 stay.
    r = await post(`/api/cycle1/projects/${projectId}/revert`, { version: 4, to: 1 });
    r = await edit(linesOf(r.body.script)[1].id, { stageDirection: 'lacht' }, 1);
    assert.equal(r.status, 200); assert.equal(r.body.project.version, 5); assert.equal(r.body.project.reviewedVersion, 5);
    versions = (await get(`/api/cycle1/projects/${projectId}/versions`)).body;
    assert.deepEqual(versions.versions.map(v => v.version), [5, 4, 3, 2, 1]);
    // The old version number is refused after a switch.
    assert.equal((await post(`/api/cycle1/projects/${projectId}/revert`, { version: 4, to: 2 })).status, 409);
});

test('deleting a version removes its skit, its PowerPoint and its files, keeps what others use, and never reuses its number', { skip: !enabled }, async () => {
    const files = () => new Set(fs.readdirSync(storage));
    let state = (await get(`/api/cycle1/projects/${projectId}`)).body;
    assert.equal(state.project.version, 5);
    const del = (n, version = 5) => post(`/api/cycle1/projects/${projectId}/versions/${n}/delete`, { version });
    // The version in use, a version that is not there, and an old version number are refused.
    let r = await del(5); assert.equal(r.status, 422); assert.match(r.body.error, /Go to another version first/);
    assert.equal((await del(99)).status, 404);
    assert.equal((await del('x')).status, 404);
    assert.equal((await del(4, 4)).status, 409);
    // Version 4 has a PowerPoint and slides of its own; version 5 shares many slides with it.
    const [v4assets] = await db.execute('SELECT id, kind, source_hash, storage_key FROM cycle1_assets WHERE project_id = ? AND version = 4', [projectId]);
    const pptx = v4assets.find(a => a.kind === 'pptx');
    assert.ok(pptx && files().has(pptx.storage_key));
    r = await del(4);
    assert.equal(r.status, 200); assert.equal(r.body.project.version, 5);
    assert.deepEqual((await get(`/api/cycle1/projects/${projectId}/versions`)).body.versions.map(v => v.version), [5, 3, 2, 1]);
    assert.equal((await db.execute('SELECT COUNT(*) AS n FROM cycle1_assets WHERE id = ?', [pptx.id]))[0][0].n, 0);
    assert.ok(!files().has(pptx.storage_key));
    // What is left of version 4's files is only what a saved version still uses, and those files are still on disk.
    const [left] = await db.execute('SELECT source_hash, storage_key FROM cycle1_assets WHERE project_id = ? AND version = 4', [projectId]);
    assert.ok(left.length > 0 && left.length < v4assets.length);
    for (const a of left) assert.ok(!a.storage_key || files().has(a.storage_key));
    const [entry] = await log();
    assert.deepEqual([entry.action, entry.version, entry.before], ['delete', 4, 'version 4']);
    assert.equal((await post(`/api/cycle1/projects/${projectId}/revert`, { version: 5, to: 4 })).status, 422);
    // Version 5 still builds, using the kept slides.
    for (let i = 0; i < 40 && !state.build.done; i++) { r = await post(`/api/cycle1/projects/${projectId}/build`, { version: 5 }); assert.equal(r.status, 200, r.body.error); state = r.body; }
    assert.ok(state.build.done && state.build.pptx);
    // Deleting the newest version does not free its number: after deleting 5 the next edit gets 6, and after deleting 6 it gets 7.
    r = await post(`/api/cycle1/projects/${projectId}/revert`, { version: 5, to: 3 });
    r = await post(`/api/cycle1/projects/${projectId}/versions/5/delete`, { version: 3 });
    assert.equal(r.status, 200);
    r = await edit(linesOf(r.body.script)[0].id, { stageDirection: 'staunt' }, 3);
    assert.equal(r.body.project.version, 6);
    r = await post(`/api/cycle1/projects/${projectId}/revert`, { version: 6, to: 3 });
    r = await post(`/api/cycle1/projects/${projectId}/versions/6/delete`, { version: 3 });
    r = await edit(linesOf(r.body.script)[0].id, { stageDirection: 'jubelt' }, 3);
    assert.equal(r.body.project.version, 7);
    assert.deepEqual((await get(`/api/cycle1/projects/${projectId}/versions`)).body.versions.map(v => v.version), [7, 3, 2, 1]);
});

test('a Review-draft change is logged per line, needs approval again, and slide edits wait for it', { skip: !enabled }, async () => {
    let state = (await get(`/api/cycle1/projects/${projectId}`)).body;
    const lines = linesFor(state.script); lines[1] = { ...lines[1], text: 'Ich habe eine Brezel gegessen.', comment: 'Brezel' };
    const was = state.project.version;
    let r = await post(`/api/cycle1/projects/${projectId}/review`, { version: was, finish: false, lines });
    state = r.body;
    assert.ok(state.project.version > was); assert.equal(state.project.reviewedVersion, null);
    const entries = await log();
    assert.deepEqual(entries.slice(0, 2).map(e => [e.action, e.field, e.before, e.after]), [['script', 'comment', '(empty)', 'Brezel'], ['script', 'text', 'Ich habe Bratwurst gegessen.', 'Ich habe eine Brezel gegessen.']]);
    r = await edit(linesOf(state.script)[0].id, { text: 'Hallo!' }, state.project.version);
    assert.equal(r.status, 409);
    r = await post(`/api/cycle1/projects/${projectId}/review`, { version: state.project.version, finish: true, lines });
    assert.equal(r.body.project.reviewedVersion, state.project.version);
    assert.equal((await log())[0].action, 'approve');
});

test('the skit still opens after its first version was deleted', { skip: !enabled }, async () => {
    const state = (await get(`/api/cycle1/projects/${projectId}`)).body;
    let r = await post(`/api/cycle1/projects/${projectId}/revert`, { version: state.project.version, to: 2 });
    assert.equal(r.status, 200);
    r = await post(`/api/cycle1/projects/${projectId}/versions/1/delete`, { version: 2 });
    assert.equal(r.status, 200);
    r = await get(`/api/cycle1/projects/${projectId}`);
    assert.equal(r.status, 200); assert.ok(r.body.original);       // the version in use stands in for the deleted first one
});

test('a walk-in change stays on the same version, on any slide; the walkers get their own pictures and the PowerPoint is made again', { skip: !enabled }, async () => {
    const build = async state => { for (let i = 0; i < 60 && !state.build.done; i++) { const r = await post(`/api/cycle1/projects/${projectId}/build`, { version: state.project.version }); assert.equal(r.status, 200, r.body.error); state = r.body; } return state; };
    let state = await build((await get(`/api/cycle1/projects/${projectId}`)).body);
    const v = state.project.version, oldPptx = state.build.pptx, names = Object.fromEntries(state.script.cast.map(s => [s.name, s.id]));
    const versionsBefore = (await get(`/api/cycle1/projects/${projectId}/versions`)).body.versions.length;
    const second = state.build.slides[3];          // the terrace scene's second line: not the scene's first slide
    assert.equal(second.walkIn, false);
    let r = await edit(second.key, { entering: [names.Alice] }, v, 'Alice kommt später');
    assert.equal(r.status, 200, r.body.error); state = r.body;
    assert.equal(state.project.version, v, 'no new version');
    assert.equal(state.project.reviewedVersion, v, 'still approved');
    assert.deepEqual(linesOf(state.script)[1].entering, [names.Alice]);
    assert.equal((await get(`/api/cycle1/projects/${projectId}/versions`)).body.versions.length, versionsBefore);
    const [entry] = await log();
    assert.equal(entry.version, v); assert.equal(entry.field, 'entering'); assert.equal(entry.after, 'Alice'); assert.equal(entry.note, 'Alice kommt später');
    // The old PowerPoint of this version no longer matches it: it is removed, and a new one is made.
    assert.equal(state.build.pptx, null);
    assert.equal((await db.execute('SELECT COUNT(*) AS n FROM cycle1_assets WHERE id = ?', [oldPptx]))[0][0].n, 0);
    state = await build(state);
    const walking = state.build.slides.find(s => s.key === second.key);
    assert.ok(walking.walkIn && walking.walk && walking.walk.frame && walking.walk.sprite && walking.walk.from > 0 && walking.walk.from < 1);
    for (const id of [walking.walk.frame, walking.walk.sprite]) {
        const res = await fetch(`${base}/api/cycle1/projects/${projectId}/assets/${id}`, { headers: { 'x-test-user': String(alice), 'x-ecs-recording-context': TAB } });
        assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), id === walking.walk.frame ? /image\/jpeg/ : /image\/png/);
    }
    // In the PowerPoint, that slide (and the scene's first one) walk in.
    const AdmZip = require('adm-zip');
    const [[deck]] = await db.execute('SELECT storage_key FROM cycle1_assets WHERE id = ?', [state.build.pptx]);
    const zip = new AdmZip(path.join(storage, deck.storage_key));
    const index = state.build.slides.findIndex(s => s.key === second.key) + 1;
    assert.match(zip.readAsText(`ppt/slides/slide${index}.xml`), /<p:animMotion/);
    // Unticking it again is also saved into the same version.
    r = await edit(second.key, { entering: [] }, v);
    assert.equal(r.status, 200); assert.equal(r.body.project.version, v); assert.deepEqual(linesOf(r.body.script)[1].entering, []);
    // A walk-in together with another change is an ordinary edit: a new version.
    r = await edit(second.key, { entering: [names.Hans], stageDirection: 'kommt herein' }, v);
    assert.equal(r.status, 200); assert.ok(r.body.project.version > v);
});

test('a stopped draft voice is not a failure: nothing is kept, the lock is freed, and the line can be voiced again', { skip: !enabled }, async () => {
    let state = (await get(`/api/cycle1/projects/${projectId}`)).body;
    // Review-draft: the first line says WAIT, so the stub voice waits until it is stopped.
    const lines = linesFor(state.script); lines[0].text = 'WAIT';
    let r = await post(`/api/cycle1/projects/${projectId}/review`, { version: state.project.version, lines });
    assert.equal(r.status, 200, r.body.error); state = r.body;
    const lineId = linesOf(state.script)[0].id;
    const running = post(`/api/cycle1/projects/${projectId}/audio/${lineId}`, { version: state.project.version });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal((await db.execute("SELECT COUNT(*) AS n FROM cycle1_assets WHERE project_id = ? AND kind = 'audio' AND status = 'generating'", [projectId]))[0][0].n, 1);
    r = await post(`/api/cycle1/projects/${projectId}/audio-stop`, {});
    assert.deepEqual(r.body, { stopped: true });
    r = await running;
    assert.equal(r.status, 503); assert.match(r.body.error, /stopped/);
    const [rows] = await db.execute("SELECT status FROM cycle1_assets WHERE project_id = ? AND kind = 'audio' AND line_id = ?", [projectId, lineId]);
    assert.deepEqual(rows, [], 'no failed row for a stopped voice');
    assert.equal((await db.execute('SELECT busy_token FROM cycle1_projects WHERE id = ?', [projectId]))[0][0].busy_token, null);
    // A voice that really fails is still marked failed, with a message.
    const other = linesOf(state.script)[1].id;
    r = await post(`/api/cycle1/projects/${projectId}/audio/${other}`, { version: state.project.version });
    assert.equal(r.status, 503);
    const [[failed]] = await db.execute("SELECT status, error FROM cycle1_assets WHERE project_id = ? AND kind = 'audio' AND line_id = ?", [projectId, other]);
    assert.equal(failed.status, 'failed'); assert.ok(failed.error);
});

test('a refused first Spin leaves no empty skit behind, and the same request can be tried again', { skip: !enabled }, async () => {
    const tab = randomUUID(), requestId = randomUUID();
    let r = await post('/api/cycle1/spin', { requestId }, { tab });
    assert.ok(r.status >= 400);
    assert.equal((await db.execute('SELECT COUNT(*) AS n FROM cycle1_tabs WHERE context_id = ?', [tab]))[0][0].n, 0);
    assert.equal((await db.execute('SELECT COUNT(*) AS n FROM cycle1_projects WHERE workspace_id = ? AND current_version = 0', [alice]))[0][0].n, 0);
    assert.equal((await db.execute('SELECT COUNT(*) AS n FROM cycle1_operations WHERE request_id = ?', [requestId]))[0][0].n, 0);
    r = await post('/api/cycle1/spin', { requestId }, { tab });
    assert.ok(r.status >= 400 && r.status !== 409, `retry is refused for the same reason, not as a conflict (${r.status})`);
    assert.equal((await db.execute('SELECT COUNT(*) AS n FROM cycle1_tabs WHERE context_id = ?', [tab]))[0][0].n, 0);
    // A later Spin in a draft that already has a skit keeps that skit when it fails.
    const before = (await db.execute('SELECT COUNT(*) AS n FROM cycle1_projects WHERE id = ?', [projectId]))[0][0].n;
    r = await post('/api/cycle1/spin', { requestId: randomUUID() });
    assert.ok(r.status >= 400);
    assert.equal((await db.execute('SELECT COUNT(*) AS n FROM cycle1_projects WHERE id = ?', [projectId]))[0][0].n, before);
});

test('from a new, unapproved draft the student can go back to an older version, which keeps its own approval', { skip: !enabled }, async () => {
    let state = (await get(`/api/cycle1/projects/${projectId}`)).body;
    // Make sure the version in use is an unapproved draft (a Review-draft change without approving).
    const lines = linesFor(state.script); lines[1].text += ' Neu.';
    let r = await post(`/api/cycle1/projects/${projectId}/review`, { version: state.project.version, lines });
    assert.equal(r.status, 200, r.body.error); state = r.body;
    const draft = state.project.version;
    assert.equal(state.project.reviewedVersion, null);
    let list = (await get(`/api/cycle1/projects/${projectId}/versions`)).body;
    assert.equal(list.you, alice);
    const older = list.versions.find(v => v.approved && v.version !== draft);
    assert.ok(older, 'an approved older version is listed');
    assert.equal(list.versions.find(v => v.version === draft).approved, false);
    // Going back works from the draft, and the approved version comes back approved, with its PowerPoint allowed.
    r = await post(`/api/cycle1/projects/${projectId}/revert`, { version: draft, to: older.version });
    assert.equal(r.status, 200, r.body.error);
    assert.equal(r.body.project.version, older.version); assert.equal(r.body.project.reviewedVersion, older.version);
    assert.equal((await post(`/api/cycle1/projects/${projectId}/build`, { version: older.version })).status, 200);
    // Going forward to the draft brings it back as a draft: no PowerPoint until it is approved.
    r = await post(`/api/cycle1/projects/${projectId}/revert`, { version: older.version, to: draft });
    assert.equal(r.status, 200); assert.equal(r.body.project.version, draft); assert.equal(r.body.project.reviewedVersion, null);
    assert.equal((await post(`/api/cycle1/projects/${projectId}/build`, { version: draft })).status, 409);
    // Approving it marks that version approved for good.
    r = await post(`/api/cycle1/projects/${projectId}/review`, { version: draft, finish: true, lines: linesFor(r.body.script) });
    assert.equal(r.body.project.reviewedVersion, draft);
    list = (await get(`/api/cycle1/projects/${projectId}/versions`)).body;
    assert.equal(list.versions.find(v => v.version === draft).approved, true);
    r = await post(`/api/cycle1/projects/${projectId}/revert`, { version: draft, to: older.version });
    r = await post(`/api/cycle1/projects/${projectId}/revert`, { version: older.version, to: draft });
    assert.equal(r.body.project.reviewedVersion, draft, 'it stays approved after going away and back');
    const actions = (await log()).slice(0, 4).map(e => e.action);
    assert.deepEqual(actions, ['revert', 'revert', 'approve', 'revert']);
});

test('Student outputs: with the PowerPoint off nothing PowerPoint can be made, edited or downloaded; switched back on, it is all there again', { skip: !enabled }, async () => {
    let state = (await get(`/api/cycle1/projects/${projectId}`)).body;
    if (state.project.reviewedVersion !== state.project.version) state = (await post(`/api/cycle1/projects/${projectId}/review`, { version: state.project.version, finish: true, lines: linesFor(state.script) })).body;
    for (let i = 0; i < 40 && !state.build.done; i++) state = (await post(`/api/cycle1/projects/${projectId}/build`, { version: state.project.version })).body;
    const deck = state.build.pptx, v = state.project.version;
    assert.ok(deck); assert.deepEqual(state.outputs, { type: 2, pptx: true, mp4: false, report: true, reportDetail: 'full', recording: true, allRecorded: false });
    assert.ok(state.exports.some(e => e.kind === 'pptx'));

    courseSettings = { outputPptx: false, outputMp4: true };   // MP4 needs the PowerPoint, so it is off too
    try {
        state = (await get(`/api/cycle1/projects/${projectId}`)).body;
        assert.deepEqual(state.outputs, { type: 2, pptx: false, mp4: false, report: true, reportDetail: 'full', recording: true, allRecorded: false });
        assert.ok(!state.exports.some(e => e.kind === 'pptx'), 'the PowerPoint is hidden');
        for (const r of [await post(`/api/cycle1/projects/${projectId}/build`, { version: v }),
            await post(`/api/cycle1/projects/${projectId}/exports`, { version: v, format: 'pptx' }),
            await post(`/api/cycle1/projects/${projectId}/exports`, { version: v, format: 'mp4' }),
            await edit(state.build.slides[1].key, { background: 'a dark terrace' }, v),
            await get(`/api/cycle1/projects/${projectId}/assets/${deck}`)]) {
            assert.equal(r.status, 403); assert.equal(r.body.code, 'OUTPUT_OFF'); assert.match(r.body.error, /turned off the (PowerPoint|MP4 video) for this course/);
        }
        const versions = (await get(`/api/cycle1/projects/${projectId}/versions`)).body;
        assert.equal(versions.outputs.pptx, false); assert.ok(versions.versions.every(x => x.pptx === null));
        assert.equal((await get(`/api/cycle1/projects/${projectId}`)).body.project.version, v, 'nothing was changed');
    } finally { courseSettings = {}; }

    // A narrative course (simulation type 1) has no PowerPoint or MP4, even with their switches on, and says why.
    courseSettings = { simulationType: 1, outputPptx: true, outputMp4: true };
    try {
        state = (await get(`/api/cycle1/projects/${projectId}`)).body;
        assert.deepEqual(state.outputs, { type: 1, pptx: false, mp4: false, report: true, reportDetail: 'full', recording: true, allRecorded: false });
        for (const r of [await post(`/api/cycle1/projects/${projectId}/build`, { version: v }), await get(`/api/cycle1/projects/${projectId}/assets/${deck}`)]) {
            assert.equal(r.status, 403); assert.equal(r.body.error, 'This course makes a narrative with pictures, so there is no PowerPoint or MP4.');
        }
    } finally { courseSettings = {}; }

    // Back on: the same PowerPoint is shown and served again; nothing was deleted.
    state = (await get(`/api/cycle1/projects/${projectId}`)).body;
    assert.equal(state.build.pptx, deck); assert.ok(state.exports.some(e => e.id === deck));
    assert.equal((await fetch(`${base}/api/cycle1/projects/${projectId}/assets/${deck}`, { headers: { 'X-Test-User': String(alice), 'X-ECS-Recording-Context': TAB } })).status, 200);
    assert.equal((await get(`/api/cycle1/projects/${projectId}/versions`)).body.versions[0].pptx, deck);
});

test('clearing the skit also clears its log', { skip: !enabled }, async () => {
    assert.ok((await db.execute('SELECT COUNT(*) AS n FROM cycle1_log WHERE project_id = ?', [projectId]))[0][0].n > 0);
    const r = await call('DELETE', '/api/cycle1/projects');
    assert.equal(r.body.cleared, 1);
    assert.equal((await db.execute('SELECT COUNT(*) AS n FROM cycle1_log WHERE project_id = ?', [projectId]))[0][0].n, 0);
});

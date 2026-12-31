// "Record your lines" against the real skit routes, real FFmpeg and a throwaway MySQL database: takes per line,
// the chosen take, out-of-date takes after an edit, bad recordings, other accounts, the course switch,
// takes copied from the Grammar Cruncher Recording Space, and clearing the skit.
// Run with:  ECS_INTEGRATION=1 node --test cycle1Takes.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const mysql = require('mysql2/promise');
const { installCycle1 } = require('./cycle1');
const { validateGenerated, linesOf } = require('./cycle1Model');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_takes_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
const TAB = randomUUID(), OTHER_TAB = randomUUID();
let admin, db, server, base, storage, alice, other, projectId, courseSettings = {};

const skit = () => validateGenerated({
    title: 'Neu in Gainesville',
    cast: [{ key: 'h', name: 'Hans', gender: 'male', look: '' }, { key: 'a', name: 'Alice', gender: 'female', look: '' }],
    scenes: [{ title: 'Auf der Terrasse', setting: 'Terrasse', background: 'a sunny terrace', pose: 'sitting', onStage: ['h', 'a'], entering: [], narration: '', imageIds: [], lines: [
        { speakerKey: 'h', text: 'Hallo! Was machst du heute?', stageDirection: '', thoughtPicture: '', thoughtWords: '', reactions: [] },
        { speakerKey: 'a', text: 'Ich habe Bratwurst gegessen.', stageDirection: '', thoughtPicture: '', thoughtWords: '', reactions: [] },
    ] }],
});
// A recording as a browser makes it (Opus in WebM), made here by FFmpeg from a tone.
const sound = seconds => execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-c:a', 'libopus', '-f', 'webm', 'pipe:1']);
async function call(method, url, { body, form, user = alice, tab = TAB } = {}) {
    const headers = { 'X-Test-User': String(user), 'X-ECS-Recording-Context': tab };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + url, { method, headers, body: form || (body === undefined ? undefined : JSON.stringify(body)) });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, type, body: type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer()) };
}
const takes = (as) => call('GET', `/api/cycle1/projects/${projectId}/takes`, as);
function record(lineId, audio, version, as) {
    const form = new FormData();
    form.append('version', String(version));
    form.append('audio', new Blob([audio], { type: 'audio/webm' }), 'take.webm');
    return call('POST', `/api/cycle1/projects/${projectId}/takes/line/${lineId}`, { form, ...as });
}
const current = async () => (await call('GET', `/api/cycle1/projects/${projectId}`)).body;
const approve = async state => (await call('POST', `/api/cycle1/projects/${projectId}/review`, { body: { version: state.project.version, finish: true, lines: linesOf(state.script).map(l => ({ id: l.id, text: l.text, comment: '' })) } })).body;
const files = () => fs.readdirSync(storage).filter(f => f.startsWith('take-'));

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 5 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    alice = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('a', 64))"))[0].insertId;
    other = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('b', 64))"))[0].insertId;
    // The Grammar Cruncher Recording Space's table (only the columns read here).
    await db.query(`CREATE TABLE tdp_recordings (id INT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, script_id VARCHAR(128) NOT NULL, speech_act_id VARCHAR(128) NOT NULL,
        utterance_text TEXT, audio_data LONGBLOB NOT NULL, duration_ms INT)`);
    storage = fs.mkdtempSync(path.join(os.tmpdir(), 'ecs-takes-'));
    const app = express(); app.use(express.json());
    const authenticate = (req, res, next) => { req.workspaceUser = Number(req.headers['x-test-user']); next(); };
    installCycle1(app, db, authenticate, async () => ({ settings: { criteria: {}, vocabulary: [] }, revision: 1 }), null,
        { env: {}, imageEngine: null, storageRoot: storage, assignmentFor: async () => ({ settings: courseSettings }), engine: async () => { throw new Error('not used'); }, synthesize: async () => { throw new Error('no voices here'); } });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
    await call('GET', '/api/cycle1/current');   // creates the tables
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

test('a line is recorded after approval; every take is kept, the newest is chosen, and the student can choose or delete one', { skip: !enabled }, async () => {
    let state = await current();
    const [first, second] = linesOf(state.script).map(l => l.id);
    let r = await takes();
    assert.equal(r.status, 200); assert.equal(r.body.total, 2); assert.equal(r.body.recorded, 0);
    assert.deepEqual(r.body.lines.map(l => [l.speaker, l.status]), [['Hans', 'missing'], ['Alice', 'missing']]);

    r = await record(first, sound(1.5), 1);
    assert.equal(r.status, 409); assert.match(r.body.error, /Approve the skit before recording/);
    state = await approve(state);

    r = await record(first, sound(1.5), state.project.version);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const one = r.body.take;
    assert.equal(r.body.recorded, 1); assert.equal(r.body.lines[0].status, 'recorded');
    assert.ok(Math.abs(r.body.lines[0].takes[0].durationMs - 1500) < 150, `about 1.5 s, got ${r.body.lines[0].takes[0].durationMs}`);

    // The browser's WebM became a plain WAV on the server.
    const audio = await call('GET', `/api/cycle1/projects/${projectId}/takes/${one}/audio`);
    assert.equal(audio.status, 200); assert.equal(audio.type, 'audio/wav'); assert.equal(audio.body.subarray(0, 4).toString(), 'RIFF');

    r = await record(first, sound(2), state.project.version);
    const two = r.body.take, line = r.body.lines[0];
    assert.deepEqual(line.takes.map(t => [t.id, t.chosen]), [[two, true], [one, false]], 'newest first, and it is the chosen one');

    r = await call('POST', `/api/cycle1/projects/${projectId}/takes/${one}/choose`, { body: {} });
    assert.deepEqual(r.body.lines[0].takes.map(t => t.chosen), [false, true]);
    // Deleting the chosen take chooses the newest one left; its file is removed.
    const before = files().length;
    r = await call('DELETE', `/api/cycle1/projects/${projectId}/takes/${one}`);
    assert.deepEqual(r.body.lines[0].takes.map(t => [t.id, t.chosen]), [[two, true]]);
    assert.equal(files().length, before - 1);
    assert.equal((await call('GET', `/api/cycle1/projects/${projectId}/takes/${one}/audio`)).status, 404);

    r = await record(second, sound(1), state.project.version);
    assert.equal(r.body.recorded, 2);
});

test('a take recorded for words that were edited later shows as out of date, and is kept', { skip: !enabled }, async () => {
    let state = await current();
    const lines = linesOf(state.script).map(l => ({ id: l.id, text: l.text, comment: '' }));
    lines[0].text = 'Hallo! Was machst du morgen?';
    state = (await call('POST', `/api/cycle1/projects/${projectId}/review`, { body: { version: state.project.version, finish: false, lines } })).body;
    let r = await takes();
    assert.deepEqual(r.body.lines.map(l => l.status), ['outdated', 'recorded']);
    assert.equal(r.body.recorded, 1);
    assert.equal(r.body.lines[0].takes[0].recordedText, 'Hallo! Was machst du heute?');
    assert.equal(r.body.approved, false);
    // A new take for the new words fixes it, once the change is approved.
    state = await approve(state);
    r = await record(r.body.lines[0].lineId, sound(1.2), state.project.version);
    assert.deepEqual(r.body.lines.map(l => l.status), ['recorded', 'recorded']);
    assert.equal(r.body.lines[0].takes.length, 2);
});

test('only real recordings of a sensible length are kept, and a stale version is refused', { skip: !enabled }, async () => {
    const state = await current(), lineId = linesOf(state.script)[1].id, count = files().length;
    let r = await record(lineId, Buffer.from('this is not audio'), state.project.version);
    assert.equal(r.status, 422); assert.match(r.body.error, /could not be read/);
    r = await record(lineId, sound(0.1), state.project.version);
    assert.equal(r.status, 422); assert.match(r.body.error, /too short/);
    r = await record(lineId, sound(65), state.project.version);
    assert.equal(r.status, 422); assert.match(r.body.error, /under 60 seconds/);
    r = await record(lineId, sound(1), state.project.version - 1);
    assert.equal(r.status, 409);
    r = await record('no-such-line', sound(1), state.project.version);
    assert.equal(r.status, 404);
    assert.equal(files().length, count, 'nothing was left behind');
    assert.ok(!fs.readdirSync(storage).some(f => f.startsWith('upload-')), 'no upload left behind');
});

test('another account cannot list, hear, record, choose or delete these takes', { skip: !enabled }, async () => {
    const state = await current(), take = (await takes()).body.lines[0].takes[0].id, lineId = linesOf(state.script)[0].id;
    const as = { user: other, tab: OTHER_TAB };
    for (const r of [await takes(as), await call('GET', `/api/cycle1/projects/${projectId}/takes/${take}/audio`, as), await record(lineId, sound(1), state.project.version, as),
        await call('POST', `/api/cycle1/projects/${projectId}/takes/${take}/choose`, { body: {}, ...as }), await call('DELETE', `/api/cycle1/projects/${projectId}/takes/${take}`, as)]) assert.equal(r.status, 404);
    assert.equal((await takes()).body.lines[0].takes.length, 2, 'nothing changed');
});

test('with recording switched off for the course nothing can be recorded or played; switched on, the takes are all still there', { skip: !enabled }, async () => {
    const state = await current(), take = (await takes()).body.lines[0].takes[0].id, lineId = linesOf(state.script)[0].id;
    courseSettings = { outputRecording: false };
    try {
        assert.equal((await takes()).body.outputs.recording, false);
        for (const r of [await record(lineId, sound(1), state.project.version), await call('GET', `/api/cycle1/projects/${projectId}/takes/${take}/audio`),
            await call('POST', `/api/cycle1/projects/${projectId}/takes/${take}/choose`, { body: {} }), await call('DELETE', `/api/cycle1/projects/${projectId}/takes/${take}`)]) {
            assert.equal(r.status, 403); assert.equal(r.body.code, 'OUTPUT_OFF'); assert.match(r.body.error, /turned off recording/);
        }
        assert.equal((await current()).outputs.recording, false);
    } finally { courseSettings = {}; }
    assert.equal((await call('GET', `/api/cycle1/projects/${projectId}/takes/${take}/audio`)).status, 200);
});

test('takes recorded earlier in the Grammar Cruncher Recording Space are copied in once', { skip: !enabled }, async () => {
    const lineId = linesOf((await current()).script)[1].id;
    await db.execute('INSERT INTO tdp_recordings (user_id, script_id, speech_act_id, utterance_text, audio_data, duration_ms) VALUES (?, ?, ?, ?, ?, ?)', [alice, 'cycle1_' + projectId, lineId, 'Ich habe Bratwurst gegessen.', sound(1.4), 1400]);
    await db.execute('INSERT INTO tdp_recordings (user_id, script_id, speech_act_id, utterance_text, audio_data, duration_ms) VALUES (?, ?, ?, ?, ?, ?)', [other, 'cycle1_' + projectId, lineId, 'not hers', sound(1), 1000]);
    let r = await takes();
    let line = r.body.lines[1];
    assert.equal(line.takes.length, 2);
    assert.equal(line.takes.filter(t => t.source === 'recording-space').length, 1, 'only her own recording');
    assert.equal(line.takes.find(t => t.source === 'recording-space').chosen, false, 'the take she chose in ECS stays chosen');
    r = await takes();
    assert.equal(r.body.lines[1].takes.length, 2, 'copied once');
});

test('clearing the skit removes its takes and their files', { skip: !enabled }, async () => {
    assert.ok(files().length > 0);
    const r = await call('DELETE', '/api/cycle1/projects');
    assert.equal(r.body.cleared, 1);
    assert.equal(files().length, 0);
    const [rows] = await db.execute('SELECT COUNT(*) AS n FROM cycle1_takes');
    assert.equal(rows[0].n, 0);
});

test('a narrative course cannot make a skit: Spin is refused before anything is stored or Engine 1 is asked', { skip: !enabled }, async () => {
    const [before] = await db.query('SELECT (SELECT COUNT(*) FROM cycle1_projects) AS projects, (SELECT COUNT(*) FROM cycle1_operations) AS operations');
    courseSettings = { simulationType: 1 };
    try {
        for (const tab of [TAB, randomUUID()]) {          // the draft that has a skit, and a new one
            const r = await call('POST', '/api/cycle1/spin', { body: { requestId: randomUUID() }, tab });
            assert.equal(r.status, 403); assert.equal(r.body.code, 'OUTPUT_OFF'); assert.match(r.body.error, /narrative/);
        }
    } finally { courseSettings = {}; }
    const [after] = await db.query('SELECT (SELECT COUNT(*) FROM cycle1_projects) AS projects, (SELECT COUNT(*) FROM cycle1_operations) AS operations');
    assert.deepEqual(after, before);
});

test('a new draft with no skit yet still says what its course makes, so a narrative course opens the narrative workspace', { skip: !enabled }, async () => {
    const fresh = randomUUID();
    courseSettings = { simulationType: 1 };
    try {
        const r = await call('GET', '/api/cycle1/current', { tab: fresh });
        assert.equal(r.status, 200); assert.equal(r.body.project, null); assert.equal(r.body.outputs.type, 1);
    } finally { courseSettings = {}; }
    assert.equal((await call('GET', '/api/cycle1/current', { tab: fresh })).body.outputs.type, 2);   // a skit course
});

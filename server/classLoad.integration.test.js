// A class of 100 using the site at the same time, against a throwaway MySQL database: the request limits (requestProtection.js)
// and the voice service's shared line (voiceQueue.js) let everyone through in turn instead of turning most people away.
// Run with:  ECS_INTEGRATION=1 node --test classLoad.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const mysql = require('mysql2/promise');
const { createRequestProtection, limitsFrom } = require('./requestProtection');
const { createFairQueue } = require('./fairQueue');
const { installCycle1 } = require('./cycle1');
const { validateGenerated, linesOf } = require('./cycle1Model');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_load_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
let admin, db, server, base;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const course = new Map();   // workspace -> course
// Like the browser: a "busy, you are number N in line" answer is asked again after Retry-After, keeping the place.
async function untilDone(url, user, options = {}) {
    const seen = [];
    for (;;) {
        const r = await fetch(base + url, { method: 'POST', headers: { 'x-user': String(user), 'Content-Type': 'application/json' }, body: JSON.stringify(options.body || {}) });
        const body = await r.json();
        if (r.status === 429 && body.code === 'SERVICE_BUSY') { seen.push(body.position); await sleep(body.retryAfter * 100); continue; }
        return { status: r.status, body, seen };
    }
}

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 10 });
    const protection = createRequestProtection(db, { courseOf: async req => course.get(req.workspaceUser) || null,
        limits: { waitMs: 300, takeConcurrent: 16, mediaConcurrent: 2, aiConcurrent: 4, aiCourseMinute: 5, aiMinute: 50 } });
    const app = express(); app.use(express.json());
    const who = (req, res, next) => { req.workspaceUser = Number(req.headers['x-user']); next(); };
    const work = ms => async (req, res) => { await sleep(ms); res.json({ ok: true }); };
    app.post('/take', who, ...protection.take, work(150));
    app.post('/media', who, ...protection.media, work(1500));
    app.post('/ai', who, ...protection.ai, work(100));
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    if (!enabled) return;
    server?.close(); await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end();
});

test('100 students save a recorded take at the same moment: every take is saved, the waiting ones are told their place', { skip: !enabled }, async () => {
    const started = Date.now();
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) => untilDone('/take', i + 1)));
    assert.equal(results.filter(r => r.status === 200).length, 100, JSON.stringify(results.filter(r => r.status !== 200).slice(0, 2)));
    assert.ok(results.some(r => r.seen.length), 'some had to wait');
    assert.ok(results.flatMap(r => r.seen).every(n => Number.isInteger(n) && n >= 1 && n <= 100), 'places are numbers from 1');
    assert.ok(Date.now() - started < 20000, `took ${Date.now() - started} ms`);
});

test('a waiter keeps its place in line: the first to ask is served first, even though it had to ask again', { skip: !enabled }, async () => {
    const order = [];
    const ask = async (user, delay) => { await sleep(delay); const r = await untilDone('/media', user); order.push(user); return r; };
    // Two slots; five people ask in turn 1..5 (each media step takes 1.5 s, much longer than the 0.3 s wait).
    const results = await Promise.all([1, 2, 3, 4, 5].map((u, i) => ask(1000 + u, i * 20)));
    assert.ok(results.every(r => r.status === 200));
    assert.deepEqual(order.slice(2), [1003, 1004, 1005], 'served in the order they first asked');
    assert.ok(results[4].seen[0] >= 2, `the fifth one was told its place: ${results[4].seen}`);
});

test('the kinds of work have their own lines: a full media line does not hold up recordings', { skip: !enabled }, async () => {
    const media = Array.from({ length: 6 }, (_, i) => untilDone('/media', 2000 + i));
    await sleep(100);
    const t = Date.now(), take = await untilDone('/take', 2100);
    assert.equal(take.status, 200); assert.equal(take.seen.length, 0, 'no waiting for a recording');
    assert.ok(Date.now() - t < 1000);
    await Promise.all(media);
});

test('AI: a budget per course, so one course cannot use up the others; one AI request per person at a time', { skip: !enabled }, async () => {
    for (let u = 3001; u <= 3006; u++) course.set(u, 'course-A');
    course.set(3100, 'course-B');
    const statuses = [];
    for (let u = 3001; u <= 3006; u++) {
        const r = await fetch(base + '/ai', { method: 'POST', headers: { 'x-user': String(u) } });
        statuses.push([r.status, (await r.json()).error || 'ok']);
    }
    assert.deepEqual(statuses.slice(0, 5).map(s => s[0]), [200, 200, 200, 200, 200]);
    assert.equal(statuses[5][0], 429); assert.match(statuses[5][1], /Your course has used its ai limit for this minute/);
    const other = await fetch(base + '/ai', { method: 'POST', headers: { 'x-user': '3100' } });
    assert.equal(other.status, 200, 'another course is not affected');
    const [first, second] = await Promise.all([3200, 3200].map(u => fetch(base + '/ai', { method: 'POST', headers: { 'x-user': String(u) } })));
    assert.deepEqual([first.status, second.status].sort(), [200, 429]);
});

test('the limits can be changed with ECS_LIMIT_* settings', () => {
    process.env.ECS_LIMIT_AI_COURSE_DAY = '5000';
    try { assert.equal(limitsFrom().aiCourseDay, 5000); assert.equal(limitsFrom().takeConcurrent, 16); }
    finally { delete process.env.ECS_LIMIT_AI_COURSE_DAY; }
});

test('draft voices: the voice service gets one line at a time; other students wait in line, are told their place, and all get their voice', { skip: !enabled }, async () => {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'ecs-load-'));
    let working = 0, most = 0;
    const synthesize = async () => { working++; most = Math.max(most, working); await sleep(120); working--; return wav(); };
    const wav = () => { const header = Buffer.alloc(44), data = Buffer.alloc(4800); header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(24000, 24); header.writeUInt32LE(48000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40); return Buffer.concat([header, data]); };
    const app = express(); app.use(express.json());
    app.use((req, res, next) => { req.workspaceUser = Number(req.headers['x-test-user']); next(); });
    installCycle1(app, db, (req, res, next) => next(), async () => ({ settings: { criteria: {}, vocabulary: [] }, revision: 1 }), null,
        { env: {}, imageEngine: null, storageRoot: storage, assignmentFor: async () => ({ settings: {} }), engine: async () => { throw new Error('not used'); },
            synthesize, voiceQueue: createFairQueue({ concurrency: 1 }), voiceWaitMs: 200 });
    const voiceServer = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const voiceBase = `http://127.0.0.1:${voiceServer.address().port}`;
    try {
        await db.query('CREATE TABLE IF NOT EXISTS workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
        const first = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('f', 64))"))[0].insertId;
        const made = await fetch(voiceBase + '/api/cycle1/current', { headers: { 'x-test-user': String(first), 'X-ECS-Recording-Context': randomUUID() } });   // creates the tables
        assert.equal(made.status, 200, await made.text());
        const skit = validateGenerated({ title: 'T', cast: [{ key: 'h', name: 'Hans', gender: 'male', look: '' }], scenes: [{ title: 'S', setting: 'S', background: 'b', pose: 'sitting', onStage: ['h'], entering: [], narration: '', imageIds: [],
            lines: [{ speakerKey: 'h', text: 'Hallo!', stageDirection: '', thoughtPicture: '', thoughtWords: '', reactions: [] }] }] });
        const students = [];
        for (let i = 0; i < 8; i++) {
            const user = (await db.query("INSERT INTO workspaces (token_hash) VALUES (?)", [randomUUID().replace(/-/g, '').padEnd(64, '0')]))[0].insertId;
            const tab = randomUUID(), projectId = randomUUID();
            await db.execute('INSERT INTO cycle1_projects (id, workspace_id, title, current_version) VALUES (?, ?, ?, 1)', [projectId, user, 'T']);
            await db.execute('INSERT INTO cycle1_tabs (workspace_id, context_id, project_id) VALUES (?, ?, ?)', [user, tab, projectId]);
            await db.execute('INSERT INTO cycle1_versions (project_id, version, script, inputs, editor_id) VALUES (?, 1, ?, ?, ?)', [projectId, JSON.stringify(skit), JSON.stringify({ originalVersion: 1, imageRefs: [] }), user]);
            students.push({ user, tab, projectId, line: linesOf(skit)[0].id });
        }
        const results = await Promise.all(students.map(async s => {
            const places = [];
            for (;;) {
                const r = await fetch(`${voiceBase}/api/cycle1/projects/${s.projectId}/audio/${s.line}`, { method: 'POST', headers: { 'x-test-user': String(s.user), 'X-ECS-Recording-Context': s.tab, 'Content-Type': 'application/json' }, body: JSON.stringify({ version: 1 }) });
                const body = await r.json();
                if (r.status === 429 && body.queue === 'voice') { places.push(body.position); assert.match(body.error, /Waiting for the voice service: you are number \d+ in line/); await sleep(50); continue; }
                return { status: r.status, ready: body.audio?.[0]?.status, places };
            }
        }));
        assert.ok(results.every(r => r.status === 200 && r.ready === 'ready'), JSON.stringify(results));
        assert.equal(most, 1, 'never more than one line at the voice service');
        assert.ok(results.some(r => r.places.length), 'some students waited in line');
    } finally { voiceServer.close(); fs.rmSync(storage, { recursive: true, force: true }); }
});

test('daily counts in MySQL are exact when many requests count at once, and a refused request does not count', { skip: !enabled }, async () => {
    const protection = createRequestProtection(db, { namespace: 'daily-test', limits: { waitMs: 300, takeConcurrent: 64, takeDay: 30, takeMinute: 1000 } });
    const app = express();
    app.post('/take', (req, res, next) => { req.workspaceUser = 4001; next(); }, ...protection.take, (req, res) => res.json({ ok: true }));
    const local = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
        const url = `http://127.0.0.1:${local.address().port}/take`;
        const statuses = await Promise.all(Array.from({ length: 50 }, () => fetch(url, { method: 'POST' }).then(async r => [r.status, (await r.json()).error])));
        assert.equal(statuses.filter(([s]) => s === 200).length, 30, 'exactly the daily limit got through');
        assert.ok(statuses.filter(([s]) => s === 429).every(([, e]) => /Recording usage limit reached for you. Try again tomorrow/.test(e)));
        const [rows] = await db.query("SELECT MAX(requests) AS n FROM request_rate_buckets WHERE namespace = 'daily-test'");
        assert.equal(Number(rows[0].n), 30, 'the refused ones were not counted');
    } finally { local.close(); }
});

// The MP4 with the students' own voices, against the real skit routes, real FFmpeg and a throwaway MySQL database:
// a recorded take on one line, a draft voice made automatically for the other, Full HD at 30 fps, German subtitles,
// a chapter per scene, pieces reused between videos and after an edit, and the course switches.
// Run with:  ECS_INTEGRATION=1 node --test cycle1Video.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const mysql = require('mysql2/promise');
const { installCycle1 } = require('./cycle1');
const { validateGenerated, linesOf } = require('./cycle1Model');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_video_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
const TAB = randomUUID();
let admin, db, server, base, storage, alice, projectId, courseSettings = { outputMp4: true };
const spoken = [];   // what the draft voice was asked to say

const skit = () => validateGenerated({
    title: 'Neu in Gainesville',
    cast: [{ key: 'h', name: 'Hans', gender: 'male', look: '' }, { key: 'a', name: 'Alice', gender: 'female', look: '' }],
    scenes: [{ title: 'Auf der Terrasse', setting: 'Terrasse', background: 'a sunny terrace', pose: 'sitting', onStage: ['h', 'a'], entering: ['a'], narration: 'Hans sitzt auf der Terrasse.', imageIds: [], lines: [
        { speakerKey: 'h', text: 'Hallo! Was machst du heute?', stageDirection: '', thoughtPicture: '', thoughtWords: '', reactions: [] },
        { speakerKey: 'a', text: 'Ich habe Bratwurst gegessen.', stageDirection: '', thoughtPicture: '', thoughtWords: '', reactions: [] },
    ] }],
});
// A take as a browser makes it: 0.6 s of silence, then 1.5 s of tone (the silence should be trimmed off).
const take = () => execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5,adelay=600:all=1', '-c:a', 'libopus', '-f', 'webm', 'pipe:1']);
const draftVoice = () => execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=1.2', '-ar', '24000', '-ac', '1', '-f', 'wav', 'pipe:1']);
async function call(method, url, { body, form } = {}) {
    const headers = { 'X-Test-User': String(alice), 'X-ECS-Recording-Context': TAB };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + url, { method, headers, body: form || (body === undefined ? undefined : JSON.stringify(body)) });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, body: type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer()) };
}
const P = () => `/api/cycle1/projects/${projectId}`;
const current = async () => (await call('GET', P())).body;
async function buildDeck(state) {
    for (let i = 0; i < 40 && !state.build.done; i++) state = (await call('POST', `${P()}/build`, { body: { version: state.project.version } })).body;
    assert.ok(state.build.done, 'the PowerPoint finished'); return state;
}
async function makeVideo(voices, version) {
    let r;
    for (let i = 0; i < 40; i++) {
        r = await call('POST', `${P()}/video`, { body: { version, voices } });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        if (r.body.video) return r.body;
    }
    assert.fail('the video did not finish');
}
const segments = async () => (await db.query("SELECT COUNT(*) AS n FROM cycle1_assets WHERE kind = 'segment' AND status = 'ready'"))[0][0].n;
function probe(file) { return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_chapters', '-show_format', '-of', 'json', file]).toString()); }

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 5 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    alice = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('a', 64))"))[0].insertId;
    storage = fs.mkdtempSync(path.join(os.tmpdir(), 'ecs-video-'));
    const app = express(); app.use(express.json());
    const authenticate = (req, res, next) => { req.workspaceUser = Number(req.headers['x-test-user']); next(); };
    installCycle1(app, db, authenticate, async () => ({ settings: { criteria: {}, vocabulary: [] }, revision: 1 }), null,
        { env: {}, imageEngine: null, storageRoot: storage, assignmentFor: async () => ({ settings: courseSettings }), engine: async () => { throw new Error('not used'); },
            synthesize: async text => { spoken.push(text); return draftVoice(); } });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
    await call('GET', '/api/cycle1/current');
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

test('the MP4 with my voice: my take on line 1, a draft voice made for line 2, Full HD, subtitles and a chapter', { skip: !enabled }, async () => {
    let state = await current();
    const lines = linesOf(state.script);
    assert.equal((await call('POST', `${P()}/video`, { body: { version: 1, voices: 'mine' } })).status, 409, 'not approved yet');
    state = (await call('POST', `${P()}/review`, { body: { version: 1, finish: true, lines: lines.map(l => ({ id: l.id, text: l.text, comment: '' })) } })).body;
    let r = await call('POST', `${P()}/video`, { body: { version: 1, voices: 'mine' } });
    assert.equal(r.status, 409); assert.match(r.body.error, /Let the PowerPoint finish first/);
    state = await buildDeck(state);

    const form = new FormData(); form.append('version', '1'); form.append('audio', new Blob([take()], { type: 'audio/webm' }), 'take.webm');
    assert.equal((await call('POST', `${P()}/takes/line/${lines[0].id}`, { form })).status, 201);

    const status = (await call('GET', `${P()}/video`)).body;
    assert.deepEqual(status.recordings, { recorded: 1, outdated: 0, missing: 1, total: 2 }); assert.equal(status.allRecorded, false);
    assert.equal(status.mine.video, null); assert.equal(status.mine.fromTakes, 1); assert.equal(status.mine.lines, 2); assert.equal(status.mine.voicesToMake, 1);
    const done = await makeVideo('mine', 1);
    assert.deepEqual(spoken, ['Ich habe Bratwurst gegessen.'], 'only the line without a take got a draft voice');
    assert.equal(done.done, done.slides); assert.equal(done.slides, 4, 'title, narration, two lines');

    const file = path.join(storage, 'check.mp4');
    const video = await call('GET', `${P()}/assets/${done.video}?preview=1`);
    assert.equal(video.status, 200); fs.writeFileSync(file, video.body);
    const info = probe(file), v = info.streams.find(s => s.codec_type === 'video'), a = info.streams.find(s => s.codec_type === 'audio'), s = info.streams.find(x => x.codec_type === 'subtitle');
    assert.equal(v.codec_name, 'h264'); assert.equal(v.width, 1920); assert.equal(v.height, 1080); assert.equal(v.r_frame_rate, '30/1');
    assert.equal(a.codec_name, 'aac'); assert.equal(s.codec_name, 'mov_text'); assert.equal(s.tags.language, 'deu');
    assert.deepEqual(info.chapters.map(c => c.tags.title), ['Neu in Gainesville', 'Auf der Terrasse']);
    assert.equal(info.format.tags.title, 'Neu in Gainesville');
    // Title 4 s; narration with a walk-in: 2.3 s lead + reading; line 1: lead + the take without its 0.6 s of silence + pause.
    const [pieces] = await db.query("SELECT line_id, metadata FROM cycle1_assets WHERE kind = 'segment' AND status = 'ready'");
    const meta = Object.fromEntries(pieces.map(p => [p.line_id, typeof p.metadata === 'string' ? JSON.parse(p.metadata) : p.metadata]));
    assert.equal(meta[lines[0].id].voice, 'take'); assert.equal(meta[lines[1].id].voice, 'draft');
    assert.ok(Math.abs(meta[lines[0].id].speech - 1.5) < 0.15, `silence trimmed: ${meta[lines[0].id].speech}`);
    const total = Object.values(meta).reduce((sum, m) => sum + m.seconds, 0);
    assert.ok(Math.abs(Number(info.format.duration) - total) < 0.5, `${info.format.duration} vs ${total}`);
    assert.ok(Math.abs(Number(info.chapters[1].start_time) - meta.title.seconds) < 0.1, 'the scene chapter starts after the title slide');
    const subtitles = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', file, '-map', '0:s:0', '-f', 'srt', 'pipe:1']).toString();
    assert.match(subtitles, /Hans: Hallo! Was machst du heute\?/); assert.match(subtitles, /Alice: Ich habe Bratwurst gegessen\./); assert.match(subtitles, /Hans sitzt auf der Terrasse\./);
    // The sound is really there: the take's tone plays in line 1's slot (after title, narration and the line's lead).
    const keys = (await current()).build.slides.map(slide => slide.key);
    const start = keys.slice(0, keys.indexOf(lines[0].id)).reduce((sum, key) => sum + meta[key].seconds, 0) + meta[lines[0].id].lead;
    const loudness = at => Number(/mean_volume: (-?[\d.]+) dB/.exec(spawnSync('ffmpeg', ['-hide_banner', '-ss', String(at), '-t', '0.8', '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-']).stderr.toString())[1]);
    assert.ok(loudness(start + 0.3) > -30, 'the take plays in its slot');
    assert.ok(loudness(1) < -60, 'the title slide is silent');
});

test('the draft-voice video reuses every piece it can; both videos are listed on the version', { skip: !enabled }, async () => {
    const before = await segments(), spokenBefore = spoken.length;
    const done = await makeVideo('draft', 1);
    assert.equal(spoken.length - spokenBefore, 1, 'line 1 needed its draft voice now');
    assert.equal(await segments() - before, 1, 'only line 1 was made again');
    const status = (await call('GET', `${P()}/video`)).body;
    assert.ok(status.mine.video && status.draft.video && status.mine.video !== status.draft.video);
    assert.equal(status.draft.fromTakes, 0);
    const versions = (await call('GET', `${P()}/versions`)).body;
    assert.deepEqual(versions.versions[0].videos.map(x => x.voices).sort(), ['draft', 'mine']);
    assert.equal(versions.versions[0].videos.find(x => x.voices === 'draft').id, done.video);
});

test('after a slide edit only the changed slide is made again; my take stays on its unchanged line', { skip: !enabled }, async () => {
    let state = await current();
    const second = linesOf(state.script)[1].id;
    state = (await call('POST', `${P()}/slides/${second}`, { body: { version: state.project.version, changes: { text: 'Ich habe Pizza gegessen.' } } })).body;
    assert.equal(state.project.version, 2);
    assert.match((await call('POST', `${P()}/video`, { body: { version: 2, voices: 'mine' } })).body.error, /Let the PowerPoint finish first/);
    state = await buildDeck(state);
    const before = await segments();
    const done = await makeVideo('mine', 2);
    assert.equal(spoken.at(-1), 'Ich habe Pizza gegessen.');
    assert.equal(await segments() - before, 1, 'title, narration and line 1 were reused');
    assert.equal(done.fromTakes, 1);
});

test('the course switches: MP4 off refuses the video; recording off, or a line not recorded when every line is asked for, refuses "my recordings" but not the draft voices', { skip: !enabled }, async () => {
    courseSettings = { outputMp4: false };
    try {
        for (const r of [await call('GET', `${P()}/video`), await call('POST', `${P()}/video`, { body: { version: 2, voices: 'draft' } })]) {
            assert.equal(r.status, 403); assert.match(r.body.error, /turned off the MP4 video/);
        }
        const versions = (await call('GET', `${P()}/versions`)).body;
        assert.ok(versions.versions.every(x => x.videos.length === 0));
        courseSettings = { outputMp4: true, outputRecording: false };
        let r = await call('POST', `${P()}/video`, { body: { version: 2, voices: 'mine' } });
        assert.equal(r.status, 403); assert.match(r.body.error, /turned off recording/);
        r = await call('POST', `${P()}/video`, { body: { version: 2, voices: 'draft' } });
        assert.equal(r.status, 200);
        // The course asks for every line to be recorded: line 2 has no take, so only the draft-voice preview can be made.
        courseSettings = { outputMp4: true, outputMp4AllRecorded: true };
        const status = (await call('GET', `${P()}/video`)).body;
        assert.equal(status.allRecorded, true); assert.deepEqual(status.recordings, { recorded: 1, outdated: 0, missing: 1, total: 2 });
        r = await call('POST', `${P()}/video`, { body: { version: 2, voices: 'mine' } });
        assert.equal(r.status, 409); assert.match(r.body.error, /recording of every line before the video: 1 line still needs one/);
        assert.equal((await call('POST', `${P()}/video`, { body: { version: 2, voices: 'draft' } })).status, 200);
        r = await call('POST', `${P()}/video`, { body: { version: 2, voices: 'everyone' } });
        assert.equal(r.status, 400);
    } finally { courseSettings = { outputMp4: true }; }
});

test('when a recorded line is edited, its take is out of date: it is counted as such and the video uses the draft voice instead', { skip: !enabled }, async () => {
    let state = await current();
    const first = linesOf(state.script)[0].id;
    state = (await call('POST', `${P()}/slides/${first}`, { body: { version: state.project.version, changes: { text: 'Hallo! Was machst du morgen?' } } })).body;
    state = await buildDeck(state);
    const status = (await call('GET', `${P()}/video`)).body;
    assert.deepEqual(status.recordings, { recorded: 0, outdated: 1, missing: 1, total: 2 });
    assert.equal(status.mine.fromTakes, 0);
    courseSettings = { outputMp4: true, outputMp4AllRecorded: true };
    try {
        const r = await call('POST', `${P()}/video`, { body: { version: state.project.version, voices: 'mine' } });
        assert.equal(r.status, 409); assert.match(r.body.error, /2 lines still need one/);
    } finally { courseSettings = { outputMp4: true }; }
    const done = await makeVideo('mine', state.project.version);
    assert.equal(done.fromTakes, 0);
});

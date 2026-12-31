// Generate Script (Engine 2 writes the script) and the skit Spin keeping a complete script's words, against the real
// routes and a throwaway MySQL database. The AIs are stand-ins. Also: a full successful skit Spin through the face,
// German and topic checks, the faces lock, one script at a time per draft, and 120 drafts generating at once.
// Run with:  ECS_INTEGRATION=1 node --test scriptGenerate.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const mysql = require('mysql2/promise');
const { installWorksheetTabs } = require('./worksheetTabs');
const { installWorkspaceRecordingStore } = require('./workspaceIsolation');
const { installScriptFirst } = require('./scriptFirst');
const { installCycle1 } = require('./cycle1');
const { createBoundedUpload } = require('./boundedUpload');
const { linesOf } = require('./cycle1Model');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_script_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
let admin, db, server, base, storage, alice, courseType = 1, courseId = '11111111-1111-4111-8111-111111111111';
const TAB = randomUUID();
const settings = { criteria: {}, vocabulary: [], sourceMaterial: '', adminInstructions: '', cycle1: { language: 'German', sceneCount: 2, holdSpinUntilScript: false, minScriptLines: 2 } };
const ANSWERS = { who: 'Hans und Alice sind Studenten in Gainesville.', what: 'Sie essen zusammen und sprechen über das Wochenende.', when: 'Es ist ein sonniger Samstag im Sommer.',
    where: 'Sie sitzen auf der Terrasse an der Universität.', why: 'Alice ist neu und möchte Freunde finden.', how: 'Sie lachen viel und erzählen Geschichten.' };
const GERMAN_LINES = [['Hans', 'Hallo Alice, wie geht es dir heute?'], ['Alice', 'Mir geht es gut, danke. Und dir?'], ['Hans', 'Sehr gut! Was machst du am Wochenende?'],
    ['Alice', 'Ich möchte die Stadt sehen und neue Freunde finden.'], ['Hans', 'Dann komm doch mit uns in den Park.'], ['Alice', 'Ja, das mache ich gern!'],
    ['Hans', 'Wir treffen uns um zwei Uhr.'], ['Alice', 'Super, bis Samstag!']];

// Engine 2 (Generate Script): the first reply of `englishFirst` drafts is English, so it is sent back once.
let englishFirst = new Set(), scriptCalls = [], scriptDelay = 0;
const scriptEngine = async messages => {
    scriptCalls.push(messages);
    if (scriptDelay) await new Promise(resolve => setTimeout(resolve, scriptDelay));
    const draft = JSON.parse(messages[1].content).worksheets.who;   // each draft's own Who? answer
    if (englishFirst.has(draft) && messages.length === 2) return { lines: [{ speaker: 'Hans', text: 'Hello, how are you today and what are you doing?' }, { speaker: 'Alice', text: 'I am fine and I am going to the park with you.' }] };
    return { lines: GERMAN_LINES.map(([speaker, text]) => ({ speaker, text: draft.startsWith('Nummer') ? `${text} (${draft})` : text })) };
};
// Engine 1 (the skit Spin): returns the lines it is asked for; `changeWord` replies change one word first.
let skitCalls = [], changeWord = 0;
const skitOf = lines => {
    const keys = new Map(); for (const [speaker] of lines) if (!keys.has(speaker)) keys.set(speaker, 'k' + keys.size);
    const scene = (title, rows) => ({ title, setting: 'Terrasse', background: 'a sunny terrace', pose: 'sitting', onStage: [...keys.values()].slice(0, 4), entering: [], narration: '', imageIds: [],
        lines: rows.map(([speaker, text]) => ({ speakerKey: keys.get(speaker), text, stageDirection: '', thoughtPicture: '', thoughtWords: '', reactions: [] })) });
    const half = Math.ceil(lines.length / 2);
    return { title: 'Ein Samstag', cast: [...keys].map(([name, key]) => ({ key, name, gender: 'male', look: '' })), scenes: [scene('Auf der Terrasse', lines.slice(0, half)), scene('Im Park', lines.slice(half))] };
};
const skitEngine = async messages => {
    skitCalls.push(messages);
    const fixed = messages.find(m => m.role === 'user' && typeof m.content === 'string' && m.content.startsWith('The student finished their script'));
    let lines = fixed ? fixed.content.split('\n').slice(1).map(row => row.replace(/^\d+\. /, '').split(': ')).map(([speaker, ...rest]) => [speaker, rest.join(': ')]) : GERMAN_LINES.slice(0, 4);
    if (changeWord > 0) { changeWord--; lines = lines.map((row, i) => (i === 1 ? [row[0], row[1].replace('gut', 'prima')] : row)); }
    return skitOf(lines);
};

async function call(method, url, body, { tab = TAB } = {}) {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Test-User': String(alice), 'X-ECS-Recording-Context': tab }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => ({})) };
}
const post = (url, body, as) => call('POST', url, body, as), get = (url, as) => call('GET', url, undefined, as);
const fill = async (tab, answers = ANSWERS) => { for (const [face, text] of Object.entries(answers)) assert.equal((await post('/api/avdata/update', { face: `${face}_text`, text }, { tab })).status, 200); };
const speechActsOf = async tab => { const [[row]] = await db.query('SELECT data, revision FROM recording_tab_drafts WHERE workspace_id = ? AND context_id = ?', [alice, tab]); return { acts: (typeof row.data === 'string' ? JSON.parse(row.data) : row.data).speechActs, revision: row.revision }; };

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 10 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    alice = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('a', 64))"))[0].insertId;
    storage = fs.mkdtempSync(path.join(os.tmpdir(), 'ecs-script-'));
    const app = express(); app.use(express.json());
    const authenticate = (req, res, next) => { req.workspaceUser = Number(req.headers['x-test-user']); next(); };
    const loadSettings = async () => ({ settings, revision: 1 });
    const assignmentFor = async () => ({ id: courseId, rule: 'off', settings: { simulationType: courseType } });
    const courseIdFor = async () => courseId;
    installWorkspaceRecordingStore(app, db, authenticate);
    installWorksheetTabs(app, db, authenticate, createBoundedUpload('files'), []);
    const script = installScriptFirst(app, db, { authenticate, loadSettings, assignmentFor, engine: scriptEngine });
    installCycle1(app, db, authenticate, loadSettings, null, { env: {}, imageEngine: null, storageRoot: storage, assignmentFor, courseIdFor, engine: skitEngine, guardSpin: script.guardSpin, fixedScript: script.fixedScript });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
    await get('/api/cycle1/current');   // creates the skit tables
    await get('/api/workspace/recording');
});
after(async () => {
    if (!enabled) return;
    server?.close(); await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end();
    fs.rmSync(storage, { recursive: true, force: true });
});

test('Generate Script: empty faces are named, a narrative course has none, English is sent back, the lines become the Speech Acts', { skip: !enabled }, async () => {
    courseType = 2;
    let r = await post('/api/script/generate', {});
    assert.equal(r.status, 400); assert.equal(r.body.code, 'FACES_EMPTY'); assert.deepEqual(r.body.missing, ['who', 'what', 'when', 'where', 'why', 'how']);
    assert.equal(scriptCalls.length, 0, 'no AI call for empty faces');
    await fill(TAB);
    courseType = 1;
    r = await post('/api/script/generate', {});
    assert.equal(r.status, 403); assert.equal(r.body.code, 'OUTPUT_OFF');
    assert.equal((await get('/api/script')).body.narrative, true);
    courseType = 2;

    const before = await speechActsOf(TAB);
    englishFirst.add(ANSWERS.who);
    r = await post('/api/script/generate', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(scriptCalls.length, 2, 'the English reply was sent back once');
    assert.match(scriptCalls[1].at(-1).content, /refused: Write every line in German/);
    assert.equal(r.body.generated, 8); assert.equal(r.body.built, true); assert.equal(r.body.complete, false); assert.equal(r.body.locked, false);
    assert.deepEqual(r.body.lines.map(l => [l.speaker, l.text]), GERMAN_LINES);
    const after = await speechActsOf(TAB);
    assert.deepEqual(after.acts.map(a => [a.speaker, a.text, a.category]), GERMAN_LINES.map(([s, t]) => [s, t, 'Dialogue']));
    assert.ok(after.revision > before.revision, 'an open Recording Space reloads instead of saving over the new lines');
    // The prompt carries the six answers and asks for German lines spoken by the Who? people.
    assert.match(scriptCalls[0][0].content, /in German from the students' six worksheet answers/);
    assert.equal(JSON.parse(scriptCalls[0][1].content).worksheets.where, ANSWERS.where);
});

test('the Spin keeps a complete script word for word (one repair), a script left open is rewritten freely, then the faces are locked', { skip: !enabled }, async () => {
    // Not complete yet: the Spin writes its own dialogue.
    const free = randomUUID(); await fill(free); await post('/api/script/generate', {}, { tab: free });
    skitCalls = [];
    let r = await post('/api/cycle1/spin', { requestId: randomUUID() }, { tab: free });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(!skitCalls[0].some(m => typeof m.content === 'string' && m.content.startsWith('The student finished their script')));

    // Complete: the words are kept; a reply that changed one word is sent back once.
    r = await post('/api/script/complete', { complete: true });
    assert.equal(r.body.complete, true);
    skitCalls = []; changeWord = 1;
    r = await post('/api/cycle1/spin', { requestId: randomUUID() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(skitCalls.length, 2);
    assert.match(skitCalls[1].at(-1).content, /refused: Spoken line 2 must be exactly “Mir geht es gut, danke\. Und dir\?”/);
    const names = Object.fromEntries(r.body.script.cast.map(c => [c.id, c.name]));
    assert.deepEqual(linesOf(r.body.script).map(l => [names[l.speakerId], l.text]), GERMAN_LINES);

    // The faces and Speech Acts are now locked: no new script.
    r = await post('/api/script/generate', {});
    assert.equal(r.status, 409); assert.equal(r.body.code, 'FACES_LOCKED');
    assert.equal((await get('/api/script')).body.locked, true);

    // Generate new draft keeps the words too, and asks for fresh scenes instead of new lines.
    skitCalls = [];
    r = await post('/api/cycle1/spin', { requestId: randomUUID() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(skitCalls[0].at(-1).content, /Keep the student's script lines exactly as given/);
    assert.deepEqual(linesOf(r.body.script).map(l => l.text), GERMAN_LINES.map(([, t]) => t));
});

test('a Spin that changes the script twice saves nothing; a script with fewer lines than scenes is refused before any AI call', { skip: !enabled }, async () => {
    const tab = randomUUID(); await fill(tab); await post('/api/script/generate', {}, { tab }); await post('/api/script/complete', { complete: true }, { tab });
    changeWord = 2; skitCalls = [];
    let r = await post('/api/cycle1/spin', { requestId: randomUUID() }, { tab });
    assert.equal(r.status, 502); assert.match(r.body.error, /changed the words of your script/);
    assert.equal((await db.query('SELECT COUNT(*) AS n FROM cycle1_tabs WHERE context_id = ?', [tab]))[0][0].n, 0, 'no skit, so the faces stay open');
    assert.equal((await post('/api/avdata/update', { face: 'who_text', text: ANSWERS.who + ' Neu.' }, { tab })).status, 200);
    changeWord = 0;

    // One line, two scenes: refused with a clear reason before Engine 1 is asked.
    const short = randomUUID(); await fill(short);
    const [[row]] = await db.query('SELECT data FROM recording_tab_drafts WHERE context_id = ?', [short]).catch(() => [[null]]);
    if (!row) await get('/api/workspace/recording', { tab: short });
    await db.query("UPDATE recording_tab_drafts SET data = JSON_SET(data, '$.speechActs', CAST(? AS JSON)) WHERE context_id = ?", [JSON.stringify([{ id: 'a1', speaker: 'Hans', text: 'Hallo!' }, { id: 'a2', speaker: 'Alice', text: 'Hallo Hans!' }]), short]);
    await post('/api/script/build', {}, { tab: short }); await post('/api/script/complete', { complete: true }, { tab: short });
    settings.cycle1.sceneCount = 3; skitCalls = [];
    r = await post('/api/cycle1/spin', { requestId: randomUUID() }, { tab: short });
    settings.cycle1.sceneCount = 2;
    assert.equal(r.status, 400); assert.match(r.body.error, /Your script has 2 line\(s\), but the skit has 3 scenes/);
    assert.equal(skitCalls.length, 0);
});

test('one script at a time per draft, and 120 drafts generating at the same time each get their own lines', { skip: !enabled }, async () => {
    const tab = randomUUID(); await fill(tab);
    scriptDelay = 300;
    const [first, second] = await Promise.all([post('/api/script/generate', {}, { tab }), new Promise(resolve => setTimeout(resolve, 50)).then(() => post('/api/script/generate', {}, { tab }))]);
    assert.equal(first.status, 200); assert.equal(second.status, 429); assert.match(second.body.error, /already being written/);

    const tabs = Array.from({ length: 120 }, () => randomUUID());
    for (const [i, t] of tabs.entries()) await fill(t, { ...ANSWERS, who: `Nummer ${i}: Hans und Alice sind Studenten.` });
    scriptDelay = 50;
    const agent = new http.Agent({ keepAlive: true, maxSockets: 100 });
    const send = t => new Promise((resolve, reject) => {
        const request = http.request(base + '/api/script/generate', { method: 'POST', agent, headers: { 'Content-Type': 'application/json', 'Content-Length': 2, 'X-Test-User': String(alice), 'X-ECS-Recording-Context': t } },
            response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
        request.on('error', reject); request.end('{}');
    });
    const started = Date.now();
    const statuses = await Promise.all(tabs.map(send));
    const took = Date.now() - started;
    agent.destroy(); scriptDelay = 0;
    assert.deepEqual(statuses, Array(120).fill(200));
    for (const [i, t] of tabs.entries()) assert.ok((await speechActsOf(t)).acts.every(a => a.text.endsWith(`(Nummer ${i}: Hans und Alice sind Studenten.)`)), `draft ${i} has only its own lines`);
    assert.ok(took < 15000, `120 scripts took ${took} ms`);
});

test('a draft with no course gets no Generate Script and no Spin, and no AI is asked', { skip: !enabled }, async () => {
    const tab = randomUUID(); await fill(tab);
    courseId = null; scriptCalls = []; skitCalls = [];
    try {
        let r = await post('/api/script/generate', {}, { tab });
        assert.equal(r.status, 409); assert.equal(r.body.code, 'NO_COURSE'); assert.match(r.body.error, /Choose your course/);
        r = await post('/api/cycle1/spin', { requestId: randomUUID() }, { tab });
        assert.equal(r.status, 409); assert.equal(r.body.code, 'NO_COURSE');
        assert.equal((await get('/api/cycle1/current', { tab })).body.course, false, 'the Spin button is told there is no course');
        assert.deepEqual([scriptCalls.length, skitCalls.length], [0, 0]);
    } finally { courseId = '11111111-1111-4111-8111-111111111111'; }
    assert.equal((await get('/api/cycle1/current', { tab })).body.course, true);
});

test('an English course: English worksheets pass the Spin, an English script is kept, and the AI is told English', { skip: !enabled }, async () => {
    const english = { who: 'Maria and Tom are engineers on the bridge design team.', what: 'They test a new steel beam under a heavy load.', when: 'The test runs on Monday morning before the review.',
        where: 'They work in the structures lab at the university.', why: 'The beam must carry the load safely before it is built.', how: 'They use strain gauges and a hydraulic press.' };
    const tab = randomUUID();
    settings.cycle1.language = 'German';
    try {
        await fill(tab, english);
        let r = await post('/api/cycle1/spin', { requestId: randomUUID() }, { tab });
        assert.equal(r.status, 400); assert.match(r.body.error, /Write these worksheets in German/, 'a German course still refuses English');
        settings.cycle1.language = 'English'; scriptCalls = []; skitCalls = [];
        englishFirst.add(english.who);
        r = await post('/api/script/generate', {}, { tab });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(scriptCalls.length, 1, 'the English script is not sent back');
        assert.match(scriptCalls[0][0].content, /English skit assignment\. Write the dialogue script of a short skit in English/);
        r = await post('/api/cycle1/spin', { requestId: randomUUID() }, { tab });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.match(skitCalls[0][0].content, /English skit assignment/);
    } finally { settings.cycle1.language = 'German'; englishFirst.delete(english.who); }
});

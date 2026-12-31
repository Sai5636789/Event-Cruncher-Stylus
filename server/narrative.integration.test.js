// Narrative with Visualizations (simulation type 1) against the real routes and a throwaway MySQL database:
// Spin (type 1 only, retried requests), edits and their log, approval, the picture → Word → PDF build loop,
// downloads, going back, clearing, draft deletion and "Clear everything". Engine 1 and the pictures are fakes.
// Run with:  ECS_INTEGRATION=1 node --test narrative.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const mysql = require('mysql2/promise');
const sharp = require('sharp');
const { installNarrative } = require('./narrative');
const { installResetData } = require('./resetData');
const { purgeDraft } = require('./draftPurge');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_narr_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
const TAB = randomUUID(), TAB2 = randomUUID();
let admin, db, server, base, storage, alice, other;
let courseType = 1, courseId = '22222222-2222-4222-8222-222222222222', engineCalls = 0, drawCalls = 0, failNextDraw = false, shortDrafts = 0, asked = [];

const sentence = n => `Hans wohnt seit einem Jahr in Gainesville und studiert Deutsch an der Universität. Heute trifft er seine Freunde im Park, und sie sprechen über das Wochenende ${n}.`;
// About 115 words, so a three-section story of six paragraphs has the 600 words a narrative needs.
const paragraph = n => [1, 2, 3, 4].map(() => sentence(n)).join(' ');
const story = () => ({
    title: 'Ein Tag in Gainesville',
    sections: [
        { heading: 'Am Morgen', paragraphs: [paragraph(1), paragraph(2)], picture: 'a student on a sunny campus', imageIds: [1] },
        { heading: 'Im Park', paragraphs: [paragraph(3), paragraph(4)], picture: 'friends talking in a park', imageIds: [] },
        { heading: 'Am Abend', paragraphs: [paragraph(5), paragraph(6)], picture: 'a dinner on a terrace', imageIds: [] },
    ],
});
async function call(method, url, body, { user = alice, tab = TAB } = {}) {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Test-User': String(user), 'X-ECS-Recording-Context': tab }, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, type, headers: response.headers, body: type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer()) };
}
const post = (url, body, as) => call('POST', url, body, as), get = (url, as) => call('GET', url, undefined, as);
const files = () => fs.readdirSync(storage).filter(name => name !== 'speech-cache').sort();
let studentPicture;

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 5 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    await db.query('CREATE TABLE workspace_drafts (workspace_id INT NOT NULL, id CHAR(36) NOT NULL, deleted_at DATETIME NULL, PRIMARY KEY (workspace_id, id))');
    alice = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('a', 64))"))[0].insertId;
    other = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('b', 64))"))[0].insertId;
    storage = fs.mkdtempSync(path.join(os.tmpdir(), 'ecs-narr-'));
    const jpeg = await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#4a7' } }).jpeg().toBuffer();
    const png = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#a47' } }).png().toBuffer();
    const app = express(); app.use(express.json());
    const authenticate = (req, res, next) => { req.workspaceUser = Number(req.headers['x-test-user']); next(); };
    installNarrative(app, db, {
        authenticate, storageRoot: storage,
        loadSettings: async () => ({ settings: { criteria: {}, vocabulary: [], adminInstructions: '' }, revision: 1 }),
        assignmentFor: async () => ({ id: courseId, settings: { simulationType: courseType } }),
        // Like the skit's: the worksheets, plus a copy of the student's own picture for this version.
        collectInputs: async () => {
            studentPicture = randomUUID() + '.png';
            fs.writeFileSync(path.join(storage, studentPicture), png);
            return { source: 'Wer: Hans', worksheets: [], imageRefs: [{ id: 1, storageKey: studentPicture }] };
        },
        engine: async messages => {
            engineCalls++; asked.push(messages.map(m => ({ ...m })));
            if (shortDrafts > 0) { shortDrafts--; const short = story(); short.sections.forEach(section => { section.paragraphs = [sentence(1)]; }); return short; }
            return story();
        },
        imageEngine: { model: 'fake-images', generate: async () => { drawCalls++; if (failNextDraw) { failNextDraw = false; throw new Error('no picture'); } return jpeg; } },
    });
    installResetData(app, db, authenticate, { storageRoot: storage });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    if (!enabled) return;
    server?.close(); await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end();
    fs.rmSync(storage, { recursive: true, force: true });
});

test('a narrative: Spin, edit, approve, pictures then Word and PDF, downloads, versions, going back, log and clear', { skip: !enabled }, async () => {
    // A PowerPoint course cannot make a narrative.
    courseType = 2;
    let r = await post('/api/narrative/spin', { requestId: randomUUID() });
    assert.equal(r.status, 403); assert.equal(r.body.code, 'OUTPUT_OFF');
    courseType = 1;
    // A draft with no course: no narrative Spin, and Engine 1 is not asked.
    courseId = null;
    const callsBefore = engineCalls;
    r = await post('/api/narrative/spin', { requestId: randomUUID() });
    assert.equal(r.status, 409); assert.equal(r.body.code, 'NO_COURSE'); assert.match(r.body.error, /Choose your course/);
    assert.equal(engineCalls, callsBefore);
    courseId = '22222222-2222-4222-8222-222222222222';
    assert.equal((await post('/api/narrative/spin', { requestId: 'nope' })).status, 400);
    r = await get('/api/narrative/current');
    assert.equal(r.body.project, null); assert.equal(r.body.outputs.type, 1);

    // Spin; the same request again returns the same narrative without asking Engine 1 again.
    const requestId = randomUUID();
    r = await post('/api/narrative/spin', { requestId });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.project.id;
    assert.equal(r.body.project.version, 1); assert.equal(r.body.narrative.sections.length, 3);
    assert.ok(r.body.words >= 600);
    assert.deepEqual(r.body.pictures.map(p => p.source), ['student', 'drawn', 'drawn']);
    assert.equal(r.body.build.approved, false); assert.equal(drawCalls, 0, 'nothing is drawn before approval');
    r = await post('/api/narrative/spin', { requestId });
    assert.equal(r.body.project.version, 1); assert.equal(engineCalls, 1);

    // Another account and another draft cannot open it.
    assert.equal((await get(`/api/narrative/projects/${id}/versions`, { user: other })).status, 404);
    assert.equal((await get(`/api/narrative/projects/${id}/versions`, { tab: TAB2 })).status, 404);

    // Building before approval is refused.
    r = await post(`/api/narrative/projects/${id}/build`, { version: 1 });
    assert.equal(r.status, 409); assert.match(r.body.error, /Approve the narrative/);

    // Edit: a real change makes version 2 with a log row per change; the same text again saves nothing.
    const sections = r => r.body.narrative.sections.map(s => ({ id: s.id, heading: s.heading, text: s.paragraphs.join('\n\n'), picture: s.picture }));
    r = await get('/api/narrative/current');
    const edited = sections(r); edited[1].heading = 'Im Stadtpark'; edited[2].text += '\n\nDann gehen alle nach Hause.';
    r = await post(`/api/narrative/projects/${id}/edit`, { version: 1, title: 'Ein Tag in Gainesville', sections: edited, note: 'mehr Details' });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.project.version, 2);
    assert.equal(r.body.narrative.sections[2].paragraphs.length, 3);
    r = await post(`/api/narrative/projects/${id}/edit`, { version: 2, title: 'Ein Tag in Gainesville', sections: sections(r) });
    assert.equal(r.body.project.version, 2);
    assert.equal((await post(`/api/narrative/projects/${id}/edit`, { version: 1, title: 'x', sections: edited })).status, 409, 'an old version cannot be saved over');

    // Approve, then build: one picture per call, then both files; one failed picture does not stop the files.
    r = await post(`/api/narrative/projects/${id}/approve`, { version: 2 });
    assert.equal(r.body.build.approved, true);
    failNextDraw = true;
    let calls = 0;
    do { r = await post(`/api/narrative/projects/${id}/build`, { version: 2 }); assert.equal(r.status, 200, JSON.stringify(r.body)); calls++; } while (!r.body.build.done && calls < 6);
    assert.equal(r.body.build.done, true); assert.equal(calls, 2);
    assert.equal(r.body.build.failed, 1); assert.equal(r.body.build.ready, 2);
    const firstPdf = r.body.build.pdf;
    // Retry the failed picture: the files are made again with it.
    do { r = await post(`/api/narrative/projects/${id}/build`, { version: 2, retry: calls === 2 }); calls++; } while (!r.body.build.done && calls < 8);
    assert.equal(r.body.build.failed, 0); assert.equal(r.body.build.ready, 3); assert.notEqual(r.body.build.pdf, firstPdf);
    assert.equal(drawCalls, 3);

    // Pictures and downloads.
    const [studentSection, drawnSection] = r.body.narrative.sections;
    let file = await get(`/api/narrative/projects/${id}/pictures/${studentSection.id}`);
    assert.equal(file.status, 200); assert.equal(file.type, 'image/png');
    file = await get(`/api/narrative/projects/${id}/pictures/${drawnSection.id}`);
    assert.equal(file.type, 'image/jpeg');
    file = await call('GET', `/api/narrative/projects/${id}/assets/${r.body.build.docx}?tab=${TAB}`, undefined, { tab: '' });
    assert.equal(file.status, 200, 'the tab can come from the address'); assert.match(file.headers.get('content-disposition'), /^attachment; filename="Ein-Tag-in-Gainesville-v2\.docx"/);
    assert.equal(file.body.subarray(0, 2).toString(), 'PK');
    file = await get(`/api/narrative/projects/${id}/assets/${r.body.build.pdf}?preview=1`);
    assert.match(file.headers.get('content-disposition'), /^inline/); assert.equal(file.body.subarray(0, 5).toString(), '%PDF-');
    assert.equal((await get(`/api/narrative/projects/${id}/assets/${r.body.build.pdf}`, { user: other })).status, 404);

    // An edit after approval stays approved; only the changed picture is drawn again.
    const again = sections(r); again[1].picture = 'friends talking by a lake';
    r = await post(`/api/narrative/projects/${id}/edit`, { version: 2, title: 'Ein Tag in Gainesville', sections: again });
    assert.equal(r.body.project.version, 3); assert.equal(r.body.build.approved, true); assert.equal(r.body.build.ready, 2);
    do { r = await post(`/api/narrative/projects/${id}/build`, { version: 3 }); } while (!r.body.build.done);
    assert.equal(drawCalls, 4);

    // Versions and going back to version 1 (not approved): its files are gone from use, version numbers keep going up.
    r = await get(`/api/narrative/projects/${id}/versions`);
    assert.deepEqual(r.body.versions.map(v => v.version), [3, 2, 1]);
    assert.ok(r.body.versions[0].docx && r.body.versions[1].pdf); assert.equal(r.body.versions[2].pdf, null);
    r = await post(`/api/narrative/projects/${id}/revert`, { version: 3, to: 1, note: 'zurück' });
    assert.equal(r.body.project.version, 1); assert.equal(r.body.build.approved, false); assert.equal(r.body.narrative.sections[1].heading, 'Im Park');

    // The log, newest first, in the skit log's shape.
    r = await get(`/api/narrative/projects/${id}/log`);
    assert.deepEqual(r.body.entries.map(e => e.action), ['revert', 'edit', 'approve', 'edit', 'edit', 'spin']);
    const heading = r.body.entries.find(e => e.field === 'heading');
    assert.equal(heading.before, 'Im Park'); assert.equal(heading.after, 'Im Stadtpark'); assert.match(heading.slide, /^Section 2/); assert.equal(heading.note, 'mehr Details');

    // A new draft (Spin again) is a new version.
    r = await post('/api/narrative/spin', { requestId: randomUUID() });
    assert.equal(r.body.project.version, 4); assert.equal(engineCalls, 2);

    // Clear: every version and file goes, the student's worksheets are not ours to touch.
    assert.ok(files().length >= 6);
    r = await call('DELETE', '/api/narrative/projects');
    assert.equal(r.body.cleared, 1);
    assert.deepEqual(files(), []);
    assert.equal((await get('/api/narrative/current')).body.project, null);
    const [[{ n }]] = await db.query('SELECT (SELECT COUNT(*) FROM narrative_versions) + (SELECT COUNT(*) FROM narrative_assets) + (SELECT COUNT(*) FROM narrative_log) AS n');
    assert.equal(Number(n), 0);
});

test('deleting a draft and "Clear everything" remove the narrative and its files; a busy narrative is kept', { skip: !enabled }, async () => {
    const make = async (user, tab) => {
        let r = await post('/api/narrative/spin', { requestId: randomUUID() }, { user, tab });
        const id = r.body.project.id;
        await post(`/api/narrative/projects/${id}/approve`, { version: 1 }, { user, tab });
        do { r = await post(`/api/narrative/projects/${id}/build`, { version: 1 }, { user, tab }); } while (!r.body.build.done);
        return id;
    };
    const id = await make(alice, TAB2);
    const before = files().length;
    assert.ok(before >= 5);
    await db.query('INSERT INTO workspace_drafts (workspace_id, id) VALUES (?, ?)', [alice, TAB2]);

    // Busy: the draft is kept.
    await db.query('UPDATE narrative_projects SET busy_token = ?, busy_until = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 MINUTE) WHERE id = ?', [randomUUID(), id]);
    await assert.rejects(purgeDraft(db, storage, alice, TAB2), /narrative of this draft is being made/);
    await db.query('UPDATE narrative_projects SET busy_token = NULL, busy_until = NULL WHERE id = ?', [id]);

    const result = await purgeDraft(db, storage, alice, TAB2);
    assert.equal(result.removed.narrative_projects, 1); assert.equal(result.files, before);
    assert.deepEqual(files(), []);

    // "Clear everything" for one account leaves the other's narrative alone.
    await make(alice, TAB); await make(other, TAB);
    const others = (await db.query('SELECT id FROM narrative_projects WHERE workspace_id = ?', [other]))[0][0].id;
    const kept = (await require('./narrative').filesOf(db, others)).sort();
    const r = await post('/api/workspace/reset', { confirm: 'CLEAR' });
    assert.equal(r.status, 200); assert.equal(r.body.removed.narrative_projects, 1);
    assert.deepEqual(files(), kept);
    assert.equal((await get('/api/narrative/current', { user: other })).body.project.id, others);
});

test('a narrative under 600 words is sent back to Engine 1 with its word count; three short drafts save nothing', { skip: !enabled }, async () => {
    const TAB3 = randomUUID(), as = { tab: TAB3 };
    engineCalls = 0; asked = []; shortDrafts = 1;
    let r = await post('/api/narrative/spin', { requestId: randomUUID() }, as);
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.ok(r.body.words >= 600);
    assert.equal(engineCalls, 2);
    const repair = asked[1].slice(-2);
    assert.equal(repair[0].role, 'assistant'); assert.match(repair[0].content, /Ein Tag in Gainesville/);
    assert.match(repair[1].content, /has only \d+ words; it needs at least 600/);
    assert.match(asked[0][0].content, /at least 600 words/);

    // Short every time: refused after two repairs, and the saved narrative is unchanged.
    engineCalls = 0; shortDrafts = 3;
    r = await post('/api/narrative/spin', { requestId: randomUUID() }, as);
    assert.equal(r.status, 502); assert.match(r.body.error, /at least 600 words/);
    assert.equal(engineCalls, 3);
    assert.equal((await get('/api/narrative/current', as)).body.project.version, 1);
    // A first Spin that fails leaves no empty narrative behind.
    shortDrafts = 3;
    const TAB4 = randomUUID();
    assert.equal((await post('/api/narrative/spin', { requestId: randomUUID() }, { tab: TAB4 })).status, 502);
    assert.equal((await get('/api/narrative/current', { tab: TAB4 })).body.project, null);
    shortDrafts = 0;
    await call('DELETE', '/api/narrative/projects', undefined, as);
});

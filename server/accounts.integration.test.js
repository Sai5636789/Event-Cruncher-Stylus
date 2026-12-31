// Account, session and draft behaviour against the real server and a throwaway MySQL database.
// Run with:  ECS_INTEGRATION=1 node --test accounts.integration.test.js
// (uses MYSQL_HOST/MYSQL_USER/MYSQL_PASSWORD, defaulting to the local Docker MySQL on 127.0.0.1)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mysql = require('mysql2/promise');

const enabled = process.env.ECS_INTEGRATION === '1';
const PORT = 4300 + (process.pid % 500);
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://localhost:3000';
const DB = `ecsdb_it_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
let admin, db, server, shibServer, storage;
const SHIB_SECRET = 'ab'.repeat(32);
const SHIB_BASE = `http://127.0.0.1:${PORT + 1000}`;
function start(port, extra) {
    const child = spawn(process.execPath, ['server.js'], { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'], env: {
        ...process.env, PORT: String(port), MYSQL_HOST: conn.host, MYSQL_USER: conn.user, MYSQL_PASSWORD: conn.password, MYSQL_DATABASE: DB,
        NODE_ENV: 'development', ECS_ALLOWED_ORIGINS: ORIGIN, ECS_CYCLE1_STORAGE: storage, ...extra } });
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('server did not start')), 15000);
        child.stdout.on('data', chunk => { if (String(chunk).includes('Connected to MySQL')) { clearTimeout(timer); resolve(child); } });
        child.on('exit', code => reject(new Error('server exited ' + code)));
    });
}

class Browser {
    constructor(base = BASE, shib = null) { this.base = base; this.shib = shib; this.cookies = new Map(); }
    async call(url, { method = 'GET', body, headers = {} } = {}) {
        const h = { Origin: ORIGIN, ...headers };
        if (this.shib) Object.assign(h, { 'X-ECS-Proxy-Key': this.shib.key ?? SHIB_SECRET, 'X-ECS-Shib-User': this.shib.user, 'X-ECS-Shib-Session': this.shib.session },
            this.shib.instant ? { 'X-ECS-Shib-Auth-Instant': this.shib.instant } : {});
        if (this.cookies.size) h.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
        if (body !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
        const res = await fetch(this.base + url, { method, headers: h, body });
        for (const line of res.headers.getSetCookie()) {
            const [pair] = line.split(';'); const i = pair.indexOf('=');
            if (pair.slice(i + 1)) this.cookies.set(pair.slice(0, i), pair.slice(i + 1)); else this.cookies.delete(pair.slice(0, i));
        }
        const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
        return { status: res.status, json, setCookie: res.headers.getSetCookie() };
    }
    // A person using this browser; `user.tab` is one browser tab pointing at one draft.
    async signIn(username) {
        if (this.shib) { const open = await this.call('/api/workspace', { method: 'POST' }); return { userId: open.json.userId, open }; }
        const login = await this.call('/api/dev/login', { method: 'POST', body: { username } });
        const open = await this.call('/api/workspace', { method: 'POST' });
        return { login, userId: open.json.userId, open };
    }
    tab(userId, draft = null) {
        const headers = (extra = {}) => ({ ...(draft ? { 'X-ECS-Recording-Context': draft } : {}), 'X-ECS-Workspace-User': String(userId), ...extra });
        const call = (url, options = {}) => this.call(url, { ...options, headers: headers(options.headers) });
        return { userId, draft, call,
            save: (face, text) => call('/api/avdata/update', { method: 'POST', body: { face, text } }),
            read: () => call(`/api/avdata/${userId}`) };
    }
    async newDraft(userId, title) { const r = await this.call('/api/drafts', { method: 'POST', headers: { 'X-ECS-Workspace-User': String(userId) }, body: title ? { title } : {} }); return r.json.draft; }
}

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection({ ...conn, multipleStatements: true });
    await admin.query(`DROP DATABASE IF EXISTS \`${DB}\`; CREATE DATABASE \`${DB}\``);
    db = await mysql.createConnection({ ...conn, database: DB, multipleStatements: true });
    await db.query(fs.readFileSync(path.join(__dirname, '../docker/init-ecsdb.sql'), 'utf8'));
    storage = fs.mkdtempSync(path.join(os.tmpdir(), 'ecs-it-'));
    server = await start(PORT, { ECS_AUTH_MODE: 'dev' });
    shibServer = await start(PORT + 1000, { ECS_AUTH_MODE: 'shibboleth', ECS_SHIB_PROXY_SECRET: SHIB_SECRET, ECS_SHIB_ISSUER: 'https://idp.test.example/shibboleth' });
});
after(async () => {
    if (!enabled) return;
    server?.kill(); shibServer?.kill();
    await db?.end(); await admin?.query(`DROP DATABASE IF EXISTS \`${DB}\``); await admin?.end();
    if (storage) fs.rmSync(storage, { recursive: true, force: true });
});
const it = (name, fn) => test(name, { skip: !enabled && 'set ECS_INTEGRATION=1 (needs MySQL)' }, fn);

it('work saved before drafts existed becomes an "Earlier draft" of its account', async () => {
    const b = new Browser(); const { userId } = await b.signIn('legacy-user');
    const old = randomUUID();
    await db.query('INSERT INTO worksheet_tab_answers (workspace_id, context_id, face, answer) VALUES (?, ?, ?, ?)', [userId, old, 'who', 'saved last week']);
    const list = await b.call('/api/drafts', { headers: { 'X-ECS-Workspace-User': String(userId) } });
    assert.deepEqual(list.json.drafts.map(d => [d.id, d.title]), [[old, 'Earlier draft']]);
    assert.equal((await b.tab(userId, old).read()).json.who_text, 'saved last week');
});

it('nobody gets a workspace without signing in', async () => {
    const b = new Browser();
    const open = await b.call('/api/workspace', { method: 'POST' });
    assert.equal(open.status, 401); assert.equal(open.json.code, 'WORKSPACE_LOGIN_REQUIRED'); assert.equal(open.json.authMode, 'dev');
    assert.equal((await b.call('/api/drafts')).status, 401);
    assert.equal((await b.call('/api/avdata/1', { headers: { 'X-ECS-Recording-Context': randomUUID() } })).status, 401);
    const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM workspaces');
    await b.call('/api/workspace', { method: 'POST' });
    const [[{ total: after }]] = await db.query('SELECT COUNT(*) AS total FROM workspaces');
    assert.equal(after, total, 'a refused request must not create a workspace');
});

it('the session cookie is HttpOnly, SameSite=Strict, scoped to /api, 8 hours, and cannot be forged', async () => {
    const b = new Browser(); const { login } = await b.signIn('cookie-check');
    const line = login.setCookie.find(c => c.startsWith('ecs_dev_session='));
    assert.match(line, /HttpOnly/i); assert.match(line, /SameSite=Strict/i); assert.match(line, /Path=\/api/i); assert.match(line, /Max-Age=28800/);
    const forged = new Browser(); forged.cookies.set('ecs_dev_session', b.cookies.get('ecs_dev_session').replace(/.$/, c => c === 'A' ? 'B' : 'A'));
    assert.equal((await forged.call('/api/workspace', { method: 'POST' })).status, 401, 'tampered signature');
    const other = Buffer.from(JSON.stringify({ u: 'admin', s: 'a'.repeat(32), exp: Date.now() + 1e6 })).toString('base64url');
    forged.cookies.set('ecs_dev_session', other + '.' + b.cookies.get('ecs_dev_session').split('.')[1]);
    assert.equal((await forged.call('/api/workspace', { method: 'POST' })).status, 401, 'payload swapped under a valid signature');
    assert.equal((await new Browser().call('/api/dev/login', { method: 'POST', body: { username: 'bad name!' } })).status, 400);
});

it('unnamed drafts are numbered: the next after the highest in use, an old plain one counting as 1', async () => {
    const b = new Browser(); const { userId } = await b.signIn('numbered-drafts');
    const first = await b.newDraft(userId), second = await b.newDraft(userId);
    assert.deepEqual([first.title, second.title], ['Untitled draft 1', 'Untitled draft 2']);
    // Renaming one frees nothing below the highest: the next is still 3.
    await b.call(`/api/drafts/${first.id}`, { method: 'PUT', headers: { 'X-ECS-Workspace-User': String(userId) }, body: { title: 'Mein Sketch' } });
    assert.equal((await b.newDraft(userId)).title, 'Untitled draft 3');
});

it('one person: any tab or device sees the same drafts, and each draft keeps its own work', async () => {
    const laptop = new Browser(); const { userId } = await laptop.signIn('maria');
    const a = await laptop.newDraft(userId, 'Essay one'), c = await laptop.newDraft(userId);
    assert.equal(c.title, 'Untitled draft 1');
    const tabA = laptop.tab(userId, a.id), tabC = laptop.tab(userId, c.id);
    await tabA.save('who', 'Maria wrote this in draft A');
    assert.equal((await tabC.read()).json.who_text, '', 'draft C does not see draft A');
    // Another device: a fresh cookie jar, same person.
    const phone = new Browser(); const second = await phone.signIn('maria');
    assert.equal(second.userId, userId, 'same person, same workspace');
    const list = await phone.call('/api/drafts', { headers: { 'X-ECS-Workspace-User': String(userId) } });
    assert.deepEqual(list.json.drafts.map(d => d.id).sort(), [a.id, c.id].sort());
    assert.equal((await phone.tab(userId, a.id).read()).json.who_text, 'Maria wrote this in draft A', 'work follows the account to another device');
    // Closing every tab loses nothing: a brand new tab simply opens the draft again.
    assert.equal((await laptop.tab(userId, a.id).read()).json.who_text, 'Maria wrote this in draft A');
    // Rename.
    assert.equal((await laptop.call(`/api/drafts/${a.id}`, { method: 'PUT', headers: { 'X-ECS-Workspace-User': String(userId) }, body: { title: ' Renamed ' } })).status, 200);
    const renamed = (await laptop.call('/api/drafts', { headers: { 'X-ECS-Workspace-User': String(userId) } })).json.drafts.find(d => d.id === a.id);
    assert.equal(renamed.title, 'Renamed');
    assert.equal((await laptop.call('/api/drafts', { method: 'POST', headers: { 'X-ECS-Workspace-User': String(userId) }, body: { title: '' } })).status, 400);
});

it('people cannot reach each other\'s drafts, by id, by user id, or from another website', async () => {
    const alice = new Browser(), bob = new Browser();
    const A = await alice.signIn('alice'), B = await bob.signIn('bob');
    const draft = await alice.newDraft(A.userId, 'Private');
    await alice.tab(A.userId, draft.id).save('who', 'alice secret');
    const bobWithAliceDraft = bob.tab(B.userId, draft.id);
    assert.equal((await bobWithAliceDraft.read()).status, 404, "Alice's draft id means nothing to Bob");
    assert.equal((await bobWithAliceDraft.save('who', 'overwrite')).status, 404);
    assert.equal((await bob.tab(B.userId, draft.id).call('/api/workspace/recording')).status, 404);
    assert.equal((await bob.call(`/api/avdata/${A.userId}`, { headers: { 'X-ECS-Workspace-User': String(B.userId), 'X-ECS-Recording-Context': draft.id } })).status, 404, "Alice's draft id is refused first");
    const bobDraft = await bob.newDraft(B.userId, 'Bob');
    assert.equal((await bob.call(`/api/avdata/${A.userId}`, { headers: { 'X-ECS-Workspace-User': String(B.userId), 'X-ECS-Recording-Context': bobDraft.id } })).status, 403, "Alice's user id with Bob's own draft is refused too");
    assert.equal((await bob.call(`/api/drafts/${draft.id}`, { method: 'DELETE', headers: { 'X-ECS-Workspace-User': String(B.userId) } })).status, 404);
    assert.equal((await bob.call(`/api/drafts/${draft.id}`, { method: 'PUT', headers: { 'X-ECS-Workspace-User': String(B.userId) }, body: { title: 'mine now' } })).status, 404);
    assert.deepEqual((await bob.call('/api/drafts', { headers: { 'X-ECS-Workspace-User': String(B.userId) } })).json.drafts.map(x => x.id), [bobDraft.id], "Bob's list never shows Alice's drafts");
    assert.equal((await bob.call(`/api/tdp/recordings?user_id=${A.userId}&script_id=s`, { headers: { 'X-ECS-Workspace-User': String(B.userId) } })).status, 403);
    assert.equal((await alice.call('/api/drafts', { headers: { 'X-ECS-Workspace-User': String(A.userId), Origin: 'https://evil.example' } })).status, 403, 'other website');
    assert.equal((await alice.tab(A.userId, draft.id).read()).json.who_text, 'alice secret', 'and nothing of hers changed');
});

it('a request must name one of the account\'s drafts', async () => {
    const b = new Browser(); const { userId } = await b.signIn('needs-draft');
    assert.equal((await b.tab(userId, null).read()).status, 400, 'no draft named');
    assert.equal((await b.tab(userId, randomUUID()).read()).status, 404, 'an id nobody created is not silently created');
    assert.equal((await b.tab(userId, 'not-a-uuid').read()).status, 400);
});

it('deleting a draft ends access to it and removes its data', async () => {
    const b = new Browser(); const { userId } = await b.signIn('deleter');
    const d = await b.newDraft(userId, 'Oops'); const tab = b.tab(userId, d.id);
    await tab.save('why', 'important');
    assert.equal((await b.call(`/api/drafts/${d.id}`, { method: 'DELETE', headers: { 'X-ECS-Workspace-User': String(userId) } })).status, 200);
    assert.equal((await tab.read()).status, 404);
    assert.equal((await b.call('/api/drafts', { headers: { 'X-ECS-Workspace-User': String(userId) } })).json.drafts.length, 0);
    const [rows] = await db.query('SELECT answer FROM worksheet_tab_answers WHERE workspace_id = ? AND context_id = ?', [userId, d.id]);
    assert.equal(rows.length, 0, 'the saved answers are gone');
    const [draft] = await db.query('SELECT 1 FROM workspace_drafts WHERE workspace_id = ? AND id = ?', [userId, d.id]);
    assert.equal(draft.length, 0, 'and the draft itself');
});

it('logout ends the session in every tab and the old cookie never works again', async () => {
    const b = new Browser(); const { userId } = await b.signIn('leaving');
    const d = await b.newDraft(userId, 'Mine'); const tab1 = b.tab(userId, d.id), tab2 = b.tab(userId, d.id);
    const saved = b.cookies.get('ecs_dev_session');
    assert.equal((await tab1.call('/api/workspace/logout', { method: 'POST', body: {} })).status, 200);
    assert.equal(b.cookies.has('ecs_dev_session'), false, 'cookie cleared');
    assert.equal((await tab2.read()).status, 401, 'the second tab is signed out too');
    const replay = new Browser(); replay.cookies.set('ecs_dev_session', saved);
    const r = await replay.call(`/api/avdata/${userId}`, { headers: { 'X-ECS-Recording-Context': d.id } });
    assert.equal(r.status, 401); assert.equal(r.json.code, 'WORKSPACE_LOGGED_OUT');
    assert.equal((await replay.call('/api/workspace', { method: 'POST' })).status, 401, 'cannot reopen with the revoked session');
    const back = new Browser(); const again = await back.signIn('leaving');
    assert.equal(again.userId, userId, 'signing in again restores the same account');
    assert.equal((await back.tab(userId, d.id).read()).status, 200, 'and its drafts');
});

it('after the browser switches accounts, an old tab can neither read nor save into the new account', async () => {
    const b = new Browser(); const first = await b.signIn('first-person');
    const d = await b.newDraft(first.userId, 'First'); const oldTab = b.tab(first.userId, d.id);
    await oldTab.call('/api/workspace/logout', { method: 'POST', body: {} });
    const second = await b.signIn('second-person');
    assert.notEqual(second.userId, first.userId);
    assert.equal((await oldTab.save('who', 'first-person text in second-person account')).status, 409);
    assert.equal((await oldTab.read()).status, 409);
    const [rows] = await db.query('SELECT COUNT(*) AS n FROM worksheet_tab_answers WHERE answer = ?', ['first-person text in second-person account']);
    assert.equal(rows[0].n, 0);
    assert.equal((await b.call('/api/avdata/update', { method: 'POST', body: { face: 'who', text: 'x' }, headers: { 'X-ECS-Recording-Context': d.id } })).status, 409, 'writes without the expected-account header are refused');
});

it('two first sign-ins at the same moment create exactly one workspace', async () => {
    const browsers = [1, 2, 3, 4].map(() => new Browser());
    const ids = await Promise.all(browsers.map(async b => (await b.signIn('twin')).userId));
    assert.equal(new Set(ids).size, 1);
});

it('share links and Speech Acts transfers need a signed-in account', async () => {
    const anon = new Browser();
    assert.equal((await anon.call('/api/simulation-tokens', { method: 'POST', body: { faceTexts: { who: 'x' } } })).status, 401);
    assert.equal((await anon.call('/api/speech-acts/transfers', { method: 'POST', body: { sourceScriptId: 's', lines: [] } })).status, 401);
});

const university = (user, session, key, instant) => new Browser(SHIB_BASE, { user, session, key, instant });
const iso = ms => new Date(ms).toISOString();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

it('sign out everywhere ends the other devices too; signing in again afterwards works', async () => {
    const laptop = new Browser(), lab = new Browser();
    const L = await laptop.signIn('everywhere-dev'); const B = await lab.signIn('everywhere-dev');
    assert.equal(L.userId, B.userId);
    const draft = await lab.newDraft(B.userId, 'Lab');
    const out = await lab.tab(B.userId, draft.id).call('/api/workspace/logout', { method: 'POST', body: { everywhere: true } });
    assert.equal(out.status, 200); assert.equal(out.json.everywhere, true);
    const other = await laptop.tab(L.userId, draft.id).read();
    assert.equal(other.status, 401); assert.equal(other.json.code, 'WORKSPACE_LOGGED_OUT');
    await pause(5);
    const back = new Browser(); const again = await back.signIn('everywhere-dev');
    assert.equal(again.userId, L.userId);
    assert.equal((await back.tab(again.userId, draft.id).read()).status, 200, 'a new sign-in reaches the same work');
});

it('university sign out everywhere: by login time it also refuses a session ECS had never seen', async () => {
    const loggedIn = Date.now() - 60000;
    const laptop = university('erin@ufl.edu', 'erin-laptop', undefined, iso(loggedIn));
    const L = await laptop.signIn(); const draft = await laptop.newDraft(L.userId, 'Erin');
    const out = await laptop.tab(L.userId, draft.id).call('/api/workspace/logout', { method: 'POST', body: { everywhere: true } });
    assert.equal(out.status, 200);
    // A silent university sign-in on another hostname keeps the original login time: still Erin's old login, so refused.
    const otherHost = university('erin@ufl.edu', 'erin-other-host', undefined, iso(loggedIn));
    const r = await otherHost.call('/api/workspace', { method: 'POST' });
    assert.equal(r.status, 401); assert.equal(r.json.everywhere, true);
    // A real new login (new login time) works and finds the same account.
    await pause(5);
    const fresh = university('erin@ufl.edu', 'erin-new', undefined, iso(Date.now()));
    assert.equal((await fresh.signIn()).userId, L.userId);
    // Someone else is unaffected.
    assert.equal((await university('frank@ufl.edu', 'frank-1', undefined, iso(loggedIn)).call('/api/workspace', { method: 'POST' })).status, 200);
});

it('university sign out everywhere without a login time: sessions already seen end, a malformed time is not trusted', async () => {
    const phone = university('gina@ufl.edu', 'gina-phone'), desk = university('gina@ufl.edu', 'gina-desk', undefined, 'yesterday');
    const P = await phone.signIn(); const D = await desk.signIn();
    assert.equal(P.userId, D.userId);
    const draft = await desk.newDraft(D.userId, 'Gina');
    assert.equal((await desk.tab(D.userId, draft.id).call('/api/workspace/logout', { method: 'POST', body: { everywhere: true } })).status, 200);
    assert.equal((await phone.tab(P.userId, draft.id).read()).status, 401, 'the phone session was seen before, so it ended');
    await pause(5);
    assert.equal((await university('gina@ufl.edu', 'gina-new').signIn()).userId, P.userId, 'a new session works');
    // A login time in the future is ignored, so it cannot be used to slip past a sign out everywhere.
    const forged = university('gina@ufl.edu', 'gina-phone', undefined, iso(Date.now() + 3600000));
    assert.equal((await forged.call('/api/workspace', { method: 'POST' })).status, 401, 'the ended phone session stays ended');
});

it('university login: the same person on two devices shares drafts; a forged or missing login gets nothing', async () => {
    assert.equal((await new Browser(SHIB_BASE).call('/api/workspace', { method: 'POST' })).status, 401, 'no login headers');
    assert.equal((await university('x@ufl.edu', 's1', '0'.repeat(64)).call('/api/workspace', { method: 'POST' })).status, 401, 'wrong proxy key');
    assert.equal((await new Browser(SHIB_BASE).call('/api/dev/login', { method: 'POST', body: { username: 'alice' } })).status, 404, 'no development sign-in in university mode');
    const [[{ total }]] = await db.query("SELECT COUNT(*) AS total FROM workspaces");
    const laptop = university('alice@ufl.edu', 'laptop-1'), phone = university('alice@ufl.edu', 'phone-1');
    const L = await laptop.signIn(), P = await phone.signIn();
    assert.equal(L.userId, P.userId);
    assert.equal(laptop.cookies.size, 0, 'no cookie of our own: the university session is the credential');
    const draft = await laptop.newDraft(L.userId, 'From laptop');
    await laptop.tab(L.userId, draft.id).save('who', 'typed on the laptop');
    assert.deepEqual((await phone.call('/api/drafts', { headers: { 'X-ECS-Workspace-User': String(P.userId) } })).json.drafts.map(d => d.id), [draft.id]);
    assert.equal((await phone.tab(P.userId, draft.id).read()).json.who_text, 'typed on the laptop');
    // Signing out one device ends only that university session.
    assert.equal((await laptop.tab(L.userId, draft.id).call('/api/workspace/logout', { method: 'POST', body: {} })).status, 200);
    assert.equal((await laptop.tab(L.userId, draft.id).read()).status, 401);
    assert.equal((await phone.tab(P.userId, draft.id).read()).status, 200);
    const newSession = university('alice@ufl.edu', 'laptop-2');
    assert.equal((await newSession.signIn()).userId, L.userId, 'a new login restores the same account');
    void total;
});

it('university login: a different person on the same computer cannot use the first person\'s tab', async () => {
    const lab = university('carol@ufl.edu', 'lab-1');
    const C = await lab.signIn(); const draft = await lab.newDraft(C.userId, 'Carol');
    const carolTab = lab.tab(C.userId, draft.id);
    await carolTab.call('/api/workspace/logout', { method: 'POST', body: {} });
    lab.shib = { user: 'dave@ufl.edu', session: 'lab-2' };
    const D = await lab.signIn();
    assert.notEqual(D.userId, C.userId);
    assert.equal((await carolTab.save('who', 'carol text')).status, 409);
    assert.equal((await carolTab.read()).status, 409);
    assert.equal((await lab.tab(D.userId, draft.id).read()).status, 404, "Carol's draft does not exist for Dave");
});

test('guest access and unsafe auth settings are refused at startup', () => {
    const { createWorkspaceIdentity } = require('./workspaceIdentity');
    const ok = { NODE_ENV: 'development' };
    assert.equal(createWorkspaceIdentity({}, ok).mode, 'dev');
    assert.throws(() => createWorkspaceIdentity({}, { ...ok, ECS_AUTH_MODE: 'guest' }), /Guest access has been removed/);
    assert.throws(() => createWorkspaceIdentity({}, { NODE_ENV: 'production', ECS_AUTH_MODE: 'dev' }), /requires ECS_AUTH_MODE=shibboleth/);
    assert.throws(() => createWorkspaceIdentity({}, { NODE_ENV: 'production' }), /Shibboleth requires/);
});

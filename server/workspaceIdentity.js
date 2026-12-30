const { createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const DEV_COOKIE = 'ecs_dev_session';
const DEV_SESSION_SECONDS = 8 * 60 * 60;
const DEV_ISSUER = 'ecs-dev-login';
const DEV_USERNAME = /^[a-zA-Z0-9._@-]{1,64}$/;
// Local ports, as in the request to UF IT: ECS 3000, Grammar Cruncher 3001, landing page 3003.
const LOCAL_ORIGINS = ['3000', '3001', '3003'].flatMap(port => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]);

const sha256 = value => createHash('sha256').update(value).digest('hex');
// The dev sign-in secret, kept in <storage>/.dev-session-secret (made on first use, readable by the server only).
function keptDevSecret(env) {
    const fs = require('node:fs'), path = require('node:path');
    const file = path.join(env.ECS_CYCLE1_STORAGE || path.join(__dirname, 'data/cycle1'), '.dev-session-secret');
    try { const kept = fs.readFileSync(file, 'utf8').trim(); if (/^[a-f0-9]{64}$/.test(kept)) return kept; } catch { /* not made yet */ }
    const made = randomBytes(32).toString('hex');
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, made, { mode: 0o600 }); }
    catch (error) { console.error('Dev sign-in secret not kept:', error.code || error.name); }
    return made;
}
const sign = (secret, payload) => createHmac('sha256', secret).update(payload).digest('base64url');

// Every request belongs to a verified identity. There is no anonymous access.
//   shibboleth: the trusted reverse proxy supplies the identity headers (production).
//   dev:        local development only. A username form issues a signed, expiring, revocable
//               session cookie that feeds the same identity, revocation and ownership code.
// The proxy must strip client copies of the Shibboleth headers and overwrite them from its server variables.
function createWorkspaceIdentity(db, env = process.env) {
    const production = env.NODE_ENV === 'production';
    const mode = env.ECS_AUTH_MODE || (production ? 'shibboleth' : 'dev');
    if (!['dev', 'shibboleth'].includes(mode)) {
        throw new Error('ECS_AUTH_MODE must be "shibboleth" (or "dev" for local development). Guest access has been removed.');
    }
    if (production && mode !== 'shibboleth') throw new Error('Production workspace access requires ECS_AUTH_MODE=shibboleth.');
    const secret = env.ECS_SHIB_PROXY_SECRET || '';
    const issuer = mode === 'dev' ? DEV_ISSUER : env.ECS_SHIB_ISSUER || '';
    const configuredOrigins = env.ECS_ALLOWED_ORIGINS || env.CLIENT_ORIGIN;
    const origins = configuredOrigins ? configuredOrigins.split(',').map(x => x.trim()) : LOCAL_ORIGINS;
    if (mode === 'shibboleth' && (!/^[a-f0-9]{64}$/.test(secret) || !issuer || !configuredOrigins)) {
        throw new Error('Shibboleth requires ECS_SHIB_PROXY_SECRET (64 hex characters), ECS_SHIB_ISSUER, and ECS_ALLOWED_ORIGINS.');
    }
    for (const origin of origins) {
        let parsed;
        try { parsed = new URL(origin); } catch { throw new Error('Invalid ECS_ALLOWED_ORIGINS.'); }
        if (parsed.origin !== origin || !['http:', 'https:'].includes(parsed.protocol) || (production && parsed.protocol !== 'https:')) {
            throw new Error('Use exact HTTPS origins in production ECS_ALLOWED_ORIGINS.');
        }
    }
    const logoutPath = env.ECS_SHIB_LOGOUT_PATH || '/Shibboleth.sso/Logout';
    if (!/^\/(?!\/)[a-zA-Z0-9/._-]+$/.test(logoutPath) || logoutPath.split('/').includes('..')) {
        throw new Error('ECS_SHIB_LOGOUT_PATH must be a local Shibboleth logout handler path.');
    }
    // Dev sign-ins survive a restart: without ECS_DEV_SESSION_SECRET the secret is kept in a file in the server's storage
    // (local development only; Shibboleth sign-ins come from the university's proxy and are not affected).
    const devSecret = env.ECS_DEV_SESSION_SECRET || (mode === 'dev' ? keptDevSecret(env) : randomBytes(32).toString('hex'));

    let ready;
    const ensure = () => ready || (ready = (async () => {
        await db.query(`CREATE TABLE IF NOT EXISTS workspace_identities (
            subject_hash CHAR(64) PRIMARY KEY, workspace_id INT NOT NULL UNIQUE,
            FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
        ) ENGINE=InnoDB`);
        await db.query(`CREATE TABLE IF NOT EXISTS workspace_session_revocations (
            session_hash CHAR(64) PRIMARY KEY, revoked_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB`);
        // "Sign out everywhere": every session of the person that started before this moment has ended.
        await db.query(`CREATE TABLE IF NOT EXISTS workspace_logout_all (
            subject_hash CHAR(64) PRIMARY KEY, logged_out_ms BIGINT NOT NULL
        ) ENGINE=InnoDB`);
        // When ECS first saw each session (used when the proxy does not pass the login time).
        await db.query(`CREATE TABLE IF NOT EXISTS workspace_sessions_seen (
            session_hash CHAR(64) PRIMARY KEY, subject_hash CHAR(64) NOT NULL, first_seen_ms BIGINT NOT NULL, INDEX (subject_hash)
        ) ENGINE=InnoDB`);
    })().catch(error => { ready = null; throw error; }));

    const rawCount = (req, name) => (req.rawHeaders || []).filter((value, i) => i % 2 === 0 && value.toLowerCase() === name).length;
    function readCookie(req, name) {
        const part = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(name + '='));
        return part ? part.slice(name.length + 1) : '';
    }
    // The verified identity of this request, or null. Never trusts a browser-supplied identity.
    function identify(req) {
        if (mode === 'shibboleth') {
            const key = req.headers['x-ecs-proxy-key'], subject = req.headers['x-ecs-shib-user'], sessionId = req.headers['x-ecs-shib-session'];
            const instant = req.headers['x-ecs-shib-auth-instant'];
            if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || !timingSafeEqual(Buffer.from(key), Buffer.from(secret)) ||
                typeof subject !== 'string' || !subject || subject.length > 1024 || /[\s,;\x00-\x1f\x7f]/.test(subject) ||
                typeof sessionId !== 'string' || !/^[a-zA-Z0-9._:-]{1,256}$/.test(sessionId) ||
                rawCount(req, 'x-ecs-proxy-key') > 1 || rawCount(req, 'x-ecs-shib-user') > 1 || rawCount(req, 'x-ecs-shib-session') > 1 ||
                rawCount(req, 'x-ecs-shib-auth-instant') > 1) return null;
            // Optional: when the person actually logged in at the university (Shibboleth's Shib-Authentication-Instant).
            // Malformed means "not supplied", never "trusted".
            const loginMs = typeof instant === 'string' && instant.length <= 64 && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/.test(instant) ? Date.parse(instant) : NaN;
            // A login time in the future (beyond a few minutes of clock difference) is not believable: ignore it.
            return { subject, sessionId, loginMs: Number.isFinite(loginMs) && loginMs <= Date.now() + 300000 ? loginMs : null };
        }
        const [payload, mac] = readCookie(req, DEV_COOKIE).split('.');
        if (!payload || !mac) return null;
        const expected = sign(devSecret, payload);
        if (mac.length !== expected.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
        try {
            const { u, s, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
            if (typeof u !== 'string' || !DEV_USERNAME.test(u) || typeof s !== 'string' || !/^[a-f0-9]{32}$/.test(s) || !(exp > Date.now())) return null;
            return { subject: u, sessionId: s, loginMs: null, expiresMs: exp };
        } catch { return null; }
    }
    const loginRequired = (res, message) => res.status(401).json({ error: message, code: 'WORKSPACE_LOGIN_REQUIRED', authMode: mode });

    function guard(req, res, next) {
        res.set('Cache-Control', 'no-store');
        if ((req.headers.origin && !origins.includes(req.headers.origin)) || req.headers['sec-fetch-site'] === 'cross-site') {
            return res.status(403).json({ error: 'Open this workspace from the configured ECS site.' });
        }
        const who = identify(req);
        if (!who) return loginRequired(res, mode === 'dev' ? 'Sign in to open your workspace.' : 'Your university login is required. Sign in again and reload this page.');
        req.workspaceSubject = sha256(JSON.stringify([issuer, who.subject]));
        req.workspaceSession = sha256(JSON.stringify([issuer, who.subject, who.sessionId]));
        req.workspaceLoginMs = who.loginMs;
        req.workspaceExpiresMs = who.expiresMs || null;   // when this login ends, if known (local sign-in only)
        req.workspaceLogin = who.subject;            // shown to administrators only, e.g. on a course change request
        return ensure().then(() => ended(req)).then(reason => {
            if (reason === 'session') return res.status(401).json({ error: 'This login session has ended. Sign in again.', code: 'WORKSPACE_LOGGED_OUT', authMode: mode });
            if (reason === 'everywhere') return res.status(401).json({ error: 'You signed out everywhere. Close every browser window, then sign in again.', code: 'WORKSPACE_LOGGED_OUT', everywhere: true, authMode: mode });
            next();
        }).catch(() => res.status(503).json({ error: 'Could not verify your login session. Please try again.' }));
    }
    // Why this request's session can no longer be used: 'session' (logged out), 'everywhere' (started before a
    // "sign out everywhere"), or null. A session started before it counts by the university login time when the
    // proxy passes it, else by when ECS first saw the session. The login time also covers a session ECS had never
    // seen: a silent university sign-in after "sign out everywhere" keeps the old login time, so it is refused too.
    async function ended(req) {
        const [rows] = await db.execute(`SELECT (SELECT 1 FROM workspace_session_revocations WHERE session_hash = ?) AS revoked,
            (SELECT logged_out_ms FROM workspace_logout_all WHERE subject_hash = ?) AS everywhere`, [req.workspaceSession, req.workspaceSubject]);
        if (rows[0]?.revoked) return 'session';
        const cutoff = rows[0]?.everywhere === null || rows[0]?.everywhere === undefined ? null : Number(rows[0].everywhere);
        if (cutoff === null) return null;
        let started = req.workspaceLoginMs;
        if (started === null) {
            const [seen] = await db.execute('SELECT first_seen_ms FROM workspace_sessions_seen WHERE session_hash = ?', [req.workspaceSession]);
            started = seen.length ? Number(seen[0].first_seen_ms) : null;
        }
        return started !== null && started <= cutoff ? 'everywhere' : null;
    }
    // Remember when ECS first saw this session (every page opens its workspace first, so sessions are recorded early).
    async function seen(req) {
        await db.execute('INSERT IGNORE INTO workspace_sessions_seen (session_hash, subject_hash, first_seen_ms) VALUES (?, ?, ?)',
            [req.workspaceSession, req.workspaceSubject, Date.now()]);
    }
    async function lookup(req, executor = db) {
        await ensure();
        const [rows] = await executor.execute('SELECT workspace_id AS id FROM workspace_identities WHERE subject_hash = ?', [req.workspaceSubject]);
        return rows[0];
    }
    // The first login creates the person's one workspace; every later login, on any device, returns it.
    async function open(req) {
        await ensure();
        await seen(req);
        const existing = await lookup(req);
        if (existing) return existing;
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            // The workspace token is unused: identity, not a browser-held secret, selects the workspace.
            const [result] = await connection.execute('INSERT INTO workspaces (token_hash) VALUES (?)', [sha256(randomBytes(32))]);
            await connection.execute(`INSERT INTO avdata (user_id, who_text, what_text, when_text, where_text, why_text, how_text)
                VALUES (?, '', '', '', '', '', '')`, [result.insertId]);
            await connection.execute('INSERT INTO workspace_identities (subject_hash, workspace_id) VALUES (?, ?)', [req.workspaceSubject, result.insertId]);
            await connection.commit();
            return { id: result.insertId };
        } catch (error) {
            await connection.rollback();
            // Two tabs/devices can create the same user's first workspace concurrently.
            if (error.code === 'ER_DUP_ENTRY') {
                const winner = await lookup(req, connection);
                if (winner) return winner;
            }
            throw error;
        } finally { connection.release(); }
    }
    async function revoke(req) {
        await ensure();
        await db.execute('INSERT IGNORE INTO workspace_session_revocations (session_hash) VALUES (?)', [req.workspaceSession]);
    }
    // Ends every session of this person, on every device and hostname, that started up to now.
    async function revokeEverywhere(req) {
        await revoke(req);
        const now = Date.now();
        await db.execute(`INSERT INTO workspace_logout_all (subject_hash, logged_out_ms) VALUES (?, ?)
            ON DUPLICATE KEY UPDATE logged_out_ms = GREATEST(logged_out_ms, VALUES(logged_out_ms))`, [req.workspaceSubject, now]);
        // Every session ECS has seen for this person ends for good (this also covers a proxy that passes no login time).
        await db.execute(`INSERT IGNORE INTO workspace_session_revocations (session_hash)
            SELECT session_hash FROM workspace_sessions_seen WHERE subject_hash = ? AND first_seen_ms <= ?`, [req.workspaceSubject, now]);
        await db.execute('DELETE FROM workspace_sessions_seen WHERE subject_hash = ? AND first_seen_ms <= ?', [req.workspaceSubject, now]);
    }

    // Local development sign-in. Not mounted in Shibboleth mode, and the constructor refuses dev mode in production.
    function installDevLogin(app) {
        if (mode !== 'dev') return;
        const cookieOptions = req => ({ httpOnly: true, sameSite: 'strict', path: '/api', secure: !!req.secure });
        app.post('/api/dev/login', (req, res) => {
            res.set('Cache-Control', 'no-store');
            if ((req.headers.origin && !origins.includes(req.headers.origin)) || req.headers['sec-fetch-site'] === 'cross-site') {
                return res.status(403).json({ error: 'Open this workspace from the configured ECS site.' });
            }
            const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
            if (!DEV_USERNAME.test(username)) return res.status(400).json({ error: 'Use 1–64 letters, numbers, or . _ @ - for the development username.' });
            const payload = Buffer.from(JSON.stringify({ u: username, s: randomBytes(16).toString('hex'), exp: Date.now() + DEV_SESSION_SECONDS * 1000 })).toString('base64url');
            res.cookie(DEV_COOKIE, `${payload}.${sign(devSecret, payload)}`, { ...cookieOptions(req), maxAge: DEV_SESSION_SECONDS * 1000 });
            res.json({ signedIn: true, username });
        });
    }
    function clearSessionCookies(req, res) {
        if (mode === 'dev') res.clearCookie(DEV_COOKIE, cookieClear(req));
    }
    const cookieClear = req => ({ httpOnly: true, sameSite: 'strict', path: '/api', secure: !!req.secure });
    return { mode, origins, guard, lookup, open, revoke, revokeEverywhere, logoutPath, installDevLogin, clearSessionCookies, ensureSchema: ensure };
}
module.exports = { createWorkspaceIdentity, LOCAL_ORIGINS, DEV_COOKIE };

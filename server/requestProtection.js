const { createHash } = require('node:crypto');
const AI_PATHS = ['/api/navigator-chat', '/api/face-validation', '/api/wobble-evaluate', '/api/generate-video', '/api/simulate', '/api/anthropic'];
const { createFairQueue, QueueWait } = require('./fairQueue');
// Sized for a class of about 100 students working at the same time; every value can be changed with ECS_LIMIT_<NAME>
// (for example ECS_LIMIT_AI_COURSE_DAY=5000). Four kinds of work, each with its own budget and its own line:
//   ai     — Engine 1 (Spin), Engine 2 and the other AI calls (costly: budgets per person, per course and in total)
//   take   — a recorded line ("Record your lines"): small and quick
//   media  — a step of the PowerPoint, the MP4 or an export: CPU work on this server, done a step at a time
//   upload — files students or instructors upload (worksheet attachments, corpus files)
const DEFAULT_LIMITS = {
    aiMinute: 10, aiDay: 100, aiCourseMinute: 120, aiCourseDay: 3000, aiGlobalMinute: 300, aiGlobalDay: 20000,
    adminAiMinute: 4, adminAiDay: 30,
    takeMinute: 40, takeDay: 2000, takeGlobalMinute: 3000, takeGlobalDay: 200000,
    mediaMinute: 120, mediaDay: 10000, mediaGlobalMinute: 6000, mediaGlobalDay: 500000,
    uploadMinute: 20, uploadDay: 500, uploadGlobalMinute: 600, uploadGlobalDay: 20000,
    // Requests worked on at once across the whole server; the rest wait in line (see fairQueue.js).
    aiConcurrent: 8, takeConcurrent: 16, mediaConcurrent: 6, uploadConcurrent: 8,
    // How long one request waits in line before it is answered "still waiting" (the browser then asks again, keeping its place).
    waitMs: 20000 };
const KINDS = ['ai', 'take', 'media', 'upload'];
const BUSY = {
    ai: n => `Many students are using the AI right now. You are number ${n} in line; it carries on by itself.`,
    take: n => `Many recordings are being saved right now. Yours is number ${n} in line; it is saved by itself.`,
    media: n => `The server is making many slides and videos right now. You are number ${n} in line; it carries on by itself.`,
    upload: n => `Many files are being uploaded right now. Yours is number ${n} in line; it carries on by itself.`,
};
const envName = key => 'ECS_LIMIT_' + key.replace(/[A-Z]/g, c => '_' + c).toUpperCase();
const envLimit = (name, fallback) => { const value = Number(process.env[name]); return Number.isInteger(value) && value > 0 ? value : fallback; };
function limitsFrom(options = {}) {
    const limits = Object.fromEntries(Object.entries(DEFAULT_LIMITS).map(([key, value]) => [key, envLimit(envName(key), value)]));
    // The older names still work.
    limits.aiConcurrent = envLimit('ECS_AI_CONCURRENCY', limits.aiConcurrent);
    limits.uploadConcurrent = envLimit('ECS_UPLOAD_CONCURRENCY', limits.uploadConcurrent);
    return { ...limits, ...options.limits };
}
function createRequestProtection(db, options = {}) {
    const limits = limitsFrom(options);
    const namespace = options.namespace || 'ecs-resources-v1';
    const clock = options.clock || Date.now;
    // The course a request belongs to (for the per-course AI budget); null when it has none.
    const courseOf = options.courseOf || (async () => null);
    let ready, cleanupAt = 0;
    const minuteCounts = new Map(), minuteExpiry = new Map();   // per-minute windows, in memory
    const ensure = () => ready || (ready = db.query(`CREATE TABLE IF NOT EXISTS request_rate_buckets (
        namespace VARCHAR(64) NOT NULL, key_hash CHAR(64) NOT NULL, window_start BIGINT NOT NULL,
        requests INT NOT NULL DEFAULT 0, expires_at BIGINT NOT NULL,
        PRIMARY KEY (namespace, key_hash, window_start), INDEX (expires_at)
    ) ENGINE=InnoDB`).catch(error => { ready = null; throw error; }));
    function budget(kind) {
        return async (req, res, next) => {
            const actor = req.workspaceUser ? `workspace:${req.workspaceUser}` : req.resourceAdmin ? 'local-admin' : null;
            if (!actor) return res.status(401).json({ error: 'Open your workspace before continuing.' });
            const now = Math.floor(clock() / 1000), ai = kind === 'ai', admin = ai && req.resourceAdmin;
            const course = ai && !admin ? await courseOf(req).catch(() => null) : null;
            const rules = [
                [actor, 60, admin ? limits.adminAiMinute : limits[kind + 'Minute']],
                [actor, 86400, admin ? limits.adminAiDay : limits[kind + 'Day']],
                ...(course ? [[`course:${course}`, 60, limits.aiCourseMinute], [`course:${course}`, 86400, limits.aiCourseDay]] : []),
                ['global', 60, limits[kind + 'GlobalMinute']],
                ['global', 86400, limits[kind + 'GlobalDay']],
            ].map(([who, seconds, max]) => ({
                key: createHash('sha256').update(JSON.stringify([kind, who, seconds])).digest('hex'),
                start: Math.floor(now / seconds) * seconds, seconds, max, shared: who !== actor, minute: seconds === 60, who,
            })).sort((a, b) => a.key.localeCompare(b.key));
            // Per-minute windows are counted in this server's memory (there is one server process): they are the busiest
            // and need not survive a restart. Daily windows are counted in MySQL, each with one atomic statement, so no
            // row stays locked while other requests wait. A request turned away does not count.
            const counted = [];
            const undo = async () => {
                for (const rule of counted) {
                    if (rule.minute) minuteCounts.set(rule.memoryKey, (minuteCounts.get(rule.memoryKey) || 1) - 1);
                    else await db.execute('UPDATE request_rate_buckets SET requests = GREATEST(requests - 1, 0) WHERE namespace = ? AND key_hash = ? AND window_start = ?', [namespace, rule.key, rule.start]).catch(() => {});
                }
            };
            try {
                await ensure();
                if (now - cleanupAt > 3600) {
                    cleanupAt = now;
                    await db.execute('DELETE FROM request_rate_buckets WHERE namespace = ? AND expires_at <= ? LIMIT 1000', [namespace, now]);
                    for (const [key, until] of minuteExpiry) if (until <= now) { minuteExpiry.delete(key); minuteCounts.delete(key); }
                }
                // The memory checks first: a busy minute is answered without touching the database.
                for (const rule of [...rules.filter(r => r.minute), ...rules.filter(r => !r.minute)]) {
                    let requests;
                    if (rule.minute) {
                        rule.memoryKey = rule.key + ':' + rule.start;
                        requests = (minuteCounts.get(rule.memoryKey) || 0) + 1;
                        minuteCounts.set(rule.memoryKey, requests); minuteExpiry.set(rule.memoryKey, rule.start + rule.seconds);
                    } else {
                        const [result] = await db.execute(`INSERT INTO request_rate_buckets (namespace, key_hash, window_start, requests, expires_at)
                            VALUES (?, ?, ?, 1, ?) ON DUPLICATE KEY UPDATE requests = LAST_INSERT_ID(requests + 1)`, [namespace, rule.key, rule.start, rule.start + rule.seconds]);
                        requests = result.affectedRows === 1 ? 1 : Number(result.insertId);   // 1 row: a new window; 2: updated
                    }
                    counted.push(rule);
                    if (requests > rule.max) {
                        await undo();
                        const wait = Math.max(1, rule.start + rule.seconds - now);
                        res.set('Retry-After', String(wait));
                        const what = { ai: 'AI', take: 'Recording', media: 'Slide and video', upload: 'Upload' }[kind];
                        const message = !rule.shared ? `${what} usage limit reached for you. Try again ${rule.minute ? 'in a minute' : 'tomorrow'}.`
                            : rule.who.startsWith('course:') ? `Your course has used its ${what.toLowerCase()} limit for ${rule.minute ? 'this minute' : 'today'}. ${rule.minute ? 'It carries on by itself in a moment.' : 'Ask your instructor.'}`
                            : `${what} usage limit reached on the server. ${rule.minute ? 'It carries on by itself in a moment.' : 'Try again tomorrow.'}`;
                        // A shared limit for this minute only is a wait, not an error: the browser tries again by itself.
                        return res.status(429).json({ error: message, retryAfter: wait, ...(rule.shared && rule.minute ? { code: 'SERVICE_BUSY' } : {}) });
                    }
                }
                if (!req.aborted && !res.destroyed) next();
            } catch {
                await undo();
                if (!res.headersSent && !res.destroyed) res.status(503).json({ error: 'Could not check service usage limits. Please try again.' });
            }
        };
    }
    const queues = Object.fromEntries(KINDS.map(kind => [kind, createFairQueue({ concurrency: limits[kind + 'Concurrent'], clock })]));
    const runningAi = new Set();   // one AI request per person at a time (a second Spin while one runs is refused)
    function slot(kind) {
        return async (req, res, next) => {
            const actor = String(req.workspaceUser || 'local-admin');
            if (kind === 'ai' && runningAi.has(actor)) {
                res.set('Retry-After', '5');
                return res.status(429).json({ error: 'Another AI request of yours is still running. Wait for it to finish and try again.', retryAfter: 5 });
            }
            const gone = new AbortController();
            const leave = () => gone.abort(new Error('The request was closed.'));
            res.once('close', leave);
            let release;
            try { release = await queues[kind].acquire(actor, { waitMs: limits.waitMs, signal: gone.signal }); }
            catch (error) {
                res.off('close', leave);
                if (!(error instanceof QueueWait) || res.headersSent || res.destroyed) return;
                res.set('Retry-After', String(error.retryAfter));
                return res.status(429).json({ error: BUSY[kind](error.position + 1), retryAfter: error.retryAfter, position: error.position + 1, queue: kind, code: 'SERVICE_BUSY' });
            }
            res.off('close', leave);
            if (res.destroyed) { release(); return; }
            if (kind === 'ai') runningAi.add(actor);
            const controller = new AbortController();
            if (kind === 'ai') req.aiSignal = controller.signal;
            const timeout = setTimeout(() => controller.abort(), 300000);
            let released = false;
            const done = () => {
                if (released) return; released = true;
                clearTimeout(timeout); controller.abort(); if (kind === 'ai') runningAi.delete(actor); release();
            };
            res.once('finish', done); res.once('close', done);
            next();
        };
    }
    // The line runs first so a request that is still waiting does not spend budget.
    return { ...Object.fromEntries(KINDS.map(kind => [kind, [slot(kind), budget(kind)]])), ensure, limits, queues };
}
function validateAiBody(req, res, next) {
    const route = req.originalUrl.split('?')[0];
    if (route === '/api/navigator-chat' && req.is('multipart/form-data')) return next();
    if (!req.is('application/json')) return res.status(415).json({ error: 'Send a JSON request.' });
    if (['/api/anthropic', '/api/navigator-chat'].includes(route)) {
        if (typeof req.body?.prompt !== 'string' || !req.body.prompt.trim() || req.body.prompt.length > 16000) return res.status(400).json({ error: 'Enter a prompt of up to 16,000 characters.' });
    } else {
        const faces = req.body?.faceTexts;
        if (!faces || typeof faces !== 'object' || Array.isArray(faces) || Object.keys(faces).length > 12 ||
            Object.values(faces).some(value => typeof value !== 'string' || value.length > 12000) ||
            Object.values(faces).join('').length > 50000) return res.status(400).json({ error: 'Provide worksheet text within the request limits.' });
    }
    next();
}
function sendAiError(req, res, error) {
    if (res.headersSent || res.destroyed) return;
    console.error('AI request failed:', JSON.stringify({ route: req.path, type: error?.name || 'Error', status: error?.status || null }));
    if (req.aiSignal?.aborted || error?.name === 'APIConnectionTimeoutError') return res.status(504).json({ error: 'The AI request stopped or took too long. Please try again.' });
    res.status(503).json({ error: 'The AI service could not complete the request. Please try again later.' });
}
function requestSizeErrors(error, req, res, next) {
    if (res.headersSent || res.destroyed) return next(error);
    if (error.type === 'entity.too.large' || error.status === 413 || error.code?.startsWith('LIMIT_')) {
        return res.status(413).json({ error: error.uploadMessage || 'Upload exceeds the file, total size, or field limits. Use smaller or fewer files.' });
    }
    if (error.type === 'entity.parse.failed' || /^(Unexpected end of form|Malformed part header|Multipart:)/.test(error.message || '')) {
        return res.status(400).json({ error: 'Invalid request or incomplete upload. Please try again.' });
    }
    if (error.status === 415) return res.status(415).json({ error: error.message });
    next(error);
}
module.exports = { createRequestProtection, requestSizeErrors, AI_PATHS, DEFAULT_LIMITS, validateAiBody, sendAiError, limitsFrom };

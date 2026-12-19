const { createHash } = require('node:crypto');
const AI_PATHS = ['/api/navigator-chat', '/api/face-validation', '/api/wobble-evaluate', '/api/generate-video', '/api/simulate', '/api/anthropic'];
const DEFAULT_LIMITS = { aiMinute: 10, aiDay: 100, aiGlobalMinute: 30, aiGlobalDay: 1000,
    adminAiMinute: 4, adminAiDay: 30, uploadMinute: 20, uploadDay: 500, uploadGlobalMinute: 60, uploadGlobalDay: 5000,
    // Requests running at once across the whole server (each actor may still run only one).
    aiConcurrent: 8, uploadConcurrent: 4 };
const envLimit = (name, fallback) => { const value = Number(process.env[name]); return Number.isInteger(value) && value > 0 ? value : fallback; };
function createRequestProtection(db, options = {}) {
    const limits = { ...DEFAULT_LIMITS, aiConcurrent: envLimit('ECS_AI_CONCURRENCY', DEFAULT_LIMITS.aiConcurrent),
        uploadConcurrent: envLimit('ECS_UPLOAD_CONCURRENCY', DEFAULT_LIMITS.uploadConcurrent), ...options.limits };
    const namespace = options.namespace || 'ecs-resources-v1';
    const clock = options.clock || Date.now;
    let ready, cleanupAt = 0;
    const ensure = () => ready || (ready = db.query(`CREATE TABLE IF NOT EXISTS request_rate_buckets (
        namespace VARCHAR(64) NOT NULL, key_hash CHAR(64) NOT NULL, window_start BIGINT NOT NULL,
        requests INT NOT NULL DEFAULT 0, expires_at BIGINT NOT NULL,
        PRIMARY KEY (namespace, key_hash, window_start), INDEX (expires_at)
    ) ENGINE=InnoDB`).catch(error => { ready = null; throw error; }));
    function budget(kind) {
        return async (req, res, next) => {
            const actor = req.workspaceUser ? `workspace:${req.workspaceUser}` : req.resourceAdmin ? 'local-admin' : null;
            if (!actor) return res.status(401).json({ error: 'Open your workspace before continuing.' });
            const now = Math.floor(clock() / 1000), ai = kind === 'ai';
            const rules = [
                [actor, 60, ai ? (req.resourceAdmin ? limits.adminAiMinute : limits.aiMinute) : limits.uploadMinute],
                [actor, 86400, ai ? (req.resourceAdmin ? limits.adminAiDay : limits.aiDay) : limits.uploadDay],
                ['global', 60, ai ? limits.aiGlobalMinute : limits.uploadGlobalMinute],
                ['global', 86400, ai ? limits.aiGlobalDay : limits.uploadGlobalDay],
            ].map(([who, seconds, max]) => ({
                key: createHash('sha256').update(JSON.stringify([kind, who, seconds])).digest('hex'),
                start: Math.floor(now / seconds) * seconds, seconds, max, sharedMinute: who === 'global' && seconds === 60,
            })).sort((a, b) => a.key.localeCompare(b.key));
            let connection;
            try {
                await ensure();
                if (now - cleanupAt > 3600) {
                    cleanupAt = now;
                    await db.execute('DELETE FROM request_rate_buckets WHERE namespace = ? AND expires_at <= ? LIMIT 1000', [namespace, now]);
                }
                connection = await db.getConnection();
                await connection.beginTransaction();
                for (const rule of rules) {
                    await connection.execute(`INSERT INTO request_rate_buckets (namespace, key_hash, window_start, requests, expires_at)
                        VALUES (?, ?, ?, 1, ?) ON DUPLICATE KEY UPDATE requests = requests + 1`, [namespace, rule.key, rule.start, rule.start + rule.seconds]);
                    const [rows] = await connection.execute('SELECT requests FROM request_rate_buckets WHERE namespace = ? AND key_hash = ? AND window_start = ? FOR UPDATE', [namespace, rule.key, rule.start]);
                    if (rows[0].requests > rule.max) {
                        await connection.rollback();
                        const wait = Math.max(1, rule.start + rule.seconds - now);
                        res.set('Retry-After', String(wait));
                        return res.status(429).json({ error: `${ai ? 'AI' : 'Upload'} usage limit reached. Try again later.`, retryAfter: wait, ...(rule.sharedMinute ? { code: 'SERVICE_BUSY' } : {}) });
                    }
                }
                await connection.commit();
                if (!req.aborted && !res.destroyed) next();
            } catch {
                if (connection) await connection.rollback().catch(() => {});
                if (!res.headersSent && !res.destroyed) res.status(503).json({ error: 'Could not check service usage limits. Please try again.' });
            } finally { if (connection) connection.release(); }
        };
    }
    const active = { ai: 0, upload: 0 }, actors = { ai: new Map(), upload: new Map() };
    function concurrency(kind) {
        return (req, res, next) => {
            const actor = req.workspaceUser || 'local-admin';
            if (active[kind] >= limits[kind + 'Concurrent'] || (actors[kind].get(actor) || 0) >= 1) {
                res.set('Retry-After', '5');
                return res.status(429).json({ error: 'Another request is running. Wait for it to finish and try again.', retryAfter: 5, ...(!actors[kind].has(actor) ? { code: 'SERVICE_BUSY' } : {}) });
            }
            active[kind]++; actors[kind].set(actor, 1);
            const controller = new AbortController();
            if (kind === 'ai') req.aiSignal = controller.signal;
            const timeout = setTimeout(() => controller.abort(), 300000);
            let released = false;
            const release = () => {
                if (released) return; released = true;
                clearTimeout(timeout); controller.abort(); active[kind]--; actors[kind].delete(actor);
            };
            res.once('finish', release); res.once('close', release);
            next();
        };
    }
    // Concurrency runs first so a request turned away because another is running does not spend daily budget.
    return { ai: [concurrency('ai'), budget('ai')], upload: [concurrency('upload'), budget('upload')], ensure };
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
module.exports = { createRequestProtection, requestSizeErrors, AI_PATHS, DEFAULT_LIMITS, validateAiBody, sendAiError };

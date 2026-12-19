const PROJECT = { id: 'ecs', name: 'ECS Workspace' };
const FACES = ['who', 'what', 'where', 'when', 'how', 'why'];
const SETTINGS_PATH = '/api/admin/project-settings';

function emptySettings() {
    return {
        criteria: Object.fromEntries(FACES.map(face => [face, []])),
        sourceMaterial: '',
        vocabulary: [],
        adminInstructions: '',
        criteriaInstructions: '',
        cycle1: { language: 'German', sceneCount: 2, requiredFaces: [] },
        generation: { questions: 2, descriptions: 1 },
    };
}

function normalizeSettings(value) {
    if (!value || typeof value !== 'object') return null;
    const { criteria, sourceMaterial, vocabulary, adminInstructions } = value;
    const criteriaInstructions = value.criteriaInstructions ?? '';
    const generation = value.generation ?? { questions: 2, descriptions: 1 };
    const cycle1 = value.cycle1 || { language: 'German', sceneCount: 2, requiredFaces: [] };
    if (cycle1.language !== 'German' || !Number.isInteger(cycle1.sceneCount) || cycle1.sceneCount < 1 || cycle1.sceneCount > 6 || !Array.isArray(cycle1.requiredFaces) || cycle1.requiredFaces.length > 6 || new Set(cycle1.requiredFaces).size !== cycle1.requiredFaces.length || cycle1.requiredFaces.some(face => !FACES.includes(face))) return null;
    const ids = new Set();
    const validText = (text, max) => typeof text === 'string' && text.length <= max;
    const validId = id => {
        if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ids.has(id)) return false;
        ids.add(id);
        return true;
    };
    if (!validText(criteriaInstructions, 4000) || !generation ||
        !Number.isInteger(generation.questions) || !Number.isInteger(generation.descriptions) ||
        generation.questions < 0 || generation.descriptions < 0 ||
        generation.questions + generation.descriptions < 1 || generation.questions + generation.descriptions > 12) return null;
    if (!criteria || Object.keys(criteria).length !== FACES.length ||
        !validText(sourceMaterial, 12000) || !validText(adminInstructions, 4000) ||
        !Array.isArray(vocabulary) || vocabulary.length > 30) return null;

    const normalized = emptySettings();
    for (const face of FACES) {
        const entries = criteria[face];
        if (!Array.isArray(entries) || entries.length > 12) return null;
        for (const entry of entries) {
            if (!entry || !validId(entry.id) || !validText(entry.text, 500) ||
                !entry.text.trim() || typeof entry.visible !== 'boolean') return null;
            normalized.criteria[face].push({ id: entry.id, text: entry.text.trim(), visible: entry.visible });
        }
    }
    for (const entry of vocabulary) {
        if (!entry || !validId(entry.id) || !validText(entry.term, 100) ||
            !entry.term.trim() || !validText(entry.notes, 300)) return null;
        normalized.vocabulary.push({ id: entry.id, term: entry.term.trim(), notes: entry.notes.trim() });
    }
    normalized.sourceMaterial = sourceMaterial.trim();
    normalized.adminInstructions = adminInstructions.trim();
    normalized.criteriaInstructions = criteriaInstructions.trim();
    normalized.cycle1 = { language: cycle1.language, sceneCount: cycle1.sceneCount, requiredFaces: cycle1.requiredFaces };
    normalized.generation = { questions: generation.questions, descriptions: generation.descriptions };
    return normalized;
}

function studentGuidance(settings) {
    return Object.fromEntries(FACES.map(face => [
        face,
        settings.criteria[face].filter(entry => entry.visible).map(({ id, text }) => ({ id, text })),
    ]));
}

function installProjectSettings(app, db, env = process.env, options = {}) {
    async function load() {
        const [rows] = await db.execute(
            'SELECT settings, revision FROM ecs_project_settings WHERE project_id = ?', [PROJECT.id]
        );
        if (!rows.length) return { settings: emptySettings(), revision: 0 };
        const { settings, revision } = rows[0];
        return { settings: typeof settings === 'string' ? JSON.parse(settings) : settings, revision };
    }

    function localAdminOnly(req, res, next) {
        res.set('Cache-Control', 'no-store');
        if (env.NODE_ENV === 'production' || env.ECS_LOCAL_ADMIN !== 'true') {
            return res.status(403).json({ error: 'The dashboard is enabled only for local development.' });
        }
        const origin = req.get('Origin');
        const allowedHosts = ['localhost:4000', '127.0.0.1:4000', 'server:4000'];
        const allowedOrigins = ['http://localhost:3000', 'http://127.0.0.1:3000'];
        if (!allowedHosts.includes(req.get('Host')) || (origin && !allowedOrigins.includes(origin)) ||
            req.get('Sec-Fetch-Site') === 'cross-site') {
            return res.status(403).json({ error: 'Open the dashboard at http://localhost:3000/admin.' });
        }
        if (Object.keys(req.query).length || req.body?.projectId !== undefined) {
            return res.status(400).json({ error: 'This endpoint supports the ECS Workspace project only.' });
        }
        req.resourceAdmin = true;
        next();
    }

    function unavailable(res) {
        return res.status(503).json({ error: 'Could not access project settings. Try again.' });
    }

    app.get(SETTINGS_PATH, localAdminOnly, async (req, res) => {
        try {
            res.json({ project: PROJECT, ...await load() });
        } catch {
            unavailable(res);
        }
    });

    app.put(SETTINGS_PATH, localAdminOnly, async (req, res) => {
        const settings = normalizeSettings(req.body?.settings);
        const revision = req.body?.revision;
        if (!settings || !Number.isSafeInteger(revision) || revision < 0) {
            return res.status(400).json({ error: 'Check the settings fields and try again.' });
        }
        try {
            const json = JSON.stringify(settings);
            const [result] = revision === 0
                ? await db.execute(
                    'INSERT IGNORE INTO ecs_project_settings (project_id, settings, revision) VALUES (?, ?, 1)',
                    [PROJECT.id, json]
                )
                : await db.execute(
                    'UPDATE ecs_project_settings SET settings = ?, revision = revision + 1 WHERE project_id = ? AND revision = ?',
                    [json, PROJECT.id, revision]
                );
            if (!result.affectedRows) {
                return res.status(409).json({ error: 'Settings changed in another session. Reopen the dashboard before saving again.' });
            }
            res.json({ project: PROJECT, settings, revision: revision + 1 });
        } catch {
            unavailable(res);
        }
    });

    app.get('/api/project-guidance', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const { settings } = await load();
            res.json({ criteria: studentGuidance(settings), requiredFaces: settings.cycle1?.requiredFaces || [] });
        } catch {
            unavailable(res);
        }
    });

    if (options.complete) require('./corpusInput').installCorpusInput(app, db, localAdminOnly, normalizeSettings, options.complete, FACES, options.protection);
    return load;
}

module.exports = { FACES, emptySettings, installProjectSettings, studentGuidance };

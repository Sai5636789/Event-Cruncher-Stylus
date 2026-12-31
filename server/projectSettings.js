const { courseExists, NO_COURSE } = require('./courseExists');
const PROJECT = { id: 'ecs', name: 'ECS Workspace' };
const FACES = ['who', 'what', 'where', 'when', 'how', 'why'];
const SETTINGS_PATH = '/api/admin/project-settings';
const { validPlace } = require('./ecsRule/scube36');

// The languages a course can work in. The German checks (worksheets, scripts) apply to German courses only.
const LANGUAGES = ['German', 'English'];
const languageOf = settings => (LANGUAGES.includes(settings?.cycle1?.language) ? settings.cycle1.language : 'German');

function emptySettings() {
    return {
        criteria: Object.fromEntries(FACES.map(face => [face, []])),
        sourceMaterial: '',
        vocabulary: [],
        adminInstructions: '',
        criteriaInstructions: '',
        cycle1: { language: 'German', sceneCount: 2, holdSpinUntilScript: false, minScriptLines: 2 },
        generation: { questions: 2, descriptions: 1 },
    };
}

function normalizeSettings(value) {
    if (!value || typeof value !== 'object') return null;
    const { criteria, sourceMaterial, vocabulary, adminInstructions } = value;
    const criteriaInstructions = value.criteriaInstructions ?? '';
    const generation = value.generation ?? { questions: 2, descriptions: 1 };
    const cycle1 = value.cycle1 || { language: 'German', sceneCount: 2 };
    const holdSpinUntilScript = cycle1.holdSpinUntilScript ?? false, minScriptLines = cycle1.minScriptLines ?? 2;
    if (typeof holdSpinUntilScript !== 'boolean' || !Number.isInteger(minScriptLines) || minScriptLines < 0 || minScriptLines > 60) return null;
    if (!LANGUAGES.includes(cycle1.language) || !Number.isInteger(cycle1.sceneCount) || cycle1.sceneCount < 1 || cycle1.sceneCount > 6) return null;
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
            // The room of the criterion (Rule OFF, 36 rooms): pure when left out, else inverse or one of the face's four neighbours.
            if (entry.place !== undefined && !validPlace(face, entry.place)) return null;
            normalized.criteria[face].push({ id: entry.id, text: entry.text.trim(), visible: entry.visible, ...(entry.place && entry.place !== 'pure' ? { place: entry.place } : {}) });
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
    // An old requiredFaces list (never used) is dropped here.
    normalized.cycle1 = { language: cycle1.language, sceneCount: cycle1.sceneCount, holdSpinUntilScript, minScriptLines };
    normalized.generation = { questions: generation.questions, descriptions: generation.descriptions };
    return normalized;
}

// The settings with nothing of a course in them: what a draft with no course of its own works from.
function withoutCourseMaterial(settings) {
    return { ...settings, criteria: Object.fromEntries(FACES.map(face => [face, []])), vocabulary: [], sourceMaterial: '', adminInstructions: '', criteriaInstructions: '' };
}

// What a student's draft works from: its course's own saved settings, or (no course, or a course never saved) the same
// settings with no course material in them.
function forStudentDraft(loaded) {
    return !loaded.courseId || loaded.inherited ? { ...loaded, settings: withoutCourseMaterial(loaded.settings) } : loaded;
}

function studentGuidance(settings) {
    return Object.fromEntries(FACES.map(face => [
        face,
        settings.criteria[face].filter(entry => entry.visible).map(({ id, text }) => ({ id, text })),
    ]));
}

function installProjectSettings(app, db, env = process.env, options = {}) {
    // Settings belong to a course (an assignment). A course with no settings of its own yet starts from the default set
    // (revision 0, inherited: true); saving it creates its own row. `courseId` null means the default set.
    const COURSE = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
    async function row(projectId) {
        const [rows] = await db.execute('SELECT settings, revision FROM ecs_project_settings WHERE project_id = ?', [projectId]);
        if (!rows.length) return null;
        const { settings, revision } = rows[0];
        return { settings: typeof settings === 'string' ? JSON.parse(settings) : settings, revision };
    }
    async function load(courseId = null) {
        if (courseId && COURSE.test(courseId)) {
            const own = await row(courseId);
            if (own) return { ...own, inherited: false, courseId };
            const base = await row(PROJECT.id);
            return { settings: base ? base.settings : emptySettings(), revision: 0, inherited: true, courseId };
        }
        return { ...(await row(PROJECT.id) || { settings: emptySettings(), revision: 0 }), inherited: false, courseId: null };
    }
    // The course named by the manager's X-ECS-Course header; none or malformed means the default set.
    const courseOf = req => { const v = req.get('X-ECS-Course'); return typeof v === 'string' && COURSE.test(v) ? v : null; };

    // True only for the local manager dashboard (same checks as localAdminOnly, without answering the request).
    const isLocalAdmin = req => env.NODE_ENV !== 'production' && env.ECS_LOCAL_ADMIN === 'true'
        && ['localhost:4000', '127.0.0.1:4000', 'server:4000'].includes(req.get('Host'))
        && (!req.get('Origin') || ['http://localhost:3000', 'http://127.0.0.1:3000'].includes(req.get('Origin'))) && req.get('Sec-Fetch-Site') !== 'cross-site';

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

    // Courses with their own saved copy: editing the default set does not reach them.
    async function ownCopies() {
        try {
            const [rows] = await db.execute('SELECT a.id FROM ecs_project_settings s JOIN ecs_assignments a ON a.id = s.project_id WHERE a.archived = 0');
            return rows.map(row => row.id);
        } catch (error) { if (error.code === 'ER_NO_SUCH_TABLE') return []; throw error; }
    }
    app.get(SETTINGS_PATH, localAdminOnly, async (req, res) => {
        try {
            const course = courseOf(req);
            res.json({ project: PROJECT, ...await load(course), ...(course ? {} : { ownCopies: await ownCopies() }) });
        } catch {
            unavailable(res);
        }
    });

    // A course stops keeping its own copy and follows the default set again (criteria, source text and worksheet options).
    app.delete(SETTINGS_PATH, localAdminOnly, async (req, res) => {
        const course = courseOf(req);
        if (!course) return res.status(400).json({ error: 'Choose a course first. The default set cannot be removed.' });
        try {
            await db.execute('DELETE FROM ecs_project_settings WHERE project_id = ?', [course]);
            res.json({ project: PROJECT, ...await load(course) });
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
        const key = courseOf(req) || PROJECT.id;
        try {
            if (!(await courseExists(db, courseOf(req)))) return res.status(404).json(NO_COURSE);
            const json = JSON.stringify(settings);
            const [result] = revision === 0
                ? await db.execute(
                    'INSERT IGNORE INTO ecs_project_settings (project_id, settings, revision) VALUES (?, ?, 1)',
                    [key, json]
                )
                : await db.execute(
                    'UPDATE ecs_project_settings SET settings = ?, revision = revision + 1 WHERE project_id = ? AND revision = ?',
                    [json, key, revision]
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
            // Only the manager's own preview (Under the Hood) reads criteria here. Students get theirs from /api/workspace/guidance,
            // by the course of their draft, so anyone else gets none: the default set never reaches a worksheet.
            if (!isLocalAdmin(req)) return res.json({ criteria: studentGuidance(withoutCourseMaterial(emptySettings())) });
            const { settings } = await load(courseOf(req));
            res.json({ criteria: studentGuidance(settings) });
        } catch {
            unavailable(res);
        }
    });

    if (options.complete) require('./corpusInput').installCorpusInput(app, db, localAdminOnly, normalizeSettings, options.complete, FACES, options.protection);
    // The same local-development guard, for the other manager-only routes (assignments, corpus map).
    load.adminGuard = localAdminOnly;
    return load;
}

module.exports = { FACES, emptySettings, normalizeSettings, installProjectSettings, studentGuidance, withoutCourseMaterial, forStudentDraft, LANGUAGES, languageOf };

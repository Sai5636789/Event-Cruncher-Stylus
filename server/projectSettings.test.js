const REMOVED_COURSE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { FACES, emptySettings, installProjectSettings } = require('./projectSettings');
const { generateSimulation } = require('./skitContext');

const adminPath = '/api/admin/project-settings';
const guidancePath = '/api/project-guidance';

function fixture(env = { ECS_LOCAL_ADMIN: 'true' }) {
    const routes = new Map();
    const app = {
        get: (path, ...handlers) => routes.set('GET ' + path, handlers),
        put: (path, ...handlers) => routes.set('PUT ' + path, handlers),
        delete: (path, ...handlers) => routes.set('DELETE ' + path, handlers),
    };
    const store = new Map();
    const db = {
        async execute(sql, args) {
            if (/FROM ecs_project_settings s JOIN ecs_assignments/.test(sql)) return [[...store.keys()].filter(key => key !== 'ecs').map(id => ({ id }))];
            if (sql.startsWith('DELETE')) { store.delete(args[0]); return [{ affectedRows: 1 }]; }
            if (/FROM ecs_assignments/.test(sql)) return [args[0] === REMOVED_COURSE ? [] : [{ 1: 1 }]];   // every course exists except the removed one
            if (sql.startsWith('SELECT')) return [store.has(args[0]) ? [store.get(args[0])] : []];
            if (sql.startsWith('INSERT')) {
                if (store.has(args[0])) return [{ affectedRows: 0 }];
                store.set(args[0], { settings: args[1], revision: 1 });
            } else {
                const row = store.get(args[1]);
                if (row?.revision !== args[2]) return [{ affectedRows: 0 }];
                store.set(args[1], { settings: args[0], revision: row.revision + 1 });
            }
            return [{ affectedRows: 1 }];
        },
    };
    const load = installProjectSettings(app, db, env);
    async function request(method, path, { body, query = {}, headers = {} } = {}) {
        const [first, last] = routes.get(method + ' ' + path);
        const result = { status: 200 };
        const req = { body, query, get: name => ({ Host: 'localhost:4000', ...headers })[name] };
        const res = {
            set() {},
            status(code) { result.status = code; return this; },
            json(data) { result.data = data; },
        };
        let pending;
        await first(req, res, () => { pending = last(req, res); });
        await pending;
        return result;
    }
    return { load, request };
}

test('save and reload all six faces, keep IDs, and filter private data from worksheet guidance', async () => {
    const { request, load } = fixture();
    const initial = await request('GET', adminPath);
    const draft = initial.data.settings;
    assert.equal(initial.data.revision, 0);
    for (const face of FACES) draft.criteria[face].push({ id: face, text: 'Guidance for ' + face, visible: true });
    draft.criteria.what.push({ id: 'hidden-what', text: 'Privately require a second speaker', visible: false });
    draft.sourceMaterial = 'Private dialogue excerpt';
    draft.vocabulary.push({ id: 'vocab', term: 'Lammragout', notes: 'Private usage note' });
    draft.adminInstructions = 'Private language level requirement';

    assert.equal((await request('PUT', adminPath, { body: { settings: draft, revision: 0 } })).status, 200);
    const reloaded = await request('GET', adminPath);
    assert.deepEqual(reloaded.data.settings, draft);

    let publicResult = (await request('GET', guidancePath)).data;
    assert.deepEqual(publicResult, {
        criteria: Object.fromEntries(FACES.map(face => [face, [{ id: face, text: 'Guidance for ' + face }]])),
    });

    const result = { scenario: 'Two friends plan dinner.', gaps: [], variations: [] };
    await generateSimulation('Student worksheet answer', (await load()).settings, async prompt => {
        for (const text of ['Student worksheet answer', 'Guidance for what', 'Privately require a second speaker',
            draft.sourceMaterial, 'Lammragout', 'Private usage note', draft.adminInstructions]) assert.ok(prompt.includes(text));
        return { ...result, prompt, settings: draft };
    }).then(generated => assert.deepEqual(generated, result));

    draft.criteria.where[0].visible = false;
    await request('PUT', adminPath, { body: { settings: draft, revision: 1 } });
    publicResult = (await request('GET', guidancePath)).data;
    assert.deepEqual(publicResult.criteria.where, []);
    assert.deepEqual(publicResult.criteria.what, [{ id: 'what', text: 'Guidance for what' }]);
    assert.equal((await load()).settings.criteria.where[0].id, 'where');
    assert.equal((await request('PUT', adminPath, { body: { settings: draft, revision: 1 } })).status, 409);
});

test('admin access is local only and cannot select another project', async () => {
    for (const env of [{}, { NODE_ENV: 'production', ECS_LOCAL_ADMIN: 'true' }]) {
        const { request } = fixture(env);
        assert.equal((await request('GET', adminPath)).status, 403);
        assert.equal((await request('PUT', adminPath)).status, 403);
    }
    const { request } = fixture();
    assert.equal((await request('GET', adminPath, { query: { projectId: 'another' } })).status, 400);
    assert.equal((await request('PUT', adminPath, { body: { projectId: 'another' } })).status, 400);
    assert.equal((await request('GET', adminPath, { headers: { Origin: 'http://localhost:3001' } })).status, 403);
    assert.equal((await request('PUT', adminPath, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal((await request('GET', adminPath, { headers: { Host: 'untrusted.example:4000' } })).status, 403);
});

test('unconfigured generation keeps the original prompt and configured output rejects verbatim private instructions', async () => {
    const settings = emptySettings();
    const response = { scenario: 'A simple scene.', gaps: [], variations: [] };
    assert.deepEqual(await generateSimulation('original prompt', settings, async prompt => {
        assert.equal(prompt, 'original prompt');
        return response;
    }), response);
    settings.adminInstructions = 'Unique private instructions that must stay private.';
    await assert.rejects(generateSimulation('student answers', settings, async () => ({
        ...response, scenario: 'Echo: ' + settings.adminInstructions,
    })), /echoed private settings/);
});

test('each course keeps its own settings and starts from the default set', async () => {
    const { request } = fixture();
    const course = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
    const base = (await request('GET', adminPath)).data.settings;
    base.sourceMaterial = 'German skit material';
    await request('PUT', adminPath, { body: { settings: base, revision: 0 } });
    const fresh = await request('GET', adminPath, { headers: { 'X-ECS-Course': course } });
    assert.equal(fresh.data.revision, 0);
    assert.equal(fresh.data.inherited, true);
    assert.equal(fresh.data.settings.sourceMaterial, 'German skit material');
    const own = { ...fresh.data.settings, sourceMaterial: 'MEM 3510 material' };
    assert.equal((await request('PUT', adminPath, { body: { settings: own, revision: 0 }, headers: { 'X-ECS-Course': course } })).status, 200);
    assert.equal((await request('GET', adminPath, { headers: { 'X-ECS-Course': course } })).data.settings.sourceMaterial, 'MEM 3510 material');
    assert.equal((await request('GET', adminPath)).data.settings.sourceMaterial, 'German skit material');
    assert.equal((await request('GET', adminPath, { headers: { 'X-ECS-Course': other } })).data.settings.sourceMaterial, 'German skit material');
});

test('the default set names courses with their own copy, and a course can follow the default set again', async () => {
    const { request } = fixture();
    const course = '33333333-3333-4333-8333-333333333333', headers = { 'X-ECS-Course': course };
    const base = (await request('GET', adminPath)).data.settings;
    await request('PUT', adminPath, { body: { settings: { ...base, sourceMaterial: 'default text' }, revision: 0 } });
    assert.deepEqual((await request('GET', adminPath)).data.ownCopies, []);
    const fresh = (await request('GET', adminPath, { headers })).data.settings;
    await request('PUT', adminPath, { body: { settings: { ...fresh, sourceMaterial: 'course text' }, revision: 0 }, headers });
    assert.deepEqual((await request('GET', adminPath)).data.ownCopies, [course]);
    // Editing the default set does not reach the course while it keeps its own copy.
    const def = await request('GET', adminPath);
    await request('PUT', adminPath, { body: { settings: { ...def.data.settings, sourceMaterial: 'new default' }, revision: def.data.revision } });
    assert.equal((await request('GET', adminPath, { headers })).data.settings.sourceMaterial, 'course text');
    const back = await request('DELETE', adminPath, { headers });
    assert.equal(back.status, 200);
    assert.equal(back.data.inherited, true);
    assert.equal(back.data.settings.sourceMaterial, 'new default');
    assert.deepEqual((await request('GET', adminPath)).data.ownCopies, []);
    assert.equal((await request('DELETE', adminPath)).status, 400);   // the default set itself cannot be removed
});

test('a student draft gets course material only from its own saved course; the default set never reaches it', () => {
    const { forStudentDraft } = require('./projectSettings');
    const settings = { ...emptySettings(), criteria: { ...emptySettings().criteria, who: [{ id: 'g', text: 'Wer ist Gabi?', visible: true }] },
        vocabulary: [{ id: 'v', term: 'Oper', notes: '' }], sourceMaterial: 'Gabi und Moritz', adminInstructions: 'A2', criteriaInstructions: 'kurz' };
    const stripped = loaded => forStudentDraft(loaded).settings;
    for (const loaded of [{ settings, courseId: null, inherited: false }, { settings, courseId: 'c1', inherited: true }]) {
        const result = stripped(loaded);
        assert.deepEqual(result.criteria, emptySettings().criteria, 'no course, or a course never saved: no criteria');
        assert.deepEqual([result.vocabulary, result.sourceMaterial, result.adminInstructions, result.criteriaInstructions], [[], '', '', '']);
        assert.deepEqual(result.cycle1, settings.cycle1, 'the Spin options stay');
    }
    assert.equal(stripped({ settings, courseId: 'c1', inherited: false }), settings, 'a course with its own settings keeps all of them');
});

test('outside the manager preview, the public criteria route gives no criteria', async () => {
    const { request } = fixture({});
    const result = (await request('GET', guidancePath)).data;
    assert.deepEqual(result.criteria, Object.fromEntries(FACES.map(face => [face, []])));
});

test('a course works in German or English; any other language is refused', () => {
    const { normalizeSettings, languageOf } = require('./projectSettings');
    const withLanguage = language => ({ ...emptySettings(), cycle1: { ...emptySettings().cycle1, language } });
    assert.equal(normalizeSettings(withLanguage('English')).cycle1.language, 'English');
    assert.equal(normalizeSettings(withLanguage('German')).cycle1.language, 'German');
    assert.equal(normalizeSettings(withLanguage('French')), null);
    assert.deepEqual([languageOf(withLanguage('English')), languageOf({}), languageOf(undefined)], ['English', 'German', 'German']);
});

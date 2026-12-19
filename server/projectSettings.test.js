const { test } = require('node:test');
const assert = require('node:assert/strict');
const { FACES, emptySettings, installProjectSettings } = require('./projectSettings');
const { generateSimulation } = require('./skitContext');

const adminPath = '/api/admin/project-settings';
const guidancePath = '/api/project-guidance';

function fixture(env = { ECS_LOCAL_ADMIN: 'true' }) {
    const routes = new Map();
    let saved;
    const app = {
        get: (path, ...handlers) => routes.set('GET ' + path, handlers),
        put: (path, ...handlers) => routes.set('PUT ' + path, handlers),
    };
    const db = {
        async execute(sql, args) {
            if (sql.startsWith('SELECT')) return [saved ? [saved] : []];
            if (sql.startsWith('INSERT')) {
                if (saved) return [{ affectedRows: 0 }];
                saved = { settings: args[1], revision: 1 };
            } else {
                if (saved?.revision !== args[2]) return [{ affectedRows: 0 }];
                saved = { settings: args[0], revision: saved.revision + 1 };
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
        await first(req, res, () => last(req, res));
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
        requiredFaces: [],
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
    assert.equal((await request('GET', adminPath, { headers: { Origin: 'http://localhost:8080' } })).status, 403);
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

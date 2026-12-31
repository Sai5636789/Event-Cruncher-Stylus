const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { installCorpusInput } = require('./corpusInput');

// Item 5: Generate fills only the empty worksheets; Regenerate replaces one criterion with one of the same kind.
const FACES = ['who', 'what', 'where', 'when', 'how', 'why'];
const db = { query: async () => [[]], execute: async () => [[]] };
const settingsWith = criteria => ({
    sourceMaterial: 'Alice ist neu in Gainesville. Sie isst mit Hans und Florian auf der Terrasse.', vocabulary: [], criteriaInstructions: '',
    generation: { questions: 2, descriptions: 1 },
    criteria: Object.fromEntries(FACES.map(face => [face, criteria[face] || []])),
});

// A stand-in for Engine 1. It writes for every face (as a careless model might) and its review confirms every entry.
function fakeAi({ firstQuestion, categoriesOf = face => [face] } = {}) {
    const calls = [];
    const complete = async (system, content, options = {}) => {
        calls.push({ system, root: options.root, data: content.filter(part => part.type === 'text').map(part => part.text).join('\n') });
        if (options.root === 'checks') {
            const { criteria } = JSON.parse(content[0].text);
            return { checks: Object.fromEntries(FACES.map(face => [face, criteria[face].map(row => ({ categories: categoriesOf(face, row), kind: row.kind, reason: 'ok' }))])) };
        }
        return { criteria: Object.fromEntries(FACES.map(face => [face, [
            ...(firstQuestion ? [{ kind: 'question', text: firstQuestion }] : []),
            { kind: 'question', text: `Neue Frage zu ${face}?` }, { kind: 'question', text: `Zweite Frage zu ${face}?` },
            { kind: 'description', text: `Ein neuer Satz zu ${face}.` },
        ]])) };
    };
    return { complete, calls };
}

async function serve(complete, protection = null) {
    const app = express(); app.use(express.json());
    installCorpusInput(app, db, (req, res, next) => next(), value => value, complete, FACES, protection);
    const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
    const post = async (path, body) => {
        const r = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/project-settings${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return { status: r.status, body: await r.json() };
    };
    return { post, close: () => server.close() };
}

test('Generate 5W1H fills only the worksheets with no criteria; filled ones get nothing, even when the model writes for them', async () => {
    const ai = fakeAi(), { post, close } = await serve(ai.complete);
    try {
        const settings = settingsWith({ who: [{ id: 'w1', text: 'Wer ist Alice?', visible: true }], where: [{ id: 'r1', text: 'Wo essen sie?', visible: true }] });
        const r = await post('/generate', { settings, fileIds: [] });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.faces, ['what', 'when', 'how', 'why']);
        assert.deepEqual(r.body.criteria.who, []); assert.deepEqual(r.body.criteria.where, []);
        for (const face of r.body.faces) assert.deepEqual(r.body.criteria[face].map(row => row.kind), ['question', 'question', 'description']);
        assert.match(ai.calls[0].system, /Fill only the faces in fillOnly/);
        assert.match(ai.calls[0].data, /"returnEmptyFor":\["who","where"\]/);
        // A criterion that is only blank space counts as empty.
        const blank = await post('/generate', { settings: settingsWith({ who: [{ id: 'w1', text: '   ', visible: true }] }), fileIds: [] });
        assert.equal(blank.body.faces.length, 6);
    } finally { close(); }
});

test('Generate with all six worksheets filled is refused before any AI call', async () => {
    const ai = fakeAi(), { post, close } = await serve(ai.complete);
    try {
        const settings = settingsWith(Object.fromEntries(FACES.map(face => [face, [{ id: face, text: `Frage zu ${face}?`, visible: true }]])));
        const r = await post('/generate', { settings, fileIds: [] });
        assert.equal(r.status, 409);
        assert.match(r.body.error, /All six worksheets have criteria/);
        assert.equal(ai.calls.length, 0);
    } finally { close(); }
});

test('Regenerate gives one replacement of the same kind, never the old text or another criterion of that face', async () => {
    // The model first repeats the old question word for word: it is skipped.
    const ai = fakeAi({ firstQuestion: 'Was essen die Freunde?' }), { post, close } = await serve(ai.complete);
    try {
        const what = [{ id: 'q1', text: 'Was essen die Freunde?', visible: false }, { id: 'q2', text: 'Neue Frage zu what?', visible: true }, { id: 'd1', text: 'Die Freunde essen Pasta.', visible: true }];
        const settings = settingsWith({ what });
        let r = await post('/regenerate', { settings, fileIds: [], face: 'what', criterionId: 'q1' });
        assert.equal(r.status, 200);
        assert.equal(r.body.criterionId, 'q1');
        assert.deepEqual([r.body.suggestion.kind, r.body.suggestion.text], ['question', 'Zweite Frage zu what?'], 'not the old text, not the other criterion');
        assert.match(ai.calls[0].system, /1 question\(s\) and 0 description\(s\) each/);
        assert.match(ai.calls[0].data, /"replacing":\{"face":"what","kind":"question"/);
        assert.match(ai.calls[0].data, /"returnEmptyFor":\["who","where","when","how","why"\]/);
        // A description is replaced by a description.
        r = await post('/regenerate', { settings, fileIds: [], face: 'what', criterionId: 'd1' });
        assert.deepEqual([r.body.suggestion.kind, r.body.suggestion.text], ['description', 'Ein neuer Satz zu what.']);
        // Unknown worksheet or criterion, or an empty one: refused before any AI call.
        const before = ai.calls.length;
        assert.equal((await post('/regenerate', { settings, fileIds: [], face: 'nowhere', criterionId: 'q1' })).status, 400);
        assert.equal((await post('/regenerate', { settings, fileIds: [], face: 'what', criterionId: 'missing' })).status, 400);
        assert.equal((await post('/regenerate', { settings: settingsWith({ what: [{ id: 'e', text: ' ', visible: true }] }), fileIds: [], face: 'what', criterionId: 'e' })).status, 400);
        assert.equal(ai.calls.length, before);
    } finally { close(); }
});

test('Regenerate says so when no replacement passes the review, and with no corpus it asks for one', async () => {
    const ai = fakeAi({ firstQuestion: 'Was essen die Freunde?' });
    const stubborn = async (system, content, options) => (options.root === 'checks' ? ai.complete(system, content, options)
        : { criteria: Object.fromEntries(FACES.map(face => [face, [{ kind: 'question', text: 'Was essen die Freunde?' }]])) });
    const { post, close } = await serve(stubborn);
    try {
        const settings = settingsWith({ what: [{ id: 'q1', text: 'Was essen die Freunde?', visible: true }] });
        const r = await post('/regenerate', { settings, fileIds: [], face: 'what', criterionId: 'q1' });
        assert.equal(r.status, 422);
        assert.match(r.body.error, /No new question could be confirmed for What\. .*has not changed/);
        const none = await post('/regenerate', { settings: { ...settings, sourceMaterial: '' }, fileIds: [], face: 'what', criterionId: 'q1' });
        assert.equal(none.status, 400);
        assert.match(none.body.error, /Add corpus text/);
    } finally { close(); }
});

test('a refused Generate or Regenerate never reaches the AI line, so it uses up none of the instructor\'s AI allowance', async () => {
    let lined = 0;
    const ai = fakeAi(), { post, close } = await serve(ai.complete, { ai: [(req, res, next) => { lined++; next(); }] });
    try {
        const full = settingsWith(Object.fromEntries(FACES.map(face => [face, [{ id: face, text: `Frage zu ${face}?`, visible: true }]])));
        assert.equal((await post('/generate', { settings: full, fileIds: [] })).status, 409);
        assert.equal((await post('/regenerate', { settings: full, fileIds: [], face: 'who', criterionId: 'nope' })).status, 400);
        assert.equal(lined, 0);
        assert.equal((await post('/regenerate', { settings: full, fileIds: [], face: 'who', criterionId: 'who' })).status, 200);
        assert.equal(lined, 1);
    } finally { close(); }
});

test('Regenerate tells Engine 1 the room of a criterion in a neighbour or inverse room, and nothing extra for a pure one', async () => {
    // The review sees a neighbour-room entry as its two faces, as a correct Who + Where question is.
    const ai = fakeAi({ categoriesOf: face => (ai.room ? [face, ai.room] : [face]) });
    const { post, close } = await serve(ai.complete);
    try {
        const settings = settingsWith({ who: [{ id: 'p', text: 'Wer ist Alice?', visible: true }, { id: 'n', text: 'Wer ist wo?', visible: true, place: 'where' }, { id: 'i', text: 'Wer fehlt?', visible: true, place: 'inverse' }] });
        ai.room = 'where';
        assert.equal((await post('/regenerate', { settings, fileIds: [], face: 'who', criterionId: 'n' })).status, 200);
        assert.match(ai.calls.at(-2).system, /Room exception: every WHO entry here sits in the WHO \+ WHERE room/);
        ai.room = null;
        assert.match(ai.calls.at(-2).system, /sits in the room Who \+ Where\. .*also involves Where\?/);
        assert.match(ai.calls.at(-2).data, /"room":"Who \+ Where"/);
        assert.equal((await post('/regenerate', { settings, fileIds: [], face: 'who', criterionId: 'i' })).status, 200);
        assert.match(ai.calls.at(-2).system, /sits in the room Who inverse\./);
        assert.equal((await post('/regenerate', { settings, fileIds: [], face: 'who', criterionId: 'p' })).status, 200);
        assert.doesNotMatch(ai.calls.at(-2).system, /sits in the room/);
        assert.doesNotMatch(ai.calls.at(-2).data, /"room"/);
    } finally { close(); }
});

test('Regenerate tries once more when the first suggestion does not pass, before saying no question could be confirmed', async () => {
    // The whole first attempt (its draft and its correction) only repeats the old question; the second attempt works.
    const ai = fakeAi(); let repeats = 2, drafts = 0;
    const once = async (system, content, options) => {
        if (options.root !== 'checks') drafts++;
        if (options.root !== 'checks' && repeats > 0) { repeats--; return { criteria: Object.fromEntries(FACES.map(face => [face, [{ kind: 'question', text: 'Was essen die Freunde?' }]])) }; }
        return ai.complete(system, content, options);
    };
    const { post, close } = await serve(once);
    try {
        const settings = settingsWith({ what: [{ id: 'q1', text: 'Was essen die Freunde?', visible: true }] });
        const r = await post('/regenerate', { settings, fileIds: [], face: 'what', criterionId: 'q1' });
        assert.equal(r.status, 200);
        assert.notEqual(r.body.suggestion.text, 'Was essen die Freunde?');
        assert.equal(drafts, 3, 'two drafts in the first attempt, one in the second');
    } finally { close(); }
});

test('a paired room keeps its pair: a Who + Why replacement passes, a plain Who one is not offered for that room', async () => {
    const settings = settingsWith({ who: [{ id: 'ww', text: 'Wer kommt und warum?', visible: true, place: 'why' }, { id: 'p', text: 'Wer ist Alice?', visible: true }] });
    let ai = fakeAi({ categoriesOf: face => (face === 'who' ? ['why', 'who'] : [face]) });
    let served = await serve(ai.complete);
    try {
        let r = await served.post('/regenerate', { settings, fileIds: [], face: 'who', criterionId: 'ww' });
        assert.equal(r.status, 200, 'a Who + Why entry fits the Who + Why room');
        r = await served.post('/regenerate', { settings, fileIds: [], face: 'who', criterionId: 'p' });
        assert.equal(r.status, 422, 'the same mixed entry is still refused for a pure Who criterion');
    } finally { served.close(); }
    ai = fakeAi();   // the review sees only Who
    served = await serve(ai.complete);
    try {
        const r = await served.post('/regenerate', { settings, fileIds: [], face: 'who', criterionId: 'ww' });
        assert.equal(r.status, 422, 'a plain Who entry does not fit the Who + Why room');
    } finally { served.close(); }
});

const test = require('node:test'), assert = require('node:assert/strict');
const express = require('express');
const { installEntries, validateProposals } = require('./entries');
const { analyse, validTag } = require('./ecsRule/entries');
const { SPIN_DEFAULTS } = require('./ecsRule/settings');

const CTX = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const e = (id, q, verdict, extra = {}) => ({ id, text: 't' + id, q, verdict, ...extra });

test('a verdict must fit its question: sides for contested questions, support for fit-together ones', () => {
    assert.ok(validTag('c:who', 'P') && validTag('m:how+who', 'S') && validTag(null, 'U') && validTag('c:who', 'X'));
    assert.ok(!validTag('c:who', 'S') && !validTag('m:how+who', 'P') && !validTag(null, 'S') && !validTag('c:nobody', 'U') && !validTag('m:who', 'Z'));
});
test('counts: both sides are neutral by default, one side is a gap, and the settings can add mass', () => {
    const list = [e('a', 'c:who', 'P'), e('b', 'c:who', 'P'), e('c', 'c:how', 'P'), e('d', 'm:how+who', 'S'), e('f', null, 'X')];
    const r = analyse(list, SPIN_DEFAULTS);
    assert.deepEqual([r.counts.links, r.counts.mass, r.counts.knocks, r.counts.twoSided, r.counts.oneSided], [1, 1, 1, 1, 1]); // the one conflict only
    assert.deepEqual(r.gaps.map(g => g.question), ['c:how']);
    const old = analyse(list, { ...SPIN_DEFAULTS, bothSidesMass: 1, oneSidedMass: 0.5 });
    assert.equal(old.counts.mass, 1 + 1 + 0.5);               // two-sided question + conflict + half for the one-sided question
});
test('disagreements: only unsettled proposals that differ from the student', () => {
    const same = { q: 'c:who', verdict: 'P', reason: 'r' }, other = { q: 'c:what', verdict: 'P', reason: 'r' };
    const r = analyse([e('a', 'c:who', 'P', { proposal: same }), e('b', 'c:who', 'P', { proposal: other }), e('c', 'c:who', 'P', { proposal: other, settled: true }), e('d', 'c:who', 'P')], SPIN_DEFAULTS);
    assert.deepEqual(r.disagreements, ['b']);
});
test('corpus map notes: a tagged question the map does not list as found is flagged', () => {
    const r = analyse([e('a', 'c:who', 'P'), e('b', 'c:how', 'P')], SPIN_DEFAULTS, { 'c:who': { found: true, evidence: 'x' }, 'c:how': { found: false, evidence: 'y' } });
    assert.deepEqual(r.mapNotes.map(n => n.id), ['b']);
});
test('proposals must cover exactly the entries, with a verdict that fits the question', () => {
    const entries = [{ id: 'x' }, { id: 'y' }];
    assert.equal(validateProposals({ items: [{ id: 'x', question: 'none', verdict: 'U', reason: ' ok ' }, { id: 'y', question: 'c:who', verdict: 'P', reason: 'r' }] }, entries).get('x').q, null);
    for (const bad of [null, { items: [] }, { items: [{ id: 'x', question: 'c:who', verdict: 'S', reason: 'r' }, { id: 'y', question: 'none', verdict: 'U', reason: 'r' }] },
        { items: [{ id: 'x', question: 'none', verdict: 'U', reason: 'r' }, { id: 'x', question: 'none', verdict: 'U', reason: 'r' }] },
        { items: [{ id: 'x', question: 'none', verdict: 'U', reason: 'r' }, { id: 'q', question: 'none', verdict: 'U', reason: 'r' }] }])
        assert.throws(() => validateProposals(bad, entries), error => error.status === 422);
});

// --- the routes, with a stand-in database ---
function app({ propose, rule = 'on', course = 'c1', source = 'The sources.', map = {} }) {
    let row = null; const asked = [];
    const db = {
        query: async () => [[]],
        execute: async (sql, params) => {
            if (/INSERT INTO ecs_entries/.test(sql)) { row = { entries: params[2] }; return [{}]; }
            if (/FROM ecs_entries/.test(sql)) return [row ? [row] : []];
            throw new Error('unexpected SQL ' + sql);
        },
    };
    const server = express(); server.use(express.json());
    installEntries(server, db, {
        authenticate: (req, res, next) => { req.workspaceUser = 1; req.recordingContext = CTX; next(); },
        loadSettings: async () => ({ settings: { sourceMaterial: source } }),
        assignmentFor: async () => ({ id: course, name: 'A', rule, settings: SPIN_DEFAULTS }),
        loadCorpusMap: async () => ({ answers: map }),
        propose: async payload => { asked.push(payload); return propose(payload); },
    });
    return { server, asked };
}
const listen = async server => { const s = await new Promise(r => { const x = server.listen(0, () => r(x)); }); return { s, url: `http://127.0.0.1:${s.address().port}/api/entries` }; };
const call = (url, path, method = 'GET', body) => fetch(url + path, { method, headers: { 'Content-Type': 'application/json', 'X-ECS-Recording-Context': CTX }, body: body ? JSON.stringify(body) : undefined });
const ID = i => `bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb0${i}`;
const echo = verdict => async p => ({ items: p.entries.map(x => ({ id: x.id, question: 'c:what', verdict, reason: 'Because.' })) });

test('save, propose blind to the student, see the disagreement, settle it', async () => {
    const { server, asked } = app({ propose: echo('P') });
    const { s, url } = await listen(server);
    try {
        let r = await call(url, '', 'PUT', { entries: [{ id: ID(1), text: 'Die Brücke', q: 'c:who', verdict: 'P' }, { id: ID(2), text: 'Der Fluss', q: 'c:what', verdict: 'P' }] });
        assert.equal(r.status, 200);
        r = await call(url, '/propose', 'POST'); let body = await r.json();
        assert.equal(r.status, 200);
        assert.ok(!JSON.stringify(asked[0].entries).includes('c:who'));                // Engine 2 never sees the student's tags
        assert.ok(asked[0].questions.length === 32);
        assert.deepEqual(body.disagreements, [ID(1)]);                                  // entry 2 agrees
        assert.equal(body.entries.find(x => x.id === ID(1)).q, 'c:who');                // the student's tags still drive the spin
        r = await call(url, `/${ID(1)}/settle`, 'POST', { choice: 'engine' }); body = await r.json();
        assert.deepEqual(body.disagreements, []);
        assert.equal(body.entries.find(x => x.id === ID(1)).q, 'c:what');
        r = await call(url, '', 'PUT', { entries: body.entries.map(({ id, text, q, verdict }) => ({ id, text, q, verdict })) }); body = await r.json();
        assert.equal(body.entries.find(x => x.id === ID(1)).settled, true);             // unchanged tags stay settled
        r = await call(url, '', 'PUT', { entries: [{ id: ID(1), text: 'Die Brücke', q: 'c:who', verdict: 'P' }, { id: ID(2), text: 'Der Fluss geändert', q: 'c:what', verdict: 'P' }] }); body = await r.json();
        assert.equal(body.entries.find(x => x.id === ID(2)).proposal, undefined);       // changed text drops its proposal
        assert.deepEqual(body.disagreements, [ID(1)]);                                  // changed tags re-open the disagreement
    } finally { s.close(); }
});
test('invalid saves are refused, and proposing needs Rule ON, entries and sources', async () => {
    const { server } = app({ propose: echo('P') }), a = await listen(server);
    try {
        for (const entries of [[{ text: '', q: null, verdict: 'U' }], [{ text: 'x', q: 'c:who', verdict: 'S' }], [{ text: 'x'.repeat(601), q: null, verdict: 'U' }], 'no'])
            assert.equal((await call(a.url, '', 'PUT', { entries })).status, 400);
        assert.equal((await call(a.url, '/propose', 'POST')).status, 400);              // nothing to check yet
        assert.equal((await call(a.url, `/${ID(9)}/settle`, 'POST', { choice: 'mine' })).status, 404);
    } finally { a.s.close(); }
    const off = app({ propose: echo('P'), rule: 'off' }), b = await listen(off.server);
    try {
        await call(b.url, '', 'PUT', { entries: [{ text: 'x', q: null, verdict: 'U' }] });
        const r = await call(b.url, '/propose', 'POST'); assert.equal(r.status, 409); assert.equal((await r.json()).code, 'RULE_OFF'); assert.equal(off.asked.length, 0);
    } finally { b.s.close(); }
    const noCourse = app({ propose: echo('P'), course: null }), d = await listen(noCourse.server);
    try {
        await call(d.url, '', 'PUT', { entries: [{ text: 'x', q: null, verdict: 'U' }] });
        const r = await call(d.url, '/propose', 'POST'); assert.equal(r.status, 409); assert.equal((await r.json()).code, 'NO_COURSE'); assert.equal(noCourse.asked.length, 0);
    } finally { d.s.close(); }
    const none = app({ propose: echo('P'), source: '' }), c = await listen(none.server);
    try {
        await call(c.url, '', 'PUT', { entries: [{ text: 'x', q: null, verdict: 'U' }] });
        assert.equal((await (await call(c.url, '/propose', 'POST')).json()).code, 'NO_SOURCES');
    } finally { c.s.close(); }
});
test('a bad AI answer is retried once, then reported', async () => {
    let calls = 0;
    const { server } = app({ propose: async p => { calls++; return calls === 1 ? { items: [] } : echo('P')(p); } }), a = await listen(server);
    try { await call(a.url, '', 'PUT', { entries: [{ text: 'x', q: 'c:what', verdict: 'P' }] }); assert.equal((await call(a.url, '/propose', 'POST')).status, 200); assert.equal(calls, 2); } finally { a.s.close(); }
    const bad = app({ propose: async () => ({ items: [] }) }), b = await listen(bad.server);
    try { await call(b.url, '', 'PUT', { entries: [{ text: 'x', q: 'c:what', verdict: 'P' }] }); assert.equal((await call(b.url, '/propose', 'POST')).status, 422); } finally { b.s.close(); }
});

test('each entry says what it does to the spin, and carries what the corpus map says for its question', () => {
    const map = { 'c:who': { found: true, evidence: 'Accounts differ.', sources: [{ label: 'Poitiers', url: '' }] } };
    const r = analyse([e('a', 'm:how+who', 'S'), e('b', 'm:how+who', 'S'), e('c', 'c:who', 'P'), e('d', 'c:how', 'P'), e('f', 'c:how', 'P'), e('g', null, 'X'), e('h', null, 'U')], SPIN_DEFAULTS, map);
    assert.deepEqual(r.entries.map(x => x.effect), ['link', 'repeat', 'one-side', 'both-sides', 'both-sides', 'knock', 'none']);
    assert.deepEqual(r.entries[2].corpus, { found: true, evidence: 'Accounts differ.', sources: [{ label: 'Poitiers', url: '' }] });
    assert.equal(r.entries[0].corpus, null);
});

test('keeping your own tags against Engine 2 needs a reason; taking Engine 2\'s tags does not', async () => {
    const { server } = app({ propose: echo('P') });
    const { s, url } = await listen(server);
    try {
        await call(url, '', 'PUT', { entries: [{ id: ID(1), text: 'Die Brücke', q: 'c:who', verdict: 'P' }] });
        await call(url, '/propose', 'POST');
        for (const note of [undefined, '', '   ', 'ok']) assert.equal((await call(url, `/${ID(1)}/settle`, 'POST', { choice: 'mine', note })).status, 400);
        let body = await (await call(url, '', 'GET')).json();
        assert.deepEqual(body.disagreements, [ID(1)]);                                          // still open: nothing was saved
        const r = await call(url, `/${ID(1)}/settle`, 'POST', { choice: 'mine', note: 'The sources name them.' }); body = await r.json();
        assert.equal(r.status, 200);
        const entry = body.entries.find(x => x.id === ID(1));
        assert.deepEqual([entry.settled, entry.settleNote, entry.q], [true, 'The sources name them.', 'c:who']);
        // the reason stays while the tags are unchanged
        body = await (await call(url, '', 'PUT', { entries: body.entries.map(({ id, text, q, verdict }) => ({ id, text, q, verdict })) })).json();
        assert.equal(body.entries.find(x => x.id === ID(1)).settleNote, 'The sources name them.');
        // accepting Engine 2's tags needs no reason and clears the old one
        body = await (await call(url, `/${ID(1)}/settle`, 'POST', { choice: 'engine' })).json();
        assert.deepEqual([body.entries.find(x => x.id === ID(1)).q, body.entries.find(x => x.id === ID(1)).settleNote], ['c:what', undefined]);
    } finally { s.close(); }
});

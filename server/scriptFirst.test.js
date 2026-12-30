const test = require('node:test'), assert = require('node:assert/strict');
const express = require('express');
const { installScriptFirst, compile, settingsOf } = require('./scriptFirst');

const act = (id, speaker, text) => ({ id, speaker, text, category: 'Dialogue' });

test('compile: speech acts in order, empty ones skipped, and clear reasons when the script cannot be complete', () => {
    const ok = compile([act('a1', 'Hans', 'Hallo!'), act('a2', 'Alice', '  '), act('a3', ' Florian ', 'Ich bin müde.')], { minScriptLines: 2 });
    assert.deepEqual(ok.lines.map(l => [l.speaker, l.text]), [['Hans', 'Hallo!'], ['Florian', 'Ich bin müde.']]);
    assert.equal(ok.ready, true);
    assert.equal(ok.scriptText, 'Hans: Hallo!\n\nFlorian: Ich bin müde.');
    assert.deepEqual(ok.speakers, ['Hans', 'Florian']);
    assert.match(compile([act('a1', '', 'Hallo')], { minScriptLines: 1 }).problems[0], /no speaker name/);
    assert.match(compile([act('a1', 'A: B', 'Hallo')], { minScriptLines: 1 }).problems[0], /colon/);
    assert.match(compile([act('a1', 'Hans', 'Hallo')], { minScriptLines: 3 }).problems[0], /at least 3 Speech Acts \(you have 1\)/);
    assert.equal(compile([], { minScriptLines: 0 }).ready, true);
    assert.notEqual(compile([act('a', 'Hans', 'x')]).hash, compile([act('a', 'Hans', 'y')]).hash);        // an edit changes the fingerprint
    assert.equal(compile([act('a', 'Hans', 'x')]).hash, compile([act('b', 'Hans', 'x')]).hash);           // ids do not
    assert.deepEqual(settingsOf(undefined), { holdSpinUntilScript: false, minScriptLines: 2 });
});

function app({ acts, cycle1 = { holdSpinUntilScript: true, minScriptLines: 2 } }) {
    const store = { acts, preview: null, state: null, spun: false };
    const db = {
        query: async () => [[]],
        execute: async (sql, params) => {
            // facesLock: the draft has a skit once the Spin made one.
            if (/FROM cycle1_tabs t JOIN cycle1_projects/.test(sql)) return [store.spun ? [{ 1: 1 }] : []];
            if (/FROM narrative_projects/.test(sql)) return [[]];
            if (/FROM recording_tab_drafts/.test(sql)) return [[{ data: JSON.stringify({ scriptId: 'script_1', speechActs: store.acts, scriptDraftLines: [] }) }]];
            if (/INSERT INTO recording_tab_previews/.test(sql)) { store.preview = JSON.parse(params[2]); return [{}]; }
            if (/INSERT INTO skit_script_state/.test(sql)) { const same = store.state?.hash === params[2]; store.state = { hash: params[2], built: true, complete: same ? store.state.complete : false }; return [{}]; }
            if (/SELECT s.complete_at FROM skit_script_state s JOIN cycle1_tabs/.test(sql)) return [store.spun && store.state?.complete ? [{ complete_at: 'x' }] : []];
            if (/SELECT script_hash/.test(sql)) return [store.state ? [{ script_hash: store.state.hash, built_at: store.state.built ? 'x' : null, complete_at: store.state.complete ? 'x' : null }] : []];
            if (/SET complete_at = CURRENT_TIMESTAMP/.test(sql)) { if (store.state?.hash === params[2]) store.state.complete = true; return [{}]; }
            if (/SET complete_at = NULL/.test(sql)) { if (store.state) store.state.complete = false; return [{}]; }
            throw new Error('unexpected SQL ' + sql);
        },
    };
    const server = express(); server.use(express.json());
    const { guardSpin } = installScriptFirst(server, db, {
        authenticate: (req, res, next) => { req.workspaceUser = 1; req.recordingContext = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; next(); },
        loadSettings: async () => ({ settings: { cycle1 } }),
    });
    return { server, store, guardSpin };
}
const listen = async server => { const s = await new Promise(r => { const x = server.listen(0, () => r(x)); }); return { s, url: `http://127.0.0.1:${s.address().port}/api/script` }; };
const call = (url, path = '', body) => fetch(url + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-ECS-Recording-Context': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, body: body ? JSON.stringify(body) : undefined });

test('build, complete, edit-after-complete and the Spin hold', async () => {
    const { server, store, guardSpin } = app({ acts: [act('a1', 'Hans', 'Hallo!'), act('a2', 'Alice', 'Guten Tag.')] }), { s, url } = await listen(server);
    try {
        let body = await (await call(url)).json();
        assert.deepEqual([body.hold, body.ready, body.built, body.complete], [true, true, false, false]);
        await assert.rejects(guardSpin({ workspaceUser: 1, recordingContext: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), error => error.status === 409 && error.code === 'SCRIPT_REQUIRED');
        assert.equal((await call(url, '/complete', { complete: true })).status, 409);                    // must be built first
        body = await (await call(url, '/build', {})).json();
        assert.equal(body.built, true);
        assert.deepEqual(store.preview.lines.map(l => l.speaker), ['Hans', 'Alice']);                    // what the Spin reads as the student's dialogue
        body = await (await call(url, '/complete', { complete: true })).json();
        assert.equal(body.complete, true);
        await guardSpin({ workspaceUser: 1, recordingContext: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });  // now allowed
        store.acts = [act('a1', 'Hans', 'Hallo zusammen!'), act('a2', 'Alice', 'Guten Tag.')];           // the student edits a Speech Act
        body = await (await call(url)).json();
        assert.deepEqual([body.complete, body.built, body.stale], [false, false, true]);
        await assert.rejects(guardSpin({ workspaceUser: 1, recordingContext: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), error => error.code === 'SCRIPT_REQUIRED');
        await call(url, '/build', {}); await call(url, '/complete', { complete: true });
        body = await (await call(url, '/complete', { complete: false })).json();                            // reopening
        assert.equal(body.complete, false);
        assert.equal((await call(url, '/complete', { complete: 'yes' })).status, 400);
    } finally { s.close(); }
});
test('an unfinished script cannot be built or completed, and no hold means the Spin is never blocked', async () => {
    const bad = app({ acts: [act('a1', '', 'Hallo!')] }), a = await listen(bad.server);
    try {
        const r = await call(a.url, '/build', {}); assert.equal(r.status, 422); assert.match((await r.json()).error, /no speaker name/);
        assert.equal(bad.store.preview, null);
    } finally { a.s.close(); }
    const open = app({ acts: [], cycle1: { holdSpinUntilScript: false } });
    await open.guardSpin({ workspaceUser: 1, recordingContext: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });   // does not throw
});

test('after the first Spin replaces the Speech Acts, a completed script still lets the student spin again', async () => {
    const ctx = { workspaceUser: 1, recordingContext: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
    const { server, store, guardSpin } = app({ acts: [act('a1', 'Hans', 'Hallo!'), act('a2', 'Alice', 'Guten Tag.')] }), { s, url } = await listen(server);
    try {
        await call(url, '/build', {}); await call(url, '/complete', { complete: true });
        await guardSpin(ctx);
        store.spun = true;                                                                                  // the Spin made a skit for this draft…
        store.acts = [act('g1', 'Hans', 'Generierte Zeile.'), act('g2', 'Alice', 'Noch eine.')];          // …and its lines replaced the Speech Acts
        await guardSpin(ctx);                                                                               // "Generate new draft" is not blocked
        const locked = await call(url, '/build', {});                                                      // the faces (and Speech Acts) are locked now
        assert.equal(locked.status, 409); assert.equal((await locked.json()).code, 'FACES_LOCKED');
        await call(url, '/complete', { complete: false });                                                  // the student reopens the script
        await assert.rejects(guardSpin(ctx), error => error.code === 'SCRIPT_REQUIRED');
    } finally { s.close(); }
});

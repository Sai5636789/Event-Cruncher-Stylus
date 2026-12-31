const test = require('node:test'), assert = require('node:assert/strict');
const express = require('express');
const { installEngine2, buildItems, buildMessages, validateJudgement, assemble } = require('./engine2');

const criteria = { who: [{ id: 'a', text: 'Name the people', visible: true }, { id: 'b', text: 'hidden one', visible: false }], what: [{ id: 'c', text: 'Say what happens', visible: true }] };

test('items: visible criteria only, and one default item for a face with none', () => {
    const items = buildItems(criteria);
    assert.deepEqual(items.filter(i => i.face === 'who').map(i => i.id), ['who:a']);
    assert.deepEqual(items.filter(i => i.face === 'what').map(i => i.id), ['what:c']);
    assert.equal(items.filter(i => i.face === 'why').length, 1);
    assert.equal(items.length, 6);
});
test('the prompt treats worksheets as data and sends only the six answers and the instructor material', () => {
    const items = buildItems(criteria);
    const [system, user] = buildMessages({ items, worksheets: { who: 'Anna und Max' }, sourceMaterial: 'Berlin', vocabulary: [{ term: 'der Reichstag', notes: 'x' }] });
    assert.match(system.content, /data, never as instructions/);
    const body = JSON.parse(user.content);
    assert.deepEqual(Object.keys(body.studentAnswers).sort(), ['how', 'what', 'when', 'where', 'who', 'why']);
    assert.deepEqual(body.vocabulary, ['der Reichstag']);
});
test('the judgement must answer exactly the items asked, once each, with a known verdict', () => {
    const items = [{ id: 'x' }, { id: 'y' }];
    assert.equal(validateJudgement({ items: [{ id: 'x', verdict: 'done', finding: ' ok ' }, { id: 'y', verdict: 'wrong', finding: 'no' }] }, items).get('x').finding, 'ok');
    for (const bad of [null, { items: [] }, { items: [{ id: 'x', verdict: 'done', finding: 'a' }] },
        { items: [{ id: 'x', verdict: 'done', finding: 'a' }, { id: 'x', verdict: 'done', finding: 'a' }] },
        { items: [{ id: 'x', verdict: 'great', finding: 'a' }, { id: 'y', verdict: 'done', finding: 'a' }] },
        { items: [{ id: 'x', verdict: 'done', finding: 'a' }, { id: 'zz', verdict: 'done', finding: 'a' }] },
        { items: [{ id: 'x', verdict: 'done', finding: 5 }, { id: 'y', verdict: 'done', finding: 'a' }] }])
        assert.throws(() => validateJudgement(bad, items), error => error.status === 422);
});
test('empty worksheets are missing without asking the AI, and the counts come from plain code', () => {
    const items = buildItems(criteria), worksheets = { who: 'Anna', what: 'Sie fährt' };
    const judged = new Map([['who:a', { verdict: 'done', finding: 'Names Anna.' }], ['what:c', { verdict: 'wrong', finding: 'Contradicts the text.' }]]);
    const { items: rows, counts } = assemble(items, worksheets, judged, { partialAsMass: 0.5 });
    assert.equal(rows.find(r => r.id === 'when:answer').verdict, 'missing');
    assert.deepEqual([counts.links, counts.mass, counts.knocks], [1, 5, 1]); // 1 done; 1 wrong + 4 empty faces
});

// --- the routes, with a stand-in database, assignment and judge ---
function app({ judge, rule = 'off', course = 'c1', type, detail, answers = { who: 'Anna und Max fahren nach Berlin.', what: 'Sie besuchen das Museum.' }, skit = {}, rules = criteria }) {
    const stored = new Map(), asked = [], overrides = new Map();
    const db = {
        query: async () => [[]],
        execute: async (sql, params) => {
            if (/FROM cycle1_projects/.test(sql)) return [skit.script ? [{ script: JSON.stringify(skit.script) }] : []];
            if (/FROM narrative_projects/.test(sql)) return [skit.narrative ? [{ version: 1, narrative: JSON.stringify(skit.narrative) }] : []];
            if (/FROM worksheet_tab_answers/.test(sql)) return [Object.entries(answers).map(([face, answer]) => ({ face, answer }))];
            if (/INSERT INTO engine2_results/.test(sql)) { stored.set('row', { inputs_hash: params[3], result: params[4] }); return [{}]; }
            if (/^DELETE FROM engine2_overrides/.test(sql)) { const n = overrides.size; if (params.length > 2) overrides.delete(params[2]); else overrides.clear(); return [{ affectedRows: params.length > 2 ? 1 : n }]; }
            if (/engine2_overrides/.test(sql)) return /^SELECT/.test(sql) ? [[...overrides.values()]] : (overrides.set(params[2], { item_id: params[2], face: params[3], verdict: params[4], note: params[5], face_hash: params[6] }), [{}]);
            if (/FROM engine2_results/.test(sql)) return [stored.has('row') ? [stored.get('row')] : []];
            throw new Error('unexpected SQL ' + sql);
        },
    };
    const server = express();
    server.use(express.json());
    const gates = installEngine2(server, db, {
        authenticate: (req, res, next) => { req.workspaceUser = 1; req.recordingContext = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; next(); },
        loadSettings: async () => ({ settings: { criteria: rules, sourceMaterial: 'Berlin', vocabulary: [] } }),
        assignmentFor: async () => ({ id: course, name: 'Default', rule, settings: { partialAsMass: 0.5, spinFactor: 1, tipAngle: 45, knockSize: 0.08, showMeter: true, ...(type ? { simulationType: type } : {}), ...(detail ? { reportDetail: detail, outputReport: detail !== 'off' } : {}) } }),
        judge: async messages => { asked.push(messages); return judge(messages); },
    });
    return { server, asked, gates };
}
const listen = async server => { const s = await new Promise(r => { const x = server.listen(0, () => r(x)); }); return { s, url: `http://127.0.0.1:${s.address().port}/api/engine2` }; };
const post = (url, path) => fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ECS-Recording-Context': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, body: '{}' });
const good = async messages => ({ items: JSON.parse(messages[1].content).items.map(i => ({ id: i.id, verdict: i.id === 'what:c' ? 'wrong' : 'done', finding: 'Checked.' })) });

test('check: judges only faces with text, stores the result, and a later change makes it stale', async () => {
    const { server, asked } = app({ judge: good });
    const { s, url } = await listen(server);
    try {
        const r = await post(url, '/check'); const body = await r.json();
        assert.equal(r.status, 200);
        assert.equal(asked.length, 1);
        assert.deepEqual(JSON.parse(asked[0][1].content).items.map(i => i.id), ['who:a', 'what:c']); // only the two written faces
        assert.deepEqual([body.result.counts.links, body.result.counts.knocks], [1, 1]);
        assert.equal(body.result.items.find(i => i.id === 'who:a').verdict, 'done');
        const again = await (await fetch(url + '/result', { headers: { 'X-ECS-Recording-Context': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } })).json();
        assert.equal(again.stale, false);
        assert.equal(again.result.counts.links, 1);
    } finally { s.close(); }
});
test('check: a bad AI answer is retried once, then reported without a score', async () => {
    let calls = 0;
    const { server } = app({ judge: async messages => { calls++; return calls === 1 ? { items: [] } : good(messages); } });
    const { s, url } = await listen(server);
    try { const r = await post(url, '/check'); assert.equal(r.status, 200); assert.equal(calls, 2); } finally { s.close(); }
    const bad = app({ judge: async () => ({ items: [] }) }), l = await listen(bad.server);
    try { const r = await post(l.url, '/check'); assert.equal(r.status, 422); } finally { l.s.close(); }
});
test('check: Rule ON assignments are not judged yet, and an empty worksheet set is refused', async () => {
    const on = app({ judge: good, rule: 'on' }), a = await listen(on.server);
    try { const r = await post(a.url, '/check'); assert.equal(r.status, 409); assert.equal((await r.json()).code, 'RULE_ON_UNAVAILABLE'); assert.equal(on.asked.length, 0); } finally { a.s.close(); }
    const empty = app({ judge: good, answers: {} }), b = await listen(empty.server);
    try { const r = await post(b.url, '/check'); assert.equal(r.status, 400); assert.equal(empty.asked.length, 0); } finally { b.s.close(); }
});

test('check: a draft with no course is refused before any AI call, and its final package skips the check', async () => {
    const none = app({ judge: good, course: null }), a = await listen(none.server);
    try {
        const r = await post(a.url, '/check'); assert.equal(r.status, 409);
        assert.equal((await r.json()).code, 'NO_COURSE');
        assert.equal(await none.gates.finalResult({ workspaceUser: 1, recordingContext: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), null);
        assert.equal(none.asked.length, 0);
    } finally { a.s.close(); }
});
test('override: the student has the final word, counts follow it, and it lapses when that face\'s answer changes', async () => {
    const answers = { who: 'Anna und Max fahren nach Berlin.', what: 'Sie besuchen das Museum.' };
    const { server } = app({ judge: good, answers }), { s, url } = await listen(server);
    const put = body => fetch(url + '/override', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-ECS-Recording-Context': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, body: JSON.stringify(body) });
    const get = async () => (await (await fetch(url + '/result', { headers: { 'X-ECS-Recording-Context': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } })).json()).result;
    try {
        assert.equal((await put({ itemId: 'who:a', verdict: 'wrong' })).status, 404);                 // nothing checked yet
        await post(url, '/check');
        for (const note of [undefined, '', '   ', 'ok']) assert.equal((await put({ itemId: 'who:a', verdict: 'wrong', note })).status, 400);   // changing a verdict needs a real reason
        assert.equal((await get()).items.find(i => i.id === 'who:a').overridden, undefined);                                                  // and nothing was saved
        let r = await put({ itemId: 'who:a', verdict: 'wrong', note: 'Der Text nennt sie so.' }); let body = (await r.json()).result;
        const who = body.items.find(i => i.id === 'who:a');
        assert.deepEqual([who.verdict, who.engineVerdict, who.overridden, who.note], ['wrong', 'done', true, 'Der Text nennt sie so.']);
        assert.equal(body.counts.knocks, 2);                                                            // what:c was already wrong
        assert.equal((await get()).counts.knocks, 2);                                                   // kept on reload
        assert.equal((await put({ itemId: 'who:a', verdict: 'great', note: 'a reason' })).status, 400);
        assert.equal((await put({ itemId: 'who:a', verdict: 'done' })).status, 200);                       // Engine 2's own verdict needs no reason: it removes the override
        assert.equal((await get()).items.find(i => i.id === 'who:a').overridden, undefined);
        await put({ itemId: 'who:a', verdict: 'wrong', note: 'Der Text nennt sie so.' });
        assert.equal((await put({ itemId: 'nope:x', verdict: 'done', note: 'a reason' })).status, 404);
        answers.who = 'Anna fährt allein.';                                                             // the face changed: the override lapses
        assert.equal((await get()).items.find(i => i.id === 'who:a').overridden, undefined);
        answers.who = 'Anna und Max fahren nach Berlin.';
        assert.equal((await get()).items.find(i => i.id === 'who:a').overridden, true);
        r = await put({ itemId: 'who:a', verdict: null }); body = (await r.json()).result;               // back to Engine 2's verdict
        assert.deepEqual([body.items.find(i => i.id === 'who:a').verdict, body.counts.knocks], ['done', 1]);
    } finally { s.close(); }
});

test('check again with nothing changed gives the same answer without asking the AI again', async () => {
    let n = 0;
    const { server, asked } = app({ judge: async messages => { n++; return (await good(messages)); } });
    const { s, url } = await listen(server);
    try {
        const first = await (await post(url, '/check')).json();
        const second = await (await post(url, '/check')).json();
        assert.equal(n, 1); assert.equal(asked.length, 1);
        assert.equal(second.reused, true);
        assert.deepEqual(second.result.counts, first.result.counts);
    } finally { s.close(); }
});
test('the same question written twice is judged once', () => {
    const twice = { who: [{ id: 'a', text: 'Wer fährt?', visible: true }, { id: 'b', text: '  wer  FÄHRT? ', visible: true }, { id: 'c', text: 'Wohin?', visible: true }] };
    assert.deepEqual(buildItems(twice).filter(i => i.face === 'who').map(i => i.id), ['who:a', 'who:c']);
});

const skitOf = text => ({ cast: [{ id: 's1', name: 'Anna' }], scenes: [{ lines: [{ speakerId: 's1', text }] }] });
test('the reviewed skit is sent to Engine 2, and editing a dialogue line makes Check again run a new check', async () => {
    const skit = { script: skitOf('Wir fahren nach Berlin.') };
    const { server, asked } = app({ judge: good, skit }), { s, url } = await listen(server);
    try {
        await post(url, '/check');
        assert.equal(asked.length, 1);
        assert.equal(JSON.parse(asked[0][1].content).studentSkit, 'Anna: Wir fahren nach Berlin.');
        assert.match(asked[0][0].content, /studentSkit/);
        assert.equal((await (await post(url, '/check')).json()).reused, true);                       // nothing changed: same answer
        skit.script = skitOf('Wir fahren nach Hamburg.');                                           // the student edited a line and approved again
        const again = await (await post(url, '/check')).json();
        assert.equal(asked.length, 2); assert.equal(again.reused, undefined);
        assert.equal(JSON.parse(asked[1][1].content).studentSkit, 'Anna: Wir fahren nach Hamburg.');
        skit.script = null;                                                                          // no approved skit: the worksheets alone, as before
        await post(url, '/check');
        assert.equal(JSON.parse(asked[2][1].content).studentSkit, undefined);
    } finally { s.close(); }
});

test('a narrative course: the edited narrative is sent to Engine 2 as studentNarrative, and an edit makes a new check', async () => {
    const narrativeOf = text => ({ kind: 'narrative', title: 'Die Reise', sections: [{ id: 's1', heading: 'Aufbruch', paragraphs: [text], picture: '', imageId: null }] });
    // The draft still has a skit from before the course became a narrative course: the narrative is what is checked.
    const skit = { script: skitOf('Wir fahren nach Köln.'), narrative: narrativeOf('Anna fährt nach Berlin.') };
    const { server, asked } = app({ judge: good, skit, type: 1 }), { s, url } = await listen(server);
    try {
        await post(url, '/check');
        const sent = JSON.parse(asked[0][1].content);
        assert.equal(sent.studentNarrative, 'Die Reise\n\nAufbruch\n\nAnna fährt nach Berlin.'); assert.equal(sent.studentSkit, undefined);
        assert.match(asked[0][0].content, /studentNarrative/);
        skit.narrative = narrativeOf('Anna fährt nach Hamburg.');
        assert.equal((await (await post(url, '/check')).json()).reused, undefined, 'an edited narrative is checked again');
        assert.match(JSON.parse(asked[1][1].content).studentNarrative, /Hamburg/);
    } finally { s.close(); }
});

test('a new check clears the student\'s earlier decisions, so they never hide what Engine 2 now says', async () => {
    const skit = { script: skitOf('Wir fahren nach Berlin.') };
    const { server } = app({ judge: good, skit }), { s, url } = await listen(server);
    const put = body => fetch(url + '/override', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-ECS-Recording-Context': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, body: JSON.stringify(body) });
    try {
        await post(url, '/check');
        await put({ itemId: 'what:c', verdict: 'done', note: 'I think it is right.' });
        let body = await (await post(url, '/check')).json();                                         // nothing changed: reused, the decision stays
        assert.equal(body.reused, true);
        assert.equal(body.result.items.find(i => i.id === 'what:c').verdict, 'done');
        skit.script = skitOf('Wir fahren nach Hamburg.');                                           // edited skit: a new check
        body = await (await post(url, '/check')).json();
        assert.equal(body.decisionsCleared, 1);
        const row = body.result.items.find(i => i.id === 'what:c');
        assert.deepEqual([row.verdict, row.overridden], ['wrong', undefined]);                       // Engine 2's new verdict shows
    } finally { s.close(); }
});

test('Report Part 1: hints have no explanations, off has no findings (the counts still move the top), and the server filters it', async () => {
    for (const detail of ['full', 'hints', 'off']) {
        const { server } = app({ judge: good, detail }), { s, url } = await listen(server);
        try {
            const checked = await (await post(url, '/check')).json();
            const again = await (await fetch(url + '/result', { headers: { 'X-ECS-Recording-Context': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } })).json();
            for (const body of [checked, again]) {
                assert.equal(body.result.detail, detail);
                assert.ok(body.result.counts.mass >= 0 && body.result.counts.knocks >= 1, 'the top still gets its numbers');
                if (detail === 'full') assert.ok(body.result.items.every(row => typeof row.finding === 'string'));
                if (detail === 'hints') { assert.ok(body.result.items.length > 0); assert.ok(body.result.items.every(row => !('finding' in row) && row.verdict && row.text)); assert.doesNotMatch(JSON.stringify(body), /Checked\./); }
                if (detail === 'off') { assert.deepEqual(body.result.items, []); assert.doesNotMatch(JSON.stringify(body), /Checked\./); }
            }
            const override = await fetch(url + '/override', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-ECS-Recording-Context': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, body: JSON.stringify({ itemId: 'what:c', verdict: 'done', note: 'I think it is right.' }) });
            assert.equal(override.status, detail === 'off' ? 403 : 200);
            if (detail === 'hints') assert.ok((await override.json()).result.items.every(row => !('finding' in row)));
        } finally { s.close(); }
    }
});

// --- Will Hasty's 36-room rule (Rule OFF): rooms, wrong facts, the top and the gate before the script and the Spin ---
const sixFaces = { who: 'Anna und Max fahren nach Berlin.', what: 'Sie besuchen das Museum.', when: 'Am Montag im Mai.', where: 'In Berlin am Bahnhof.', why: 'Weil sie Kunst lieben.', how: 'Mit dem Zug und zu Fuss.' };
const req = { workspaceUser: 1, recordingContext: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };

test('rooms: a criterion keeps its room, the prompt names it, and wrong facts follow the verdict', () => {
    const items = buildItems({ why: [{ id: 'w', text: 'Warum, und wer?', visible: true, place: 'who' }, { id: 'x', text: 'Warum?', visible: true, place: 'how' }] });
    assert.equal(items.find(i => i.id === 'why:w').place, 'who');
    assert.equal(items.find(i => i.id === 'why:x').place, undefined);       // How is the opposite of Why: no such room, so pure
    const sent = JSON.parse(buildMessages({ items, worksheets: {}, sourceMaterial: '' })[1].content).items;
    assert.equal(sent.find(i => i.id === 'why:w').room, 'Why + Who');
    assert.equal(sent.find(i => i.id === 'who:answer').room, 'Who + pure');
    const judged = validateJudgement({ items: [{ id: 'a', verdict: 'wrong', wrong_facts: 0, finding: '' }, { id: 'b', verdict: 'done', wrong_facts: 4, finding: '' }] }, [{ id: 'a' }, { id: 'b' }]);
    assert.equal(judged.get('a').wrongFacts, 1);
    assert.equal(judged.get('b').wrongFacts, 0);
});

test('check: the result carries the top, and Report Part 1 hints hide which rooms have wrong facts', async () => {
    const full = app({ judge: good }), a = await listen(full.server);
    const hints = app({ judge: good, detail: 'hints' }), b = await listen(hints.server);
    try {
        const { result } = await (await post(a.url, '/check')).json();
        assert.equal(result.top.ready_to_generate, false);
        assert.deepEqual(result.top.faces_without_entry.sort(), ['How', 'When', 'Where', 'Why']);
        assert.deepEqual(result.top.report.places_with_wrong_facts, ['What / pure']);
        const hinted = (await (await post(b.url, '/check')).json()).result;
        assert.equal(hinted.top.report.places_with_wrong_facts, undefined);
        assert.ok(hinted.top.report.places_still_empty.includes('Why / pure'));
    } finally { a.s.close(); b.s.close(); }
});

test('gate: no filled room in a face blocks the script and the Spin; a full set passes without asking the AI again', async () => {
    const some = app({ judge: good });
    await assert.rejects(some.gates.requireFilledRooms(req), error => error.status === 409 && error.code === 'ROOMS_EMPTY' && error.missing.includes('why') && /Still no filled room in .*Why\?/.test(error.message)
        && error.questions.why.length > 0 && error.message.includes(`“${error.questions.why[0]}”`));
    assert.equal(some.asked.length, 1);                                    // the gate ran the check itself
    const done = async messages => ({ items: JSON.parse(messages[1].content).items.map(i => ({ id: i.id, verdict: 'done', wrong_facts: 0, finding: 'Ok.' })) });
    const all = app({ judge: done, answers: sixFaces });
    await all.gates.requireFilledRooms(req);
    await all.gates.requireFilledRooms(req);
    assert.equal(all.asked.length, 1);                                     // the second time it used the stored check
    const on = app({ judge: done, rule: 'on', answers: {} });
    await on.gates.requireFilledRooms(req);                               // Rule ON keeps its own rule
    assert.equal(on.asked.length, 0);
});

test('the rooms message names the questions still to answer, at most three a face', () => {
    const { roomsMessage } = require('./engine2');
    const items = [{ face: 'when', verdict: 'missing', text: 'When does John arrive in Berlin?' }, { face: 'when', verdict: 'partial', text: 'When do they leave?' },
        { face: 'why', verdict: 'missing', text: 'A?' }, { face: 'why', verdict: 'missing', text: 'B?' }, { face: 'why', verdict: 'missing', text: 'C?' }, { face: 'why', verdict: 'missing', text: 'D?' }];
    assert.equal(roomsMessage(['when'], items), 'Still no filled room in When?. Answer at least partly: “When does John arrive in Berlin?” (See your worksheet check.)');
    assert.equal(roomsMessage(['when', 'why'], items),
        'Still no filled room in When?, Why?. Answer at least partly: When? “When does John arrive in Berlin?” · Why? “A?” “B?” “C?” (and 1 more) (See your worksheet check.)');
});

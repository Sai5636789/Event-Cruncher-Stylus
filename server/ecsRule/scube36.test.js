const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { runRule, ruleInput, topFor, reportFor, entryOf, placesOf, validPlace } = require('./scube36');

const FACES = ['who', 'what', 'when', 'where', 'why', 'how'];
const allDone = () => FACES.map(face => ({ face, verdict: 'done' }));

test("Will's own checks of the rule pass", () => {
    const run = spawnSync(process.env.ECS_PYTHON || 'python3', ['-B', path.join(__dirname, 'scube36', 'scube36_test.py')], { cwd: path.join(__dirname, 'scube36'), encoding: 'utf8' });
    assert.strictEqual(run.status, 0, run.stderr);
    assert.match(run.stdout, /ready-to-spin checks passed/);
});

test('each face has six rooms: pure, four neighbours and inverse, never itself or its opposite', () => {
    for (const face of FACES) assert.strictEqual(placesOf(face).length, 6);
    assert.deepStrictEqual(placesOf('why'), ['pure', 'who', 'what', 'when', 'where', 'inverse']);
    assert.ok(validPlace('why', 'who'));
    assert.ok(!validPlace('why', 'how'));      // its opposite
    assert.ok(!validPlace('why', 'why'));
    assert.ok(!validPlace('why', 'Who'));      // stored in lowercase
});

test('Option A: a room without a criterion carries placed weight, so only the asked rooms can be empty', async () => {
    const rows = [...allDone(), { face: 'why', place: 'who', verdict: 'missing' }];
    const input = ruleInput(rows, 3);
    assert.strictEqual(Object.keys(input.settings.items_per_place).length, 36);
    assert.strictEqual(input.settings.items_per_place['Why/pure'], 1);
    assert.strictEqual(input.settings.weight_placed['Why/pure'], undefined);
    assert.strictEqual(input.settings.weight_placed['Why/Who'], undefined);
    assert.strictEqual(input.settings.weight_placed['Why/inverse'], 1);
    const top = await runRule(input);
    assert.deepStrictEqual(top.still_empty, ['Why / Who']);
    assert.strictEqual(top.ready_to_generate, true);            // Why / pure was filled
});

test('every verdict maps to answered and wrong facts', () => {
    assert.deepStrictEqual(entryOf({ face: 'who', verdict: 'done' }), { face: 'Who', place: 'pure', answered: 1, wrong_facts: 0 });
    assert.deepStrictEqual(entryOf({ face: 'who', verdict: 'partial' }), { face: 'Who', place: 'pure', answered: 1, wrong_facts: 0 });   // it addresses the question
    assert.deepStrictEqual(entryOf({ face: 'who', verdict: 'missing' }), { face: 'Who', place: 'pure', answered: 0, wrong_facts: 0 });
    assert.deepStrictEqual(entryOf({ face: 'who', verdict: 'wrong', wrongFacts: 3 }), { face: 'Who', place: 'pure', answered: 1, wrong_facts: 3 });
    assert.deepStrictEqual(entryOf({ face: 'why', place: 'where', verdict: 'wrong' }), { face: 'Why', place: 'Where', answered: 1, wrong_facts: 1 });
});

test("a room is all or nothing: one missing question of a face's pure room leaves the face without a filled room", async () => {
    const rows = [...allDone(), { face: 'who', verdict: 'partial' }, { face: 'what', verdict: 'missing' }];
    const top = await topFor(rows, 3);
    assert.deepStrictEqual(top.faces_without_entry, ['What']);
});

test('all six faces answered gives a trued top; a missing face blocks the script and the first Spin', async () => {
    const trued = await topFor(allDone(), 3);
    assert.strictEqual(trued.state, 'Trued');
    assert.strictEqual(trued.ready_to_generate, true);
    const rows = allDone(); rows[4].verdict = 'missing';
    const gap = await topFor(rows, 3);
    assert.strictEqual(gap.ready_to_generate, false);
    assert.deepStrictEqual(gap.faces_without_entry, ['Why']);
    assert.strictEqual(gap.state, 'Untrued');
});

test('severity decides when wrong facts stop the top', async () => {
    const rows = allDone(); rows[0] = { face: 'who', verdict: 'wrong', wrongFacts: 2 };
    const forgiving = await topFor(rows, 1), strict = await topFor(rows, 5);
    assert.ok(strict.strain_percent > forgiving.strain_percent);
    assert.strictEqual(strict.state, 'Stopped');
    assert.strictEqual(strict.spin, 0);
    assert.notStrictEqual(forgiving.state, 'Stopped');
});

test("the instructor's wobble dial (Will's judge()): it scales the wobble of each wrong fact and gap, never when it stops", async () => {
    // Will's example: a full ECS with three wrong facts wobbles 3.2 degrees at level 1, 5.5 at level 3 and 10.0 at level 5.
    const rows = allDone(); rows[0] = { face: 'who', verdict: 'wrong', wrongFacts: 3 };
    const tops = await Promise.all([1, 3, 5].map(level => topFor(rows, 3, level)));
    assert.deepStrictEqual(tops.map(top => top.wobble_deg), [3.25, 5.5, 10]);
    assert.ok(tops.every(top => top.strain_percent === tops[0].strain_percent && top.stops === tops[0].stops));
    assert.deepStrictEqual(await topFor(rows, 3), tops[1]);                       // no dial = level 3, the rule as it was
    assert.strictEqual(ruleInput(rows, 3, 9).settings.wobble_sensitivity, 3);     // out of range falls back to 3
    const many = allDone(); many[0] = { face: 'who', verdict: 'wrong', wrongFacts: 13 };
    for (const level of [1, 5]) assert.strictEqual((await topFor(many, 3, level)).stops, true);
});

test('the report is filtered by Report Part 1', async () => {
    const rows = allDone(); rows[1] = { face: 'what', verdict: 'wrong' }; rows[4].verdict = 'missing';
    const top = await topFor(rows, 3);
    assert.deepStrictEqual(reportFor(top, 'full'), top);
    const hints = reportFor(top, 'hints');
    assert.deepStrictEqual(Object.keys(hints.report).sort(), ['heavier_toward', 'places_still_empty', 'stopped']);
    assert.strictEqual(hints.still_empty, undefined);
    const off = reportFor(top, 'off');
    assert.strictEqual(off.report, undefined);
    assert.strictEqual(off.strain_percent, top.strain_percent);     // the top itself always moves
});

test('the rule refuses bad settings with a 422, and many checks at once all finish', async () => {
    await assert.rejects(runRule({ entries: [], settings: { severity: 9 } }), error => error.status === 422);
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => topFor(allDone().map((row, j) => (j === i % 6 ? { ...row, verdict: 'missing' } : row)), 1 + (i % 5))));
    assert.strictEqual(results.length, 40);
    assert.ok(results.every(top => top.ready_to_generate === false));
});

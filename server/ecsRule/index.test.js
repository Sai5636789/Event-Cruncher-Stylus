const test = require('node:test'), assert = require('node:assert/strict');
const { ROOMS, place, spinCounts, balance } = require('./index');
const hastings = require('./hastings.json');

// hastings.json was written by running the Hastings test code (data.py) unchanged: the entries, and what it printed for them.
const variant = name => Object.fromEntries(hastings.variants[name].ids.map(id => [id, hastings.variants[name].entries[id] || hastings.entries[id]]));
const key = list => list.map(k => [...k].sort().join('|')).sort();

test('there are 18 rooms and their volumes add up to the octahedron (36)', () => {
    assert.equal(ROOMS.length, 18);
    assert.ok(Math.abs(ROOMS.reduce((sum, room) => sum + room.vol, 0) - 36) < 1e-3);
});

for (const name of ['A', 'B', 'C']) {
    const expected = hastings.variants[name].expected;
    test(`session ${name}: counts and balance match the Python code`, () => {
        const counts = spinCounts(variant(name));
        assert.equal(counts.links, expected.nc);
        assert.equal(counts.mass, expected.nk);
        assert.deepEqual(counts.conflicts, expected.X);
        assert.deepEqual(key(counts.twoSided), key(expected.twoSided));
        assert.deepEqual(key(counts.oneSided), key(expected.oneSided));
        assert.deepEqual(key(counts.linkQuestions), key(expected.edgeQ));
        assert.ok(Math.abs(balance(counts.mass, counts.links) - expected.R) < 1e-12);
    });
    test(`session ${name}: every entry goes in the same room as in the Python code`, () => {
        assert.deepEqual(place(variant(name)), expected.placement);
    });
}

test('the three sessions have the balance numbers in the overview', () => {
    const r = name => { const c = spinCounts(variant(name)); return balance(c.mass, c.links); };
    assert.equal(r('A').toFixed(2), '3.33');
    assert.equal(r('B').toFixed(2), '1.60');
    assert.equal(r('C'), 0.625); // the overview prints 0.62: Python rounds a trailing 5 to even, so the exact value is the fair check
});

test('spin factor scales balance by its square (1.3 rescues the hasty group)', () => {
    const c = spinCounts(variant('C'));
    assert.equal(balance(c.mass, c.links, 1.3).toFixed(1), '1.1');
    assert.equal(balance(c.mass, c.links, 1.5).toFixed(1), '1.4');
});

test('open item 2: the half-mass option stops hiding a conflict from making the top steadier', () => {
    const entries = variant('B');
    const asIs = spinCounts(entries), half = spinCounts(entries, { oneSidedWeight: 0.5 });
    assert.equal(half.mass, asIs.mass + 0.5 * asIs.oneSided.length);
    // Drop the second side of the only two-sided contradiction (How): with the default the mass falls; with half mass it does not fall as far.
    const dropped = { ...entries }; delete dropped.e11;
    const noHalf = spinCounts(dropped), withHalf = spinCounts(dropped, { oneSidedWeight: 0.5 });
    assert.ok(noHalf.mass < asIs.mass);
    assert.ok(withHalf.mass - noHalf.mass > 0);
});

test('the corpus map has 8 contradictions and 14 complementarities found (balance 2.45)', () => {
    assert.deepEqual(hastings.corpusCounts, { contradictions: 8, complementarities: 14, R: 2.45 });
    assert.equal(hastings.corpus.mass.filter(row => row[1]).length, 8);
    assert.equal(hastings.corpus.edge.filter(row => row[1]).length, 14);
    assert.equal(balance(8, 14).toFixed(2), '2.45');
});

test('position option (data.py lever / nk_pos, 19 Dec): Who/What axis 0, side face 1, corner 0.82', () => {
    const { lever } = require('./index');
    assert.equal(lever(['Who']), 0);
    assert.equal(lever(['What']), 0);
    assert.equal(lever(['Where']), 1);
    assert.equal(lever(['How', 'Where', 'Who']).toFixed(2), '0.82');
    assert.equal(lever(['When', 'Who']).toFixed(2), '0.71');
    assert.equal(lever([]), 0);
});

test('position option reproduces the clip numbers: A 5.00, B 2.65, C 1.04 (equal count unchanged)', () => {
    const r = (name, position) => { const c = spinCounts(variant(name), { position }); return balance(c.mass, c.links); };
    assert.equal(r('A', true).toFixed(2), '5.00');
    assert.equal(r('B', true).toFixed(2), '2.65');
    assert.equal(r('C', true).toFixed(2), '1.04');
    assert.equal(r('B', false).toFixed(2), '1.60');
});

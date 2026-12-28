const test = require('node:test'), assert = require('node:assert/strict');
const { SPIN_DEFAULTS, normalizeSpinSettings, countVerdicts } = require('./settings');
const { questions } = require('./questions');
const hastings = require('./hastings.json');

test('no settings means the defaults; known values are kept', () => {
    assert.deepEqual(normalizeSpinSettings(undefined), SPIN_DEFAULTS);
    assert.equal(normalizeSpinSettings({ spinFactor: 1.3 }).spinFactor, 1.3);
    assert.equal(normalizeSpinSettings({ spinFactor: 1.3 }).tipAngle, 45);
});
test('out-of-range, unknown or mistyped settings are rejected', () => {
    for (const bad of [{ spinFactor: 5 }, { spinFactor: 0.1 }, { tipAngle: 90 }, { knockSize: 1 }, { partialAsMass: 2 }, { showMeter: 'yes' }, { speed: 0 }, { speed: 9 }, { speed: '2' }, { surprise: 1 }, [], 'x', { spinFactor: NaN }, { spinFactor: '1' }])
        assert.equal(normalizeSpinSettings(bad), null, JSON.stringify(bad));
});
test('Rule OFF counts: done is a link, missing and wrong are mass, wrong is also a knock', () => {
    const c = countVerdicts(['done', 'done', 'done', 'missing', 'wrong']);
    assert.deepEqual([c.links, c.mass, c.knocks], [3, 2, 1]);
});
test('partial items are split by the strictness setting', () => {
    assert.deepEqual([countVerdicts(['partial', 'partial']).links, countVerdicts(['partial', 'partial']).mass], [1, 1]);
    const strict = countVerdicts(['partial', 'partial'], { partialAsMass: 1 }), lenient = countVerdicts(['partial', 'partial'], { partialAsMass: 0 });
    assert.deepEqual([strict.links, strict.mass], [0, 2]);
    assert.deepEqual([lenient.links, lenient.mass], [2, 0]);
});

test('the 32 rule questions are derived from the geometry and match the professor\'s corpus keys exactly', () => {
    const qs = questions();
    assert.equal(qs.length, 32);
    assert.equal(qs.filter(q => q.kind === 'contradiction').length, 14);
    assert.equal(qs.filter(q => q.kind === 'complementarity').length, 18);
    const norm = rows => rows.map(([faces]) => faces.map(f => f.toLowerCase()).sort().join('+')).sort();
    assert.deepEqual(qs.filter(q => q.kind === 'contradiction').map(q => q.faces.join('+')).sort(), norm(hastings.corpus.mass));
    assert.deepEqual(qs.filter(q => q.kind === 'complementarity').map(q => q.faces.join('+')).sort(), norm(hastings.corpus.edge));
    assert.equal(new Set(qs.map(q => q.id)).size, 32);
});

test('speed and the meter are display only: changing them is not a scoring change, so a locked version stays locked', () => {
    const { scoringOf, SPIN_DEFAULTS, emptyRequirements, normalizeSpinSettings } = require('./settings');
    const base = { rule: 'off', settings: { ...SPIN_DEFAULTS }, requirements: emptyRequirements() };
    assert.equal(scoringOf(base), scoringOf({ ...base, settings: { ...base.settings, speed: 3.5, showMeter: false } }));
    assert.notEqual(scoringOf(base), scoringOf({ ...base, settings: { ...base.settings, knockSize: 0.1 } }));
    assert.equal(normalizeSpinSettings({ speed: 4 }).speed, 4);
    assert.equal(normalizeSpinSettings().speed, 2);
});

test('counting contradictions: equal by default, position allowed, anything else refused', () => {
    assert.equal(normalizeSpinSettings().massCount, 'equal');
    assert.equal(normalizeSpinSettings({ massCount: 'position' }).massCount, 'position');
    assert.equal(normalizeSpinSettings({ massCount: 'lever' }), null);
});

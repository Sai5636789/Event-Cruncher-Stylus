const test = require('node:test'), assert = require('node:assert/strict');
const { SPIN_DEFAULTS, SIMULATION_TYPES, normalizeSpinSettings, countVerdicts, outputsOf, scoringOf } = require('./settings');
const { questions } = require('./questions');
const hastings = require('./hastings.json');

test('no settings means the defaults; known values are kept', () => {
    assert.deepEqual(normalizeSpinSettings(undefined), SPIN_DEFAULTS);
    assert.equal(normalizeSpinSettings({ spinFactor: 1.3 }).spinFactor, 1.3);
    assert.equal(normalizeSpinSettings({ spinFactor: 1.3 }).tipAngle, 45);
    assert.equal(normalizeSpinSettings({}).wobbleSensitivity, 3);
    assert.equal(normalizeSpinSettings({ wobbleSensitivity: 5 }).wobbleSensitivity, 5);
});
test('out-of-range, unknown or mistyped settings are rejected', () => {
    for (const bad of [{ spinFactor: 5 }, { spinFactor: 0.1 }, { tipAngle: 90 }, { knockSize: 1 }, { partialAsMass: 2 }, { showMeter: 'yes' }, { speed: 0 }, { speed: 9 }, { speed: '2' }, { surprise: 1 }, [], 'x', { spinFactor: NaN }, { spinFactor: '1' }, { wobbleSensitivity: 0 }, { wobbleSensitivity: 6 }, { wobbleSensitivity: 2.5 }, { wobbleSensitivity: '3' }])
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

test('Student outputs: PowerPoint and the Engine 2 report on, MP4 off by default; MP4 needs the PowerPoint', () => {
    assert.deepEqual(outputsOf(normalizeSpinSettings(undefined)), { type: 2, pptx: true, mp4: false, report: true, reportDetail: 'full', recording: true, allRecorded: false });
    assert.deepEqual(outputsOf(normalizeSpinSettings({ outputMp4: true })), { type: 2, pptx: true, mp4: true, report: true, reportDetail: 'full', recording: true, allRecorded: false });
    const noDeck = normalizeSpinSettings({ outputPptx: false, outputMp4: true, outputReport: false });
    assert.equal(noDeck.outputMp4, false);
    assert.deepEqual(outputsOf(noDeck), { type: 2, pptx: false, mp4: false, report: false, reportDetail: 'off', recording: true, allRecorded: false });
    assert.deepEqual(outputsOf({}), { type: 2, pptx: true, mp4: false, report: true, reportDetail: 'full', recording: true, allRecorded: false }, 'settings saved before the switches existed');
    // "Every line recorded before the MP4" only counts with the MP4 and recording both on.
    assert.equal(outputsOf(normalizeSpinSettings({ outputMp4: true, outputMp4AllRecorded: true })).allRecorded, true);
    assert.equal(normalizeSpinSettings({ outputMp4: false, outputMp4AllRecorded: true }).outputMp4AllRecorded, false);
    assert.equal(normalizeSpinSettings({ outputMp4: true, outputRecording: false, outputMp4AllRecorded: true }).outputMp4AllRecorded, false);
    for (const bad of [{ outputPptx: "no" }, { outputMp4: 1 }, { outputReport: null }, { outputRecording: "on" }, { outputMp4AllRecorded: 'yes' }]) assert.equal(normalizeSpinSettings(bad), null, JSON.stringify(bad));
});
test('Simulation type: PowerPoint and MP4 (2) by default; a narrative course (1) has no PowerPoint or MP4; 3 and 4 cannot be saved yet', () => {
    assert.equal(normalizeSpinSettings(undefined).simulationType, 2);
    assert.equal(outputsOf({}).type, 2, 'settings saved before the type existed');
    const narrative = outputsOf(normalizeSpinSettings({ simulationType: 1, outputMp4: true, outputMp4AllRecorded: true }));
    assert.deepEqual(narrative, { type: 1, pptx: false, mp4: false, report: true, reportDetail: 'full', recording: true, allRecorded: false });
    for (const bad of [3, 4, 0, '2', 2.5, null]) assert.equal(normalizeSpinSettings({ simulationType: bad }), null, JSON.stringify(bad));
    assert.deepEqual(SIMULATION_TYPES.map(type => [type.id, type.ready]), [[1, true], [2, true], [3, false], [4, false]]);
    // Display only: changing the type never locks the assignment or starts a new version.
    const at = settings => scoringOf({ rule: 'off', settings: normalizeSpinSettings(settings), requirements: {} });
    assert.equal(at({ simulationType: 1 }), at({}));
});
test('Student outputs never change the scoring, so they never lock an assignment or start a new version', () => {
    const at = settings => scoringOf({ rule: 'off', settings: normalizeSpinSettings(settings), requirements: {} });
    assert.equal(at({ outputPptx: false, outputMp4: false, outputReport: false }), at({}));
    assert.notEqual(at({ spinFactor: 1.5 }), at({}));
});

test('Report Part 1: full by default, hints or off; the older report switch and Part 1 always agree', () => {
    const { reportDetailOf } = require('./settings');
    assert.equal(normalizeSpinSettings(undefined).reportDetail, 'full');
    assert.equal(reportDetailOf({}), 'full', 'settings saved before Part 1 existed');
    assert.equal(reportDetailOf({ outputReport: false }), 'off', 'the older switch turned off means off');
    const hints = normalizeSpinSettings({ reportDetail: 'hints' });
    assert.deepEqual([hints.reportDetail, hints.outputReport, outputsOf(hints).report, outputsOf(hints).reportDetail], ['hints', true, true, 'hints']);
    const off = normalizeSpinSettings({ reportDetail: 'off', outputReport: false });
    assert.deepEqual([off.reportDetail, off.outputReport, outputsOf(off).report], ['off', false, false]);
    // A client that changes only the switch on top of saved settings: the switch decides on or off.
    assert.deepEqual(['reportDetail', 'outputReport'].map(k => normalizeSpinSettings({ reportDetail: 'hints', outputReport: false })[k]), ['off', false]);
    assert.deepEqual(['reportDetail', 'outputReport'].map(k => normalizeSpinSettings({ reportDetail: 'off', outputReport: true })[k]), ['full', true]);
    assert.deepEqual(['reportDetail', 'outputReport'].map(k => normalizeSpinSettings({ reportDetail: 'off' })[k]), ['off', false], 'a form that only sends Part 1');
    assert.deepEqual([normalizeSpinSettings({ outputReport: false }).reportDetail], ['off'], 'an older form that only sends the switch');
    assert.equal(normalizeSpinSettings({ reportDetail: 'some' }), null);
    assert.equal(scoringOf({ rule: 'off', settings: hints, requirements: {} }), scoringOf({ rule: 'off', settings: normalizeSpinSettings(undefined), requirements: {} }), 'display only: it never changes the scoring');
});

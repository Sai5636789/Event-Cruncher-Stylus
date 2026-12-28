// Levels 2 and 3 and the golden-ratio weights, checked against qrule.py and level2_3_tests/ (run 20 Dec 2026, output in the comments).
const test = require('node:test'), assert = require('node:assert/strict');
const { questions } = require('./questions');
const { massWeights, completeStudent, PHI } = require('./weights');
const { place, spinCounts, balance } = require('./index');
const { analyse, validTag, toRuleEntries } = require('./entries');
const { SPIN_DEFAULTS, normalizeSpinSettings } = require('./settings');

const count = (level, kind) => questions(level).filter(q => q.kind === kind).length;
const pairs = level => questions(level).filter(q => q.lead && q.level === level).map(q => `${q.faces[0]}>${q.faces[1]}`).sort();

test('question counts per level match qrule.py: 14/18, 26/26, 38/26', () => {
    assert.deepEqual([1, 2, 3].map(l => [count(l, 'contradiction'), count(l, 'complementarity')]), [[14, 18], [26, 26], [38, 26]]);
    assert.equal(new Set(questions(3).map(q => q.id)).size, 64);
    assert.deepEqual(questions(1).map(q => q.id), questions(3).filter(q => q.level === 1).map(q => q.id));   // level 1 ids unchanged
});
test('the 12 dodecahedron pairs and the 12 icosahedron pairs are the ones qrule.py prints', () => {
    // qrule.py, ['oct','cube','tet','dod']: the directed pairs (lead, follow)
    assert.deepEqual(pairs(2), ['how>what', 'how>who', 'what>when', 'what>where', 'when>how', 'when>why', 'where>how', 'where>why', 'who>when', 'who>where', 'why>what', 'why>who']);
    assert.deepEqual(pairs(3), ['how>when', 'how>where', 'what>how', 'what>why', 'when>what', 'when>who', 'where>what', 'where>who', 'who>how', 'who>why', 'why>when', 'why>where']);
    for (const q of questions(3).filter(q => q.lead)) {   // never two opposite faces
        assert.ok(![['who', 'what'], ['where', 'when'], ['how', 'why']].some(p => p.includes(q.faces[0]) && p.includes(q.faces[1])), q.id);
    }
});
test('every level 2 and 3 question has a room in rooms.json', () => {
    const rule = toRuleEntries(questions(3).filter(q => q.level > 1).map(q => ({ id: q.id, q: q.id, verdict: q.kind === 'contradiction' ? 'P' : 'S' })));
    const rooms = place(rule);
    assert.deepEqual(Object.entries(rooms).filter(([, room]) => !room || room === 'none'), []);
    // The smallest room carrying the question: dodecahedron pairs land in the face's roof, icosahedron pairs in its eye.
    assert.equal(rooms['c:how>who'], 205);   // How roof
    assert.equal(rooms['c:how>when'], 237);  // How eye
});
test('complete student, levels 1-3, weights off and on (complete_student_all_levels.py)', () => {
    const r = (l, m) => completeStudent(l, m);
    assert.equal(r(1, 'off').R.toFixed(2), '2.31');
    assert.equal(r(2, 'off').R.toFixed(2), '2.60');
    assert.equal(r(2, 'golden').mass.toFixed(1), '45.4'); assert.equal(r(2, 'golden').R.toFixed(2), '1.49');
    assert.equal(r(3, 'off').R.toFixed(2), '1.78');
    assert.equal(r(3, 'golden').mass.toFixed(1), '64.8'); assert.equal(r(3, 'golden').R.toFixed(2), '1.04');
});
test('Option A shares the heaviness out (factor 0.572 at level 2, 0.586 at level 3) and Option B is x1.25 / x1.49', () => {
    assert.equal(massWeights(2, 'shared').factor.toFixed(3), '0.572');
    assert.equal(massWeights(3, 'shared').factor.toFixed(3), '0.586');
    assert.equal(massWeights(3, 'shared').weightOf('c:how>who').toFixed(2), '1.53');   // dodecahedron question under Option A
    assert.equal(completeStudent(2, 'shared').R.toFixed(2), '2.60');
    assert.equal(completeStudent(2, 'golden').optionB.toFixed(2), '1.25');
    assert.equal(completeStudent(3, 'golden').optionB.toFixed(2), '1.49');
    assert.equal(massWeights(1, 'golden').factor, 1);   // level 1 has no weighted questions: nothing changes
});
test('session B with weighted pairs added (add_pairs_no_links.py and add_pairs_with_links.py)', () => {
    const R = (k, w, extraLinks) => balance(4 + k * (w ? PHI * PHI : 1), 8 + (extraLinks ? k : 0)).toFixed(2);
    assert.deepEqual([1, 2, 3, 4].map(k => R(k, true, false)), ['0.97', '0.69', '0.54', '0.44']);
    assert.deepEqual([1, 2, 3, 4].map(k => R(k, true, true)), ['1.22', '1.08', '1.02', '1.00']);
});
test('Rule ON entries: a conflict on a dodecahedron question weighs φ² with golden weights, only at level 2 or above', () => {
    const list = [{ id: 'a', q: 'c:how>who', verdict: 'X' }, { id: 'b', q: 'c:who', verdict: 'X' }, { id: 'c', q: 'm:how+what+when', verdict: 'S' }];
    assert.ok(!validTag('c:how>who', 'X', 1) && validTag('c:how>who', 'X', 2) && !validTag('c:how>when', 'X', 2) && validTag('c:how>when', 'X', 3));
    const at = (level, weights) => analyse(list, { ...SPIN_DEFAULTS, level, weights }).counts;
    assert.deepEqual([at(2, 'off').mass, at(2, 'off').links], [2, 1]);
    assert.equal(at(2, 'golden').mass, Math.round((1 + PHI * PHI) * 1000) / 1000);
    assert.deepEqual([at(1, 'golden').mass, at(1, 'golden').links], [1, 0]);   // level 1 ignores the level 2 tags
});
test('one-sided directed pair shows as a gap with its own question', () => {
    const r = analyse([{ id: 'a', q: 'c:who>where', verdict: 'P' }], { ...SPIN_DEFAULTS, level: 2 });
    assert.deepEqual(r.gaps.map(g => g.question), ['c:who>where']);
    assert.deepEqual(spinCounts({}).oneSidedKeys, []);
});
test('settings: level 1-3 and the three weight modes; defaults change nothing', () => {
    assert.deepEqual([SPIN_DEFAULTS.level, SPIN_DEFAULTS.weights], [1, 'off']);
    assert.equal(normalizeSpinSettings({ level: 3, weights: 'shared' }).level, 3);
    for (const bad of [{ level: 4 }, { level: 1.5 }, { weights: 'heavy' }, { level: '2' }]) assert.equal(normalizeSpinSettings(bad), null);
});

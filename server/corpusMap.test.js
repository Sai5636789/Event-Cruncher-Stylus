const test = require('node:test'), assert = require('node:assert/strict');
const { cleanAnswers, cleanSources, summarize, QUESTIONS } = require('./corpusMap');
const full = extra => QUESTIONS.map(q => ({ id: q.id, found: true, evidence: 'e', ...extra }));

test('sources: optional, at most five, a label always and a link only when it is a real web address', () => {
    assert.deepEqual(cleanSources(undefined), []);
    assert.deepEqual(cleanSources([{ label: ' Poitiers ', url: '' }, { label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/X' }]), [{ label: 'Poitiers', url: '' }, { label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/X' }]);
    for (const bad of ['x', [{ label: '', url: '' }], [{ label: 'a', url: 'javascript:alert(1)' }], [{ label: 'a', url: 'ftp://x.org' }], Array(6).fill({ label: 'a', url: '' }), [{ label: 'x'.repeat(121), url: '' }]])
        assert.throws(() => cleanSources(bad), error => error.status === 422);
});
test('a corpus map keeps each answer\'s sources, and older maps without sources still load', () => {
    assert.deepEqual(cleanAnswers(full({ sources: [{ label: 'Doc', url: '' }] }))['c:who'].sources, [{ label: 'Doc', url: '' }]);
    assert.deepEqual(cleanAnswers(full({}))['c:who'].sources, []);
});

test('a level 2 course answers 52 questions; with golden weights the balance uses the weighted mass', () => {
    const { questions } = require('./ecsRule/questions');
    const all = level => questions(level).map(q => ({ id: q.id, found: true, evidence: 'e', sources: [] }));
    assert.throws(() => cleanAnswers(all(1), { level: 2 }), /all 52 questions/);
    const answers = cleanAnswers(all(2), { level: 2 });
    assert.equal(Object.keys(answers).length, 52);
    assert.throws(() => cleanAnswers(all(3), { level: 2 }), error => error.status === 422);
    const off = summarize(answers, { level: 2 }), golden = summarize(answers, { level: 2, weights: 'golden' });
    assert.deepEqual([off.contradictions, off.complementarities, off.mass], [26, 26, 26]);
    assert.equal(golden.mass.toFixed(1), '45.4');
    assert.equal(golden.balance.toFixed(2), '1.49');
});

const test = require('node:test'), assert = require('node:assert/strict');
const { countFace, progress } = require('./requirements');
const { normalizeRequirements, emptyRequirements, scoringOf, SPIN_DEFAULTS } = require('./settings');

test('counting: paragraphs, distinct links, and attachments by kind', () => {
  const answer = 'Erster Absatz.\n\nZweiter Absatz, siehe https://example.org/a.\nhttps://example.org/a\nhttps://example.org/b';
  const have = countFace(answer, [{ file_type: 'image/png' }, { file_type: 'image/jpeg' }, { file_type: 'video/mp4' }, { file_type: 'application/pdf' }]);
  assert.deepEqual(have, { text: 2, sources: 2, images: 2, video: 1 });
  assert.deepEqual(countFace(), { text: 0, sources: 0, images: 0, video: 0 });
});
test('progress: what is missing per face, and complete only when every requirement is met', () => {
  const requirements = emptyRequirements(); requirements.who = { text: 2, sources: 1, images: 0, video: 0 }; requirements.what.images = 1;
  const worksheets = { who: { answer: 'Eins\nZwei https://x.org', files: [] }, what: { answer: 'x', files: [] } };
  const p = progress(requirements, worksheets);
  assert.deepEqual([p.required, p.met, p.complete], [3, 2, false]);
  assert.equal(p.faces.what.missing.images, 1);
  worksheets.what.files = [{ file_type: 'image/png' }];
  assert.equal(progress(requirements, worksheets).complete, true);
  assert.equal(progress(emptyRequirements(), {}).complete, false);   // nothing required is not "complete"
});
test('requirements are validated: known faces and kinds, whole numbers 0 to 20', () => {
  assert.deepEqual(normalizeRequirements(undefined), emptyRequirements());
  assert.equal(normalizeRequirements({ who: { text: 3 } }).who.text, 3);
  for (const bad of [[], { nobody: {} }, { who: { video: 21 } }, { who: { text: 1.5 } }, { who: { text: -1 } }, { who: { audio: 1 } }, { who: 5 }]) assert.equal(normalizeRequirements(bad), null);
});
test('scoring fingerprint ignores display-only settings', () => {
  const a = { rule: 'off', settings: { ...SPIN_DEFAULTS }, requirements: emptyRequirements() };
  assert.equal(scoringOf(a), scoringOf({ ...a, settings: { ...a.settings, showMeter: false } }));
  assert.notEqual(scoringOf(a), scoringOf({ ...a, settings: { ...a.settings, spinFactor: 1.2 } }));
  assert.notEqual(scoringOf(a), scoringOf({ ...a, rule: 'on' }));
});

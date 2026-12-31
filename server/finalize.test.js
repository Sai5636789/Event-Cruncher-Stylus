const test = require('node:test');
const assert = require('node:assert/strict');
const AdmZip = require('adm-zip');
const { guarded } = require('./finalize');
const { finalReport } = require('./finalReport');

// Every route that changes a draft (taken from the route list of the server) is behind the Finalize lock.
const CHANGES = ['/api/avdata/update', '/api/avdata/clear/7', '/api/avdata/delete-file', '/api/avfiles/upload', '/api/avfiles/delete/3', '/api/descfiles/upload',
    '/api/face-descriptions/who/short', '/api/speech-acts/import', '/api/speech-acts/save', '/api/speech-acts/remove', '/api/speech-acts/transfers', '/api/script/build', '/api/script/complete', '/api/script/generate',
    '/api/cycle1/spin', '/api/cycle1/projects', '/api/cycle1/projects/p1/review', '/api/cycle1/projects/p1/slides/s1', '/api/cycle1/projects/p1/audio/l1', '/api/cycle1/projects/p1/build',
    '/api/cycle1/projects/p1/exports', '/api/cycle1/projects/p1/recording', '/api/cycle1/projects/p1/revert', '/api/cycle1/projects/p1/versions/2/delete', '/api/cycle1/projects/p1/video',
    '/api/cycle1/projects/p1/takes/line/l1', '/api/cycle1/projects/p1/takes/t1/choose', '/api/cycle1/projects/p1/takes/t1',
    '/api/narrative/spin', '/api/narrative/projects', '/api/narrative/projects/p1/edit', '/api/narrative/projects/p1/approve', '/api/narrative/projects/p1/build', '/api/narrative/projects/p1/revert',
    '/api/engine2/check', '/api/engine2/override', '/api/entries', '/api/entries/propose', '/api/entries/e1/settle', '/api/workspace/recording', '/api/workspace/assignment',
    '/api/tdp/recordings', '/api/tdp/recordings/retake', '/api/tdp/recordings/selection'];
const OPEN = ['/api/final/agree', '/api/final/unlock', '/api/cycle1/projects/p1/audio-stop', '/api/drafts', '/api/drafts/d1', '/api/workspace/reset', '/api/workspace/course-request',
    '/api/speech-acts/speak', '/api/speech-acts/prepare', '/api/admin/project-settings', '/api/dev/login', '/api/workspace'];

test('the lock covers every route that changes a draft, and leaves Finalize, stopping audio and account routes open', () => {
    for (const url of CHANGES) assert.ok(guarded(url), url);
    for (const url of OPEN) assert.ok(!guarded(url), url);
});

test('the final report escapes what students and the AI wrote, shows the top and the log, and says when there is no check', () => {
    const result = { assignment: { name: 'German <Skits>' }, checkedAt: '2026-12-30T10:00:00Z', detail: 'full', counts: { done: 1, partial: 0, missing: 0, wrong: 1 },
        top: { state: 'Untrued', strain_percent: 40, level: 'moderate', report: { heavier_toward: ['How'], places_still_empty: [], places_with_wrong_facts: ['Who / pure'], wrong_facts: 1 } },
        items: [{ face: 'who', place: 'why', text: 'Wer <b>ist</b> da?', verdict: 'wrong', finding: '<script>x</script>' }, { face: 'what', text: 'Was?', verdict: 'done', finding: 'Ok.', overridden: true, engineVerdict: 'partial', note: 'Mein Grund' }] };
    const log = { you: 5, entries: [{ kind: 'activity', area: 'faces', action: 'answer', label: 'Who?', before: 'alt', after: 'neu', editorId: 5, at: '2026-12-30T09:00:00Z' },
        { kind: 'skit', area: 'draft', action: 'edit', label: 'Slide 2', field: 'text', before: 'a', after: 'b', editorId: 5, version: 2, at: '2026-12-30T09:30:00Z', note: 'kürzer' }] };
    const html = finalReport({ result, log, title: 'Berlin', version: 3, kind: 'skit', when: new Date('2026-12-30T11:00:00Z') });
    assert.ok(!html.includes('<script>x'));
    assert.match(html, /German &lt;Skits&gt;/);
    assert.match(html, /room Who \+ Why/);
    assert.match(html, /Wrong facts \(1\) in: Who \/ pure/);
    assert.match(html, /Your decision: Done \(Engine 2 said Partly\)\. Reason: Mein Grund/);
    assert.match(html, /Slide 2: spoken text “a” → “b”/);
    assert.match(html, /Before:<\/span> alt/);
    assert.match(finalReport({ result: null, log: { entries: [] }, title: 'X', version: 1, kind: 'narrative' }), /does not use the worksheet check \(Rule ON\)/);
    assert.ok(new AdmZip());   // the ZIP library the package uses is installed
});

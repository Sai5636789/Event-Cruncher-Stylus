const test = require('node:test'), assert = require('node:assert/strict');
const { checkAttachments } = require('./reviewChecks');

test('links: malformed, http, private and repeated ones are flagged; a good https link is not', () => {
    const p = checkAttachments({
        who: { answer: 'Gut: https://example.org/a und http://example.org/b und https://localhost:3000/x und https://intranet/seite' },
        what: { answer: 'Nochmal https://example.org/a. Und https://example.org/c' },
    });
    const by = text => p.filter(x => x.problem.includes(text));
    assert.equal(by('http, not https').length, 1);
    assert.equal(by('private or local').length, 2);                 // localhost and the one-word host
    assert.equal(by('already used in the who worksheet').length, 1);
    assert.ok(!p.some(x => x.subject === 'https://example.org/c'));
});
test('images: unreadable types, empty, very large and repeated files are flagged; videos and good images are not', () => {
    const p = checkAttachments({
        who: { files: [{ file_name: 'a.png', file_type: 'image/png', size: 1000, digest: 'd1' }, { file_name: 'b.gif', file_type: 'image/gif', size: 1000, digest: 'd2' }, { file_name: 'e.png', file_type: 'image/png', size: 0, digest: 'd3' }, { file_name: 'clip.mp4', file_type: 'video/mp4', size: 99999999, digest: 'd4' }] },
        what: { files: [{ file_name: 'again.png', file_type: 'image/png', size: 1000, digest: 'd1' }, { file_name: 'huge.jpg', file_type: 'image/jpeg', size: 9 * 1048576, digest: 'd5' }] },
    });
    assert.deepEqual(p.map(x => [x.face, x.subject]).sort(), [['what', 'again.png'], ['what', 'huge.jpg'], ['who', 'b.gif'], ['who', 'e.png']]);
    assert.deepEqual(checkAttachments({}), []);
});

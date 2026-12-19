const { test } = require('node:test');
const assert = require('node:assert/strict');
const { speechActsText } = require('./speechActsText');
test('dialogue becomes editable What text preserving order and line breaks', () => {
 assert.equal(speechActsText({lines:[{speaker:'Alice',text:'Hello\nthere'},{speaker:'Bob',text:'Hi'}]}), 'Alice: Hello\nthere\nBob: Hi');
});
test('empty dialogue clears the imported What text', () => {
 assert.equal(speechActsText({lines:[]}), '');
});

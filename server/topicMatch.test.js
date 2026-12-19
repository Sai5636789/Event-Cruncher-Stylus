const test = require('node:test'), assert = require('node:assert/strict');
const { topicStems, offTopicFaces, notGermanFaces } = require('./topicMatch');
const topic = topicStems({
    sourceMaterial: 'Berlin und die deutsche Geschichte. Gabi will Opernsängerin werden und studiert in Berlin. Mario fährt zur Mitgliederversammlung. Yasmin besucht das Jüdische Museum und das Holokaust-Mahnmal.',
    vocabulary: [{ term: 'das Regierungsviertel' }, { term: 'der Reichstag' }, { term: 'die Berliner Mauer' }],
    texts: ['Die Freunde fahren in Annas VW-Bus auf der Autobahn nach Berlin. Göttingen und der Harz.'],
});
const faces = ['who', 'what'];
test('relevant answers pass, including word forms and umlauts', () => {
    assert.deepEqual(offTopicFaces({ who: 'Gabi und Mario besuchen Berliner Museen', what: 'Sie sehen das Mahnmal und den Reichstag' }, topic, faces), []);
});
test('junk answers are flagged per worksheet', () => {
    assert.deepEqual(offTopicFaces({ who: 'hi hi hi hi hi', what: 'asdf qwer zxcv lorem ipsum' }, topic, faces), ['who', 'what']);
    assert.deepEqual(offTopicFaces({ who: 'Gabi studiert in Berlin', what: 'banana pizza guitar elephants' }, topic, faces), ['what']);
});
test('too little instructor material means no judgement', () => {
    assert.deepEqual(offTopicFaces({ who: 'hi', what: 'hi' }, topicStems({ sourceMaterial: 'Berlin' }), faces), []);
});
test('worksheets must be in German, not English', () => {
    assert.deepEqual(notGermanFaces({ who: 'Gabi and Mario are travelling to Berlin with their friends', what: 'Gabi und Mario fahren mit ihren Freunden nach Berlin' }, ['who', 'what']), ['who']);
    assert.deepEqual(notGermanFaces({ who: 'Gabi, Mario, Yasmin und John', what: 'Berlin Reichstag Mahnmal' }, ['who', 'what']), []);
});

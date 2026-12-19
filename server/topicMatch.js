// Option 2 guard: check each worksheet answer against the instructor's own material
// (source text, vocabulary list, uploaded reference files). No AI call is made.
const STOP = new Set(('aber alle allem allen aller alles also auch dass dein deine denn dich dies diese dieser doch dort eine einem einen einer eines euch habe haben hast hatte hier ihre immer jede jetzt kann mehr muss nach nicht noch nur oder sein seine sich sind soll über und uns unter viel vom von war wann warum was weil wenn werden wie wir wird wollen wurde zum zur '
    + 'about after also and are because been before being between both but can could did does each for from had has have her him his how into its just like many more most much not now only other our out over said she should some such than that the their them then there these they this those through very was were what when where which while who why will with would you your').split(' '));
const stem = word => word.length >= 5 ? word.slice(0, 5) : word;
function words(text) {
    return String(text || '').toLowerCase().replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ß/g, 'ss')
        .split(/[^a-z0-9]+/).filter(word => word.length >= 4 && !STOP.has(word) && !/^\d+$/.test(word));
}
function topicStems({ sourceMaterial = '', vocabulary = [], texts = [] } = {}) {
    const set = new Set();
    for (const text of [sourceMaterial, ...vocabulary.map(entry => entry.term), ...texts]) for (const word of words(text)) set.add(stem(word));
    return set;
}
// Returns the faces whose answer shares no word with the topic material.
function offTopicFaces(worksheets, topic, faces, minShared = 1) {
    if (topic.size < 20) return [];       // not enough instructor material to judge fairly
    return faces.filter(face => new Set(words(worksheets[face]).map(stem).filter(item => topic.has(item))).size < minShared);
}
const GERMAN = new Set('der die das den dem des ein eine einen einem einer und ist sind war waren hat haben hatte wird werden kann können nicht kein keine ich du er sie es wir ihr mit von zu zum zur auf für auch sich im am an in nach bei aus wie was wo wann warum weil dass aber oder wenn dann sehr noch schon mein meine dein sein seine ihre unser fahren fährt gehen geht besucht wohnt studiert'.split(' '));
const ENGLISH = new Set('the and is are was were of to in that it for with as on be by this have has had from or an they he she his her you not but what all when we there can would about which their if will my your our them these those because after before then very'.split(' '));
// Worksheets must be written in German: flag answers that read as English.
function notGermanFaces(worksheets, faces) {
    return faces.filter(face => {
        const tokens = String(worksheets[face] || '').toLowerCase().split(/[^a-zäöüß]+/).filter(Boolean);
        const german = tokens.filter(word => GERMAN.has(word)).length + (/[äöüß]/i.test(worksheets[face] || '') ? 1 : 0);
        const english = tokens.filter(word => ENGLISH.has(word)).length;
        return english > german;
    });
}
module.exports = { words, topicStems, offTopicFaces, notGermanFaces };

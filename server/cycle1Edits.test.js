const test = require('node:test');
const assert = require('node:assert/strict');
const { validateGenerated, linesOf, reviseScript } = require('./cycle1Model');
const { plan } = require('./cycle1Stage');
const { editSlide, scriptChanges, slideLabel, locate } = require('./cycle1Edits');

// Two scenes: Hans and Alice sit on the terrace (Florian is on stage but silent, Alice walks in); then Florian and Alice in the café.
const skit = () => validateGenerated({
    title: 'Die Studentin aus Gainesville',
    cast: [{ key: 'h', name: 'Hans', gender: 'male', look: '' }, { key: 'a', name: 'Alice', gender: 'female', look: '' }, { key: 'f', name: 'Florian', gender: 'male', look: '' }, { key: 'm', name: 'Mia', gender: 'female', look: '' }],
    scenes: [
        { title: 'Auf der Terrasse', setting: 'Terrasse', background: 'a sunny terrace', pose: 'sitting', onStage: ['h', 'a', 'f'], entering: ['a'], narration: 'Hans sitzt auf der Terrasse.', imageIds: [], lines: [
            { speakerKey: 'h', text: 'Hallo! Was machst du heute?', stageDirection: 'winkt', thoughtPicture: 'a question mark', thoughtWords: 'Heute?', reactions: [{ speakerKey: 'a', icon: 'question' }] },
            { speakerKey: 'a', text: 'Ich habe Bratwurst gegessen.', stageDirection: '', thoughtPicture: '', thoughtWords: '', reactions: [] },
        ] },
        { title: 'Im Café', setting: 'Café', background: 'a cosy café', pose: 'standing', onStage: ['f', 'a'], entering: [], narration: '', imageIds: [], lines: [
            { speakerKey: 'f', text: 'Ein Kaffee, bitte.', stageDirection: '', thoughtPicture: '', thoughtWords: '', reactions: [] },
        ] },
    ],
});
const ids = script => Object.fromEntries(script.cast.map(s => [s.name, s.id]));
const keyOf = (script, n) => linesOf(script)[n].id;
const rejects = (fn, pattern) => assert.throws(fn, error => error.status === 422 && pattern.test(error.message));

test('the slide keys are the ones the slides are made with: title, narration, then each line', () => {
    const script = skit(), keys = plan(script).map(s => s.key);
    assert.equal(locate(script, 'title').kind, 'title');
    assert.equal(locate(script, keys[1]).kind, 'narration');
    assert.equal(locate(script, keys[2]).kind, 'line');
    // The café scene has no narration, so it has no narration slide.
    assert.equal(locate(script, 'narr_' + script.scenes[1].id), null);
    assert.equal(locate(script, 'nope'), null);
    assert.equal(slideLabel(script, keys[2]), 'Slide 3 · Hans');
    assert.equal(slideLabel(script, keys[1]), 'Slide 2 · narration');
    assert.equal(slideLabel(script, 'title'), 'Slide 1 · title');
});

test('editing a line changes only that line, trims the text and logs readable before and after values', () => {
    const script = skit(), key = keyOf(script, 0);
    const { script: out, label, entries } = editSlide(script, key, { text: '  Hallo! Was machst du morgen?  ', stageDirection: 'lächelt', thoughtWords: 'Morgen?', thoughtPicture: 'a calendar' });
    const line = linesOf(out)[0];
    assert.equal(line.text, 'Hallo! Was machst du morgen?');
    assert.equal(line.stageDirection, 'lächelt');
    assert.equal(line.thoughtPicture, 'a calendar');
    assert.equal(label, 'Slide 3 · Hans');
    assert.deepEqual(entries, [
        { field: 'text', before: 'Hallo! Was machst du heute?', after: 'Hallo! Was machst du morgen?' },
        { field: 'stageDirection', before: 'winkt', after: 'lächelt' },
        { field: 'thoughtWords', before: 'Heute?', after: 'Morgen?' },
        { field: 'thoughtPicture', before: 'a question mark', after: 'a calendar' },
    ]);
    // The original is untouched, and the other lines keep their ids and text.
    assert.equal(linesOf(script)[0].text, 'Hallo! Was machst du heute?');
    assert.deepEqual(linesOf(out).slice(1), linesOf(script).slice(1));
});

test('a change to the same value, or only extra spaces, is no change and gives no log entries', () => {
    const script = skit(), key = keyOf(script, 0);
    const { entries, script: out } = editSlide(script, key, { text: ' Hallo! Was machst du heute? ', stageDirection: 'winkt' });
    assert.equal(entries.length, 0);
    assert.deepEqual(out, script);
});

test('clearing an optional field is logged as (empty); the spoken text and the title cannot be emptied', () => {
    const script = skit(), key = keyOf(script, 0);
    assert.deepEqual(editSlide(script, key, { thoughtWords: '' }).entries, [{ field: 'thoughtWords', before: 'Heute?', after: '(empty)' }]);
    rejects(() => editSlide(script, key, { text: '   ' }), /spoken text cannot be empty/);
    rejects(() => editSlide(script, 'title', { title: '' }), /title cannot be empty/);
});

test('length limits and value types are checked', () => {
    const script = skit(), key = keyOf(script, 0);
    rejects(() => editSlide(script, key, { text: 'x'.repeat(1001) }), /1000 characters/);
    rejects(() => editSlide(script, key, { thoughtWords: 'x'.repeat(61) }), /60 characters/);
    rejects(() => editSlide(script, key, { thoughtPicture: 'x'.repeat(201) }), /200 characters/);
    rejects(() => editSlide(script, key, { stageDirection: 'x'.repeat(301) }), /300 characters/);
    rejects(() => editSlide(script, key, { background: 'x'.repeat(301) }), /300 characters/);
    rejects(() => editSlide(script, key, { narration: 'x'.repeat(601) }), /600 characters/);
    rejects(() => editSlide(script, 'title', { title: 'x'.repeat(161) }), /160 characters/);
    rejects(() => editSlide(script, key, { text: 42 }), /must be text/);
    rejects(() => editSlide(script, key, { pose: 'lying' }), /sitting or standing/);
    assert.equal(editSlide(script, key, { text: 'x'.repeat(1000) }).entries.length, 1);
});

test('each slide offers only its own fields, and a missing or empty change is refused', () => {
    const script = skit(), narration = plan(script)[1].key, line = keyOf(script, 0);
    rejects(() => editSlide(script, 'title', { text: 'Hallo' }), /no spoken text/);
    rejects(() => editSlide(script, narration, { text: 'Hallo' }), /no spoken text/);
    rejects(() => editSlide(script, line, { title: 'Neu' }), /no title/);
    rejects(() => editSlide(script, line, { speakerId: 'x' }), /no speakerId/);
    rejects(() => editSlide(script, line, {}), /Change something/);
    rejects(() => editSlide(script, line, null), /Change something/);
    rejects(() => editSlide(script, line, ['text']), /Change something/);
    rejects(() => editSlide(script, 'line_gone', { text: 'Hallo' }), /no longer in the skit/);
});

test('the title slide changes the skit title', () => {
    const { script, entries } = editSlide(skit(), 'title', { title: 'Neu in Gainesville' });
    assert.equal(script.title, 'Neu in Gainesville');
    assert.deepEqual(entries, [{ field: 'title', before: 'Die Studentin aus Gainesville', after: 'Neu in Gainesville' }]);
});

test('background and pose change only the slide shown; the narration stays the scene\'s', () => {
    const script = skit(), key = keyOf(script, 1), other = keyOf(script, 0);
    const { script: out, entries } = editSlide(script, key, { background: 'a rainy terrace', pose: 'standing', narration: 'Es regnet.' });
    assert.equal(out.scenes[0].background, 'a sunny terrace');
    assert.equal(out.scenes[0].pose, 'sitting');
    assert.deepEqual(out.scenes[0].slideLooks, { [key]: { background: 'a rainy terrace', pose: 'standing' } });
    assert.equal(out.scenes[0].narration, 'Es regnet.');
    assert.deepEqual(entries.map(e => e.field), ['background', 'pose', 'narration']);
    assert.deepEqual(entries[1], { field: 'pose', before: 'sitting', after: 'standing' });
    // The slides: only this one has its own look; the one before it keeps the scene's.
    const slides = plan(out), mine = slides.find(s => s.key === key), before = slides.find(s => s.key === other);
    assert.deepEqual([mine.pose, mine.backdrop, mine.backdropText], ['standing', 'slide:' + key, 'a rainy terrace']);
    assert.deepEqual([before.pose, before.backdrop], ['sitting', 'scene:' + out.scenes[0].id]);
    // Setting it back to the scene's (or an empty background) drops the slide's own look.
    const back = editSlide(out, key, { background: '', pose: 'sitting' }).script;
    assert.equal(back.scenes[0].slideLooks, undefined);
});

test('apply to all slides puts the background and pose on every slide of the skit', () => {
    const script = skit(), key = keyOf(script, 1);
    const own = editSlide(script, keyOf(script, 0), { pose: 'standing' }).script;
    const { script: out, entries } = editSlide(own, key, { pose: 'standing', background: 'a park' }, { applyToAll: true });
    for (const scene of out.scenes) { assert.equal(scene.pose, 'standing'); assert.equal(scene.background, 'a park'); assert.equal(scene.slideLooks, undefined); }
    assert.ok(plan(out).filter(s => s.kind !== 'title').every(s => s.pose === 'standing' && s.backdrop.startsWith('scene:')));
    assert.deepEqual(entries.map(e => e.after), ['standing (all slides)', 'a park (all slides)']);
    // Applying this slide's own look to the rest counts as a change even though this slide stays the same.
    const again = editSlide(editSlide(script, key, { pose: 'standing' }).script, key, { pose: 'standing' }, { applyToAll: true });
    assert.deepEqual(again.entries, [{ field: 'pose', before: 'standing', after: 'standing (all slides)' }]);
    assert.equal(again.script.scenes[0].pose, 'standing');
});

test('clearing the narration removes its slide; narration can be added to a scene from one of its line slides', () => {
    const script = skit(), narration = plan(script)[1].key;
    const cleared = editSlide(script, narration, { narration: '' }).script;
    assert.equal(plan(cleared).length, plan(script).length - 1);
    assert.equal(locate(cleared, narration), null);
    const added = editSlide(script, keyOf(script, 2), { narration: 'Florian geht ins Café.' }).script;
    assert.equal(plan(added).length, plan(script).length + 1);
    assert.equal(plan(added).find(s => s.key === 'narr_' + script.scenes[1].id).text, 'Florian geht ins Café.');
});

test('who is on stage: speakers and those who react must stay, at most six, only characters of the skit', () => {
    const script = skit(), n = ids(script), key = keyOf(script, 0);
    // Florian only watches in scene 1, so he can leave; Mia can join.
    const { script: out, entries } = editSlide(script, key, { onStage: [n.Hans, n.Alice, n.Mia] });
    assert.deepEqual(out.scenes[0].onStage, [n.Hans, n.Alice, n.Mia]);
    assert.deepEqual(entries, [{ field: 'onStage', before: 'Hans, Alice, Florian', after: 'Hans, Alice, Mia' }]);
    rejects(() => editSlide(script, key, { onStage: [n.Alice, n.Florian] }), /Hans speaks in this scene/);
    // In the café Alice only watches: she can leave. Florian speaks there: he cannot.
    assert.deepEqual(editSlide(script, keyOf(script, 2), { onStage: [n.Florian] }).script.scenes[1].onStage, [n.Florian]);
    rejects(() => editSlide(script, keyOf(script, 2), { onStage: [n.Alice] }), /Florian speaks in this scene/);
    rejects(() => editSlide(script, key, { onStage: [] }), /at least one character/);
    rejects(() => editSlide(script, key, { onStage: [n.Hans, n.Alice, 'speaker_nobody'] }), /only characters of this skit/);
    rejects(() => editSlide(script, key, { onStage: [n.Hans, n.Hans, n.Alice] }), /only once/);
    rejects(() => editSlide(script, key, { onStage: 'Hans' }), /Choose who is on stage/);
});

test('the stage holds at most six characters', () => {
    const cast = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(k => ({ key: k, name: 'Name' + k, gender: 'female', look: '' }));
    const script = validateGenerated({ title: 'Viele', cast, scenes: [{ title: 'S', setting: '', background: '', pose: 'standing', onStage: ['A'], entering: [], narration: '', imageIds: [], lines: [{ speakerKey: 'A', text: 'Hallo!', stageDirection: '', thoughtPicture: '', thoughtWords: '', reactions: [] }] }] });
    const key = keyOf(script, 0), all = script.cast.map(s => s.id);
    assert.equal(editSlide(script, key, { onStage: all.slice(0, 6) }).entries.length, 1);
    rejects(() => editSlide(script, key, { onStage: all }), /At most 6/);
});

test('walk-ins: only someone on stage can walk in, and leaving the stage also ends the walk-in', () => {
    const script = skit(), n = ids(script), key = plan(script)[1].key;
    assert.deepEqual(editSlide(script, key, { entering: [n.Hans, n.Alice] }).entries, [{ field: 'entering', before: 'Alice', after: 'Hans, Alice' }]);
    rejects(() => editSlide(script, key, { entering: [n.Mia] }), /Only a character on stage can walk in/);
    // Florian walks in, then leaves the stage: his walk-in goes too, and the log says so.
    const walking = editSlide(script, key, { entering: [n.Alice, n.Florian] }).script;
    const { script: out, entries } = editSlide(walking, key, { onStage: [n.Hans, n.Alice] });
    assert.deepEqual(out.scenes[0].entering, [n.Alice]);
    assert.deepEqual(entries.map(e => e.field), ['onStage', 'entering']);
    assert.deepEqual(entries[1], { field: 'entering', before: 'Alice, Florian', after: 'Alice' });
    // Nobody walks in.
    assert.deepEqual(editSlide(script, key, { entering: [] }).entries, [{ field: 'entering', before: 'Alice', after: '(nobody)' }]);
});

test('reactions: at most three, one per character, not by the speaker, only known icons, only by someone on stage', () => {
    const script = skit(), n = ids(script), key = keyOf(script, 0);
    const { script: out, entries } = editSlide(script, key, { reactions: [{ speakerId: n.Alice, icon: 'laugh' }, { speakerId: n.Florian, icon: 'thumbsUp' }] });
    assert.deepEqual(linesOf(out)[0].reactions, [{ speakerId: n.Alice, icon: 'laugh' }, { speakerId: n.Florian, icon: 'thumbsUp' }]);
    assert.deepEqual(entries, [{ field: 'reactions', before: 'Alice: question', after: 'Alice: laugh, Florian: thumbs up' }]);
    assert.deepEqual(editSlide(script, key, { reactions: [] }).entries, [{ field: 'reactions', before: 'Alice: question', after: '(none)' }]);
    rejects(() => editSlide(script, key, { reactions: [{ speakerId: n.Hans, icon: 'heart' }] }), /own line/);
    rejects(() => editSlide(script, key, { reactions: [{ speakerId: n.Alice, icon: 'heart' }, { speakerId: n.Alice, icon: 'sad' }] }), /only one reaction/);
    rejects(() => editSlide(script, key, { reactions: [{ speakerId: n.Alice, icon: 'fire' }] }), /reaction icons/);
    rejects(() => editSlide(script, key, { reactions: [{ speakerId: n.Mia, icon: 'heart' }] }), /Mia reacts in this scene, so put them on stage first/);
    rejects(() => editSlide(script, key, { reactions: new Array(4).fill({ speakerId: n.Alice, icon: 'heart' }) }), /at most three/);
    // Mia can react once she is on stage, in the same save.
    assert.equal(editSlide(script, key, { onStage: [n.Hans, n.Alice, n.Florian, n.Mia], reactions: [{ speakerId: n.Mia, icon: 'heart' }] }).entries.length, 2);
    // Someone who reacts cannot be taken off the stage.
    rejects(() => editSlide(script, key, { onStage: [n.Hans] }), /Alice/);
});

test('edited skits still make valid slides, and reactions by someone off stage never reach a slide', () => {
    const script = skit(), n = ids(script), key = keyOf(script, 0);
    const out = editSlide(script, key, { onStage: [n.Hans, n.Alice, n.Mia], reactions: [{ speakerId: n.Mia, icon: 'idea' }], entering: [n.Mia] }).script;
    const slide = plan(out).find(s => s.key === key);
    assert.deepEqual(slide.stage, [n.Hans, n.Alice, n.Mia]);
    assert.deepEqual(slide.reactions, [{ speakerId: n.Mia, icon: 'idea' }]);
});

test('Review-draft saves are logged per line and field, comments included', () => {
    const script = skit(), lines = linesOf(script);
    const edits = lines.map(l => ({ id: l.id, text: l.text, comment: '' }));
    edits[1] = { id: lines[1].id, text: 'Ich habe eine Brezel gegessen.', comment: 'Brezel passt besser.' };
    const out = reviseScript(script, edits);
    assert.deepEqual(scriptChanges(script, out), [
        { slideKey: lines[1].id, label: 'Slide 4 · Alice', field: 'text', before: 'Ich habe Bratwurst gegessen.', after: 'Ich habe eine Brezel gegessen.' },
        { slideKey: lines[1].id, label: 'Slide 4 · Alice', field: 'comment', before: '(empty)', after: 'Brezel passt besser.' },
    ]);
    assert.deepEqual(scriptChanges(script, reviseScript(script, lines.map(l => ({ id: l.id, text: l.text, comment: '' })))), []);
});

test('every slide has its own walk-in: a line keeps its own, the scene keeps the one of its first slide', () => {
    const script = skit(), n = ids(script), slides = plan(script);
    const narration = slides[1].key, second = keyOf(script, 1), cafe = keyOf(script, 2);
    // The second line of the terrace scene: Hans walks in on that slide only.
    const { script: out, entries } = editSlide(script, second, { entering: [n.Hans] });
    assert.deepEqual(entries, [{ field: 'entering', before: '(nobody)', after: 'Hans' }]);
    assert.deepEqual(out.scenes[0].lines[1].entering, [n.Hans]);
    assert.deepEqual(out.scenes[0].entering, [n.Alice], 'the scene walk-in is untouched');
    const walks = Object.fromEntries(plan(out).map(s => [s.key, s.entering]));
    assert.deepEqual(walks[narration], [n.Alice]);
    assert.deepEqual(walks[keyOf(out, 0)], []);
    assert.deepEqual(walks[second], [n.Hans]);
    // The café scene has no narration: its first line's slide is the scene's first slide, so it keeps the scene walk-in.
    const cafeOut = editSlide(script, cafe, { entering: [n.Alice] }).script;
    assert.deepEqual(cafeOut.scenes[1].entering, [n.Alice]);
    assert.equal(cafeOut.scenes[1].lines[0].entering, undefined);
    // Taking Hans off the stage would also end his walk-in on the line, but Hans speaks, so he has to stay.
    rejects(() => editSlide(out, second, { onStage: [n.Alice, n.Florian] }), /Hans speaks in this scene/);
    // Florian walks in on the second line, then leaves the stage: his line walk-in goes too.
    const florian = editSlide(script, second, { entering: [n.Florian] }).script;
    const left = editSlide(florian, narration, { onStage: [n.Hans, n.Alice] });
    assert.deepEqual(left.script.scenes[0].lines[1].entering, []);
    // Nothing ticked on a line that never had a walk-in is no change.
    rejects(() => editSlide(script, second, {}), /Change something/);
    assert.deepEqual(editSlide(script, second, { entering: [] }).entries, []);
});

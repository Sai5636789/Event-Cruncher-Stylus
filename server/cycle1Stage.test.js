const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { validateGenerated, SKIT_SCHEMA, engineMessages, reviseScript, linesOf } = require('./cycle1Model');
const stage = require('./cycle1Stage');
const { imageJobs } = require('./cycle1Visuals');

const generated = {
    title: 'Die Studentin aus Gainesville',
    cast: [{ key: 'h', name: 'Hans', gender: 'male', look: 'short black hair, blue suit' }, { key: 'a', name: 'Alice', gender: 'female', look: 'curly hair, glasses' }, { key: 'f', name: 'Florian', gender: 'male', look: '' }],
    scenes: [{ title: 'Auf der Terrasse', setting: 'Terrasse', background: 'a sunny terrace with café tables', pose: 'sitting', onStage: ['h'], entering: ['a', 'zzz'], narration: 'Hans sitzt auf der Terrasse und wartet.', imageIds: [],
        lines: [
            { speakerKey: 'h', text: 'Hallo! Was machst du heute?', stageDirection: 'winkt', thoughtPicture: 'a red question mark', thoughtWords: 'Heute?', reactions: [{ speakerKey: 'a', icon: 'question' }, { speakerKey: 'h', icon: 'heart' }] },
            { speakerKey: 'a', text: 'Ich habe Bratwurst gegessen.', stageDirection: '', thoughtPicture: '', thoughtWords: '', reactions: [{ speakerKey: 'f', icon: 'thumbsUp' }] },
        ] }],
};

test('Engine 1 is asked for the storyboard: gender from the name, backgrounds, thought bubbles and reactions', () => {
    const cast = SKIT_SCHEMA.properties.cast.items, line = SKIT_SCHEMA.properties.scenes.items.properties.lines.items;
    assert.deepEqual(cast.properties.gender.enum, ['female', 'male']);
    assert.ok(cast.required.includes('look') && line.required.includes('thoughtPicture') && line.required.includes('reactions'));
    const system = engineMessages({ criteria: {}, vocabulary: [] }, { providerContent: '' })[0].content;
    assert.match(system, /must match the first name/);
    assert.match(system, /thought bubble/);
});

test('the storyboard fields are kept, and unusable ones are dropped instead of failing the Spin', () => {
    const script = validateGenerated(generated);
    const [hans, alice, florian] = script.cast;
    assert.equal(hans.gender, 'male'); assert.equal(alice.gender, 'female'); assert.equal(florian.look, '');
    const scene = script.scenes[0];
    assert.equal(scene.pose, 'sitting');
    assert.equal(scene.background, 'a sunny terrace with café tables');
    // Everyone who speaks or reacts is on stage; an unknown key is dropped.
    assert.deepEqual(scene.onStage, [hans.id, alice.id, florian.id]);
    assert.deepEqual(scene.entering, [alice.id]);
    // A speaker never reacts to their own line.
    assert.deepEqual(scene.lines[0].reactions, [{ speakerId: alice.id, icon: 'question' }]);
    assert.equal(scene.lines[0].thoughtWords, 'Heute?');
});

test('the slides follow the example skit: title, narration, then one slide per line', () => {
    const script = validateGenerated(generated), slides = stage.plan(script);
    assert.deepEqual(slides.map(s => s.kind), ['title', 'narration', 'line', 'line']);
    assert.equal(slides[1].entering.length, 1, 'the walk-in happens on the scene\'s first slide');
    assert.equal(slides[2].entering.length, 0);
    assert.equal(stage.spokenText(slides[0]), '');
    assert.equal(stage.spokenText(slides[1]), 'Hans sitzt auf der Terrasse und wartet.');
    const first = stage.layout(slides[2]);
    assert.ok(first.thought, 'a line with a thought picture gets a thought bubble');
    assert.equal(first.reactions.length, 1);
    assert.equal(stage.layout(slides[3]).thought, undefined, 'no picture and no words: no bubble');
    // A long line stays inside its panel.
    const long = stage.layout({ ...slides[2], text: 'Sehr gut! '.repeat(40) });
    const rows = long.panel.rows.length * long.panel.size * 1.32;
    assert.ok(rows < long.panel.h, 'the text fits the panel');
});

test('only the pictures the slides need are asked for: one avatar per character, one background per scene, one picture per thought', () => {
    const jobs = imageJobs(validateGenerated(generated));
    assert.deepEqual(jobs.map(j => j.role), ['avatar', 'avatar', 'avatar', 'background', 'prop']);
    assert.match(jobs[0].prompt, /young man/);
    assert.match(jobs[1].prompt, /young woman/);
    assert.match(jobs[1].prompt, /not a real or famous person/);
});

test('a slide with its own background gets its own picture, used on that slide only, in the slides and the PowerPoint', async () => {
    const script = validateGenerated(generated), scene = script.scenes[0], key = scene.lines[0].id;
    scene.slideLooks = { [key]: { background: 'a rainy terrace' } };
    const jobs = imageJobs(script), own = jobs.find(j => j.owner === 'slide:' + key);
    assert.match(own.prompt, /a rainy terrace/);
    assert.ok(jobs.some(j => j.owner === 'scene:' + scene.id), 'the scene keeps its picture for its other slides');
    const asked = [], art = stage.createArt(script, async owner => { asked.push(owner); return null; });
    for (const slide of stage.plan(script).filter(s => s.kind !== 'title')) await stage.slidePicture(slide, script, art);
    assert.deepEqual([...new Set(asked.filter(o => !o.startsWith('speaker:') && !o.startsWith('line:')))], ['scene:' + scene.id, 'slide:' + key]);
});

test('the PowerPoint has real text in the speech panel, a cloud for the thought and a walk-in animation', async () => {
    const script = validateGenerated(generated), work = await fs.mkdtemp(path.join(os.tmpdir(), 'stage-'));
    try {
        const target = path.join(work, 'deck.pptx'), art = stage.createArt(script, async () => null);
        assert.equal(await stage.exportPptx(script, 3, target, art), 4);
        const zip = new AdmZip(target);
        assert.equal(zip.getEntries().filter(e => e.isDirectory).length, 0, 'no folder entries');
        const narration = zip.readAsText('ppt/slides/slide2.xml'), line = zip.readAsText('ppt/slides/slide3.xml');
        assert.match(narration, /Hans sitzt auf der Terrasse und wartet\./);
        assert.match(narration, /<p:animMotion[^>]+path="M -0\.\d+ 0 L 0 0 E"/);
        assert.match(line, /Hans \(winkt\):/);
        assert.match(line, /Hallo! Was machst du heute\?/);
        assert.match(line, /prst="cloud"/);
        assert.match(line, /Heute\?/);
        assert.doesNotMatch(line, /<p:timing>/, 'no walk-in on later slides');
        assert.doesNotMatch(zip.readAsText('ppt/slides/slide1.xml'), /<a:audioFile|<p:audio/, 'no voice in the PowerPoint');
        const picture = await stage.slidePicture(stage.plan(script)[2], script, art);
        assert.equal(picture[0], 0xff, 'slide pictures are JPEG');
    } finally { await fs.rm(work, { recursive: true, force: true }); }
});

test('approving an unedited skit changes nothing, so no new version is saved; a real edit or comment still does', () => {
    const script = validateGenerated(generated);
    const same = linesOf(script).map(line => ({ id: line.id, text: line.text, comment: '' }));
    assert.deepEqual(reviseScript(script, same), script);
    const edited = reviseScript(script, same.map((row, i) => i ? row : { ...row, text: 'Hallo! Was machst du morgen?', comment: 'heute → morgen' }));
    assert.equal(linesOf(edited)[0].text, 'Hallo! Was machst du morgen?');
    assert.equal(linesOf(edited)[0].comment, 'heute → morgen');
    assert.equal(linesOf(reviseScript(edited, linesOf(edited).map(line => ({ id: line.id, text: line.text, comment: '' }))))[0].comment, '');
});

test('a new draft sends Engine 1 the draft it replaces and asks for a different one; the first Spin does not', () => {
    const settings = { criteria: {}, vocabulary: [] };
    assert.equal(engineMessages(settings, { providerContent: 'worksheets' }).length, 2);
    const messages = engineMessages(settings, { providerContent: 'worksheets' }, validateGenerated(generated));
    assert.equal(messages.length, 3);
    const ask = messages[2].content;
    assert.match(ask, /Do not repeat any line of the previous draft/);
    assert.match(ask, /Die Studentin aus Gainesville/);
    assert.match(ask, /Hans: Hallo! Was machst du heute\?/);
    assert.match(ask, /Alice: Ich habe Bratwurst gegessen\./);
});

// Editing the slides of an approved skit (the "Edit PPTX" space of step 3), and the running log of who changed what.
// Students edit the skit the slides are made from, slide by slide; the PowerPoint is then rebuilt from it. These are pure
// functions: the routes in cycle1.js save the result as a new version and write the log.
const { POSES, ICONS, MAX_ON_STAGE, linesOf } = require('./cycle1Model');
const { plan } = require('./cycle1Stage');

const LIMITS = { title: 160, text: 1000, stageDirection: 300, thoughtWords: 60, thoughtPicture: 200, narration: 600, background: 300 };
const LINE_FIELDS = ['text', 'stageDirection', 'thoughtWords', 'thoughtPicture', 'reactions'];
// Every slide has its own walk-in. The scene's first slide (its narration, or its first line when it has none) keeps it
// on the scene; every other line's slide keeps it on the line.
const walkHolder = ({ kind, scene, line }) => kind === 'narration' || (line && !scene.narration && scene.lines[0] === line) ? scene : line;
const SCENE_FIELDS = ['narration', 'background', 'pose', 'onStage', 'entering'];
const FIELDS = { title: ['title'], narration: SCENE_FIELDS, line: [...LINE_FIELDS, ...SCENE_FIELDS] };
// What each field is called in the log and on screen.
const LABELS = { title: 'title', text: 'spoken text', stageDirection: 'stage direction', thoughtWords: 'thought words', thoughtPicture: 'thought picture',
    reactions: 'reactions', narration: 'narration', background: 'background', pose: 'sitting or standing', onStage: 'on stage', entering: 'walks in', comment: 'comment' };
const ICON_NAMES = { heart: 'heart', question: 'question', thumbsUp: 'thumbs up', exclamation: 'exclamation', laugh: 'laugh', sad: 'sad', idea: 'idea', sleepy: 'sleepy' };
const fail = message => { const error = new Error(message); error.status = 422; throw error; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The slide a key names, as cycle1Stage.plan makes them: the title slide, a scene's narration slide, or a line's slide.
function locate(script, key) {
    if (key === 'title') return { kind: 'title' };
    for (const scene of script.scenes) {
        if (key === 'narr_' + scene.id && scene.narration) return { kind: 'narration', scene };
        const line = scene.lines.find(l => l.id === key);
        if (line) return { kind: 'line', scene, line };
    }
    return null;
}
// "Slide 7 · Alice", for the log: the number is the slide's place in the deck when it was changed.
function slideLabel(script, key) {
    const slides = plan(script), index = slides.findIndex(s => s.key === key), slide = slides[index];
    if (!slide) return 'Slide';
    return `Slide ${index + 1} · ${slide.kind === 'title' ? 'title' : slide.kind === 'narration' ? 'narration' : slide.name}`;
}
function describe(script, field, value) {
    const names = new Map(script.cast.map(s => [s.id, s.name]));
    if (field === 'onStage' || field === 'entering') return value.length ? value.map(id => names.get(id) || '?').join(', ') : '(nobody)';
    if (field === 'reactions') return value.length ? value.map(r => `${names.get(r.speakerId) || '?'}: ${ICON_NAMES[r.icon] || r.icon}`).join(', ') : '(none)';
    return value === '' ? '(empty)' : String(value);
}
function textValue(field, value, required) {
    if (typeof value !== 'string') fail(`The ${LABELS[field]} must be text.`);
    const trimmed = value.trim();
    if (required && !trimmed) fail(`The ${LABELS[field]} cannot be empty.`);
    if (trimmed.length > LIMITS[field]) fail(`Keep the ${LABELS[field]} to ${LIMITS[field]} characters.`);
    return trimmed;
}
function castList(script, field, value) {
    if (!Array.isArray(value) || value.some(id => typeof id !== 'string')) fail(`Choose who is ${field === 'onStage' ? 'on stage' : 'walking in'}.`);
    const ids = new Set(script.cast.map(s => s.id));
    if (value.some(id => !ids.has(id))) fail('Choose only characters of this skit.');
    if (new Set(value).size !== value.length) fail('Choose each character only once.');
    return value;
}

/**
 * Applies a student's changes to one slide. `changes` maps field names to new values; only fields that slide has may be
 * given. Returns the new script, the label of the slide, and one entry per field that really changed, with readable
 * before and after values for the log. Nothing changed gives no entries (and the caller saves no version).
 */
// A slide's own background and pose (scene.slideLooks, by slide key), or the scene's when it has none.
const lookOf = (scene, key) => ({ background: scene.slideLooks?.[key]?.background || scene.background || '', pose: scene.slideLooks?.[key]?.pose || scene.pose || 'standing' });
// The background and pose of every slide, to tell whether "apply to all slides" changed anything.
const allLooks = script => script.scenes.map(scene => [scene.background || '', scene.pose || 'standing', scene.slideLooks || {}]);
// Sets a background or pose. On this slide only (the default), it is kept on the slide, and dropped again when it is the
// scene's own. With applyToAll, every scene of the skit gets it, and no slide keeps its own.
function setLook(script, scene, key, field, value, applyToAll) {
    if (applyToAll) {
        for (const each of script.scenes) {
            each[field] = value;
            for (const [k, look] of Object.entries(each.slideLooks || {})) { delete look[field]; if (!Object.keys(look).length) delete each.slideLooks[k]; }
            if (each.slideLooks && !Object.keys(each.slideLooks).length) delete each.slideLooks;
        }
        return;
    }
    const looks = scene.slideLooks || {}, look = { ...(looks[key] || {}) };
    // An empty background on one slide means the scene's again.
    if (!value || value === (field === 'pose' ? scene.pose || 'standing' : scene.background || '')) delete look[field]; else look[field] = value;
    if (Object.keys(look).length) looks[key] = look; else delete looks[key];
    if (Object.keys(looks).length) scene.slideLooks = looks; else delete scene.slideLooks;
}

function editSlide(script, key, changes, { applyToAll = false } = {}) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) fail('Change something on the slide first.');
    const result = structuredClone(script), found = locate(result, key);
    if (!found) fail('This slide is no longer in the skit. Reopen the PowerPoint.');
    const allowed = FIELDS[found.kind];
    for (const field of Object.keys(changes)) if (!allowed.includes(field)) fail(`This slide has no ${LABELS[field] || field} to change.`);
    const before = structuredClone(found.kind === 'title' ? { title: script.title } : { ...(found.line || {}), ...found.scene, ...lookOf(found.scene, key), entering: walkHolder(found).entering || [] });
    const looksBefore = allLooks(result);
    const { scene, line } = found, holder = found.kind === 'title' ? null : walkHolder(found);
    for (const [field, value] of Object.entries(changes)) {
        if (field === 'title') result.title = textValue(field, value, true);
        else if (field === 'text') line.text = textValue(field, value, true);
        else if (['stageDirection', 'thoughtWords', 'thoughtPicture'].includes(field)) line[field] = textValue(field, value, false);
        else if (field === 'narration') scene.narration = textValue(field, value, false);
        else if (field === 'background') setLook(result, scene, key, field, textValue(field, value, false), applyToAll);
        else if (field === 'pose') { if (!POSES.includes(value)) fail('Choose sitting or standing.'); setLook(result, scene, key, field, value, applyToAll); }
        else if (field === 'onStage') scene.onStage = castList(result, field, value);
        else if (field === 'entering') holder.entering = castList(result, field, value);
        else if (field === 'reactions') {
            if (!Array.isArray(value) || value.length > 3) fail('Give at most three reactions on one slide.');
            const ids = new Set(result.cast.map(s => s.id)), seen = new Set();
            line.reactions = value.map(r => {
                if (!r || typeof r !== 'object' || !ids.has(r.speakerId) || !ICONS.includes(r.icon)) fail('Choose a character and one of the reaction icons.');
                if (r.speakerId === line.speakerId) fail('The speaker cannot react to their own line.');
                if (seen.has(r.speakerId)) fail('Give each character only one reaction on a slide.');
                seen.add(r.speakerId); return { speakerId: r.speakerId, icon: r.icon };
            });
        }
    }
    if (scene) {
        // Everyone who speaks or reacts in the scene must stay on its stage, and the stage holds at most six.
        const names = new Map(result.cast.map(s => [s.id, s.name]));
        if (!scene.onStage.length) fail('Keep at least one character on stage.');
        if (scene.onStage.length > MAX_ON_STAGE) fail(`At most ${MAX_ON_STAGE} characters fit on the stage.`);
        for (const l of scene.lines) {
            if (!scene.onStage.includes(l.speakerId)) fail(`${names.get(l.speakerId)} speaks in this scene, so they stay on stage.`);
            for (const r of l.reactions || []) if (!scene.onStage.includes(r.speakerId)) fail(`${names.get(r.speakerId)} reacts in this scene, so put them on stage first.`);
        }
        // Only someone on stage can walk in. Taking a character off stage also takes them out of the walk-in.
        if ('entering' in changes && holder.entering.some(id => !scene.onStage.includes(id))) fail('Only a character on stage can walk in.');
        for (const owner of [scene, ...scene.lines]) if (owner.entering) owner.entering = owner.entering.filter(id => scene.onStage.includes(id));
        if (holder.entering && !holder.entering.length && holder !== scene && !(before.entering || []).length) delete holder.entering;
    }
    const after = found.kind === 'title' ? { title: result.title } : { ...(line || {}), ...scene, ...lookOf(scene, key), entering: holder.entering || [] };
    const fields = [...new Set([...Object.keys(changes), ...(scene && !same(before.entering, after.entering) ? ['entering'] : [])])];
    // With "apply to all slides", a look counts as changed when any slide's changed, even if this one's did not.
    const look = field => applyToAll && (field === 'background' || field === 'pose');
    const changed = field => !same(before[field], after[field]) || (look(field) && !same(looksBefore, allLooks(result)));
    const entries = fields.filter(changed).map(field => ({ field, before: describe(script, field, before[field]), after: describe(result, field, after[field]) + (look(field) ? ' (all slides)' : '') }));
    return { script: result, label: slideLabel(script, key), entries };
}

// The log entries for a Review-draft save: each line whose spoken text or comment changed.
function scriptChanges(before, after) {
    const old = new Map(linesOf(before).map(l => [l.id, l])), entries = [];
    for (const line of linesOf(after)) {
        const was = old.get(line.id); if (!was) continue;
        for (const field of ['text', 'comment']) {
            const a = was[field] || '', b = line[field] || '';
            if (a !== b) entries.push({ slideKey: line.id, label: slideLabel(after, line.id), field, before: describe(after, field, a), after: describe(after, field, b) });
        }
    }
    return entries;
}

module.exports = { editSlide, scriptChanges, slideLabel, locate, walkHolder, LABELS, FIELDS };

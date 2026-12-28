// Rule ON: a student's entries, each tagged with the question it answers and how it stands against the sources.
// Plain code: the same entries and settings always give the same counts. The AI (Engine 2) only proposes tags.
//   q        one of the 32 question ids (see questions.js), or null when the entry answers none of them
//   verdict  S supported by the sources · P one side of a contested question · X conflicts with an agreed fact · U nothing to check
//            (levels 2 and 3 add more question ids; an assignment's level decides which are allowed)
const { questions, levelOf, LEVELS } = require('./questions');
const { place, spinCounts, ROOMS } = require('./index');
const { massWeights } = require('./weights');

const BY_LEVEL = new Map(LEVELS.map(level => [level, questions(level)]));
const LEVEL_IDS = new Map(LEVELS.map(level => [level, new Set(BY_LEVEL.get(level).map(q => q.id))]));
const QUESTIONS = BY_LEVEL.get(1);
const questionsFor = level => BY_LEVEL.get(LEVELS.includes(level) ? level : 1);
const BY_ID = new Map(BY_LEVEL.get(3).map(q => [q.id, q]));
const TAGS = ['S', 'P', 'X', 'U'];
const TAG_LABEL = { S: 'Supported by the sources', P: 'One side of a contested question', X: 'Conflicts with an agreed fact', U: 'Nothing to check' };
const ROOM_NAME = new Map(ROOMS.map(room => [room.id, room.name]));
const cap = face => face[0].toUpperCase() + face.slice(1);

// Which verdicts make sense for a question: a contested question can only have a side (P); a fit-together question can only be supported (S).
function allowed(q) {
    const kind = q ? BY_ID.get(q)?.kind : null;
    if (kind === 'contradiction') return ['P', 'X', 'U'];
    if (kind === 'complementarity') return ['S', 'X', 'U'];
    return ['X', 'U'];
}
const validTag = (q, verdict, level = 1) => (q === null || LEVEL_IDS.get(LEVELS.includes(level) ? level : 1).has(q)) && TAGS.includes(verdict) && allowed(q).includes(verdict);

// weightOf: the mass weight of a question id (see weights.js); without it every entry weighs 1.
function toRuleEntries(list, weightOf = () => 1) {
    const out = {};
    for (const entry of list) {
        const question = entry.q ? BY_ID.get(entry.q) : null;
        out[entry.id] = {
            id: entry.id, verdict: entry.verdict,
            C: question ? (question.kind === 'contradiction' ? 'vertex' : 'edge') : null,
            addr: question ? question.faces.map(cap) : null, lead: question ? cap(question.lead || question.faces[0]) : null,
            ...(question?.lead ? { pair: true } : {}), ...(question ? { key: question.id } : {}),
            weight: weightOf(question?.kind === 'contradiction' ? question.id : null),
        };
    }
    return out;
}

/**
 * entries: [{ id, text, q, verdict, proposal?: { q, verdict, reason }, settled? }]
 * settings: the assignment's spin settings; corpusAnswers: the instructor's corpus map ({} when none)
 * The spin uses the student's own tags. Where Engine 2 proposed something different and the student has not settled it, it is listed as a disagreement.
 */
function analyse(entries, settings, corpusAnswers = {}) {
    const level = levelOf(settings), weights = massWeights(level, settings.weights || 'off');
    const rule = toRuleEntries(entries.filter(e => !e.q || LEVEL_IDS.get(level).has(e.q)), weights.weightOf);   // tags from a higher level do not count
    const counts = spinCounts(rule, { oneSidedWeight: settings.oneSidedMass, bothSidesWeight: settings.bothSidesMass, position: settings.massCount === 'position' });
    const rooms = place(rule);
    const gaps = counts.oneSidedKeys.map(id => ({ question: id, text: BY_ID.get(id)?.text || id, message: 'Only one side of this contested question is shown.' }));
    const disagreements = entries.filter(e => e.proposal && !e.settled && (e.proposal.q !== e.q || e.proposal.verdict !== e.verdict)).map(e => e.id);
    const mapNotes = Object.keys(corpusAnswers).length ? entries.filter(e => e.q && corpusAnswers[e.q] && !corpusAnswers[e.q].found).map(e => ({
        id: e.id, message: 'The instructor’s corpus map does not list this question as found in the sources.' })) : [];
    // What each entry does to the spin, in plain terms: link, knock (conflict), both sides (mass by setting), one side (a gap), or nothing.
    const sideKeys = new Map(), linkSeen = new Set();
    for (const e of entries) if (e.verdict === 'P' && e.q) sideKeys.set(e.q, (sideKeys.get(e.q) || 0) + 1);
    const effectOf = e => {
        if (e.q && !LEVEL_IDS.get(level).has(e.q)) return 'none';
        if (e.verdict === 'X') return 'knock';
        if (e.verdict === 'S' && e.q) { if (linkSeen.has(e.q)) return 'repeat'; linkSeen.add(e.q); return 'link'; }
        if (e.verdict === 'P' && e.q) return sideKeys.get(e.q) >= 2 ? 'both-sides' : 'one-side';
        return 'none';
    };
    const rows = entries.map(e => ({ ...e, room: ROOM_NAME.get(rooms[e.id]) || null, effect: effectOf(e),
        corpus: e.q && corpusAnswers[e.q] ? { found: !!corpusAnswers[e.q].found, evidence: corpusAnswers[e.q].evidence || '', sources: corpusAnswers[e.q].sources || [] } : null }));
    return {
        entries: rows,
        level, weights: { mode: settings.weights || 'off', factor: weights.factor }, massCount: settings.massCount || 'equal',
        counts: { links: counts.links, mass: Math.round(counts.mass * 1000) / 1000, knocks: counts.conflicts.length, conflicts: counts.conflicts.length, twoSided: counts.twoSided.length, oneSided: counts.oneSided.length },
        gaps, disagreements, mapNotes,
    };
}

module.exports = { QUESTIONS, questionsFor, TAGS, TAG_LABEL, allowed, validTag, toRuleEntries, analyse };

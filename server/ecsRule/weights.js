// Golden-ratio weights for the contradiction (mass) questions of levels 2 and 3, from level2_3_tests/ (19 Dec 2026).
// Only mass is weighted; links (impetus) always count 1. All values are uncalibrated and an option, not a decision.
//   off     every question counts 1 (the default, and the only mode at level 1 that changes nothing)
//   golden  cube questions 1, dodecahedron questions φ² = 2.618, icosahedron questions φ = 1.618
//   shared  "Option A": the golden proportions, scaled so the total pull of a level equals its number of contradiction questions
const { questions } = require('./questions');
const { WEIGHT_MODES: MODES } = require('./settings');

const PHI = (1 + Math.sqrt(5)) / 2;
const GOLDEN = Object.freeze({ cube: 1, dodecahedron: PHI * PHI, icosahedron: PHI });

// weightOf(questionId) for one level and mode. A conflict tagged to no question, or to a complementarity question, weighs like a cube question.
function massWeights(level = 1, mode = 'off') {
    const mass = questions(level).filter(q => q.kind === 'contradiction');
    const raw = new Map(mass.map(q => [q.id, mode === 'off' ? 1 : GOLDEN[q.solid]]));
    const total = [...raw.values()].reduce((sum, w) => sum + w, 0);
    const factor = mode === 'shared' ? mass.length / total : 1;
    const weightOf = id => (raw.has(id) ? raw.get(id) : 1) * factor;
    return { weightOf, factor, total: total * factor, questions: mass.length };
}

// A student who answers every question of a level: all mass questions carried, all link questions answered.
// optionB is the spin factor that gives this student the level-1 balance (R = 2.31) at the level: "Option B" of the tuning script.
const { balance } = require('./index');
function completeStudent(level = 1, mode = 'off') {
    const list = questions(level), w = massWeights(level, mode);
    const links = list.filter(q => q.kind === 'complementarity').length;
    const R = balance(w.total, links), base = balance(14, 18);
    return { mass: w.total, links, R, optionB: Math.sqrt(base / R) };
}

module.exports = { PHI, GOLDEN, MODES, massWeights, completeStudent };

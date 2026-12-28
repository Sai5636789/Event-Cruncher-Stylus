// Manager settings for one assignment, and how the Rule OFF verdicts are counted into mass and links.
// The numbers are the working defaults from the overview: untested, settable, not decisions.
const SPIN_DEFAULTS = Object.freeze({
    spinFactor: 1.0,     // multiplies the spin; R grows with its square
    tipAngle: 45,        // degrees of lean at which the ECS tips over
    knockSize: 0.08,     // size of the knock for each mistake
    showMeter: true,     // show the top and the numbers to students
    speed: 2,            // playback speed of the top (display only: same physics, shown faster or slower)
    partialAsMass: 0.5,  // strictness: how much of a "partly done" item counts as a problem (0 lenient .. 1 strict)
    bothSidesMass: 0,    // Rule ON: mass added by a contested question shown on BOTH sides (0 = neutral; 1 = the old Hastings count)
    oneSidedMass: 0,     // Rule ON: mass added by a contested question shown on ONE side only (always a gap in the log; mass is optional)
    level: 1,            // Rule ON: question level. 1 = cube (32 questions), 2 = + dodecahedron (52), 3 = + icosahedron (64)
    weights: 'off',      // Rule ON: mass weights by solid. off · golden (dodecahedron φ², icosahedron φ) · shared (golden, scaled to the question count)
    massCount: 'equal',  // Rule ON: equal (every room counts the same) · position (a contradiction counts by its distance from the Who/What axis)
});
const WEIGHT_MODES = ['off', 'golden', 'shared'];
const MASS_COUNTS = ['equal', 'position'];
const RULES = ['off', 'on'];
const RANGES = { spinFactor: [0.5, 2], tipAngle: [30, 60], knockSize: [0.02, 0.2], partialAsMass: [0, 1], speed: [0.5, 4], bothSidesMass: [0, 1], oneSidedMass: [0, 1], level: [1, 3] };

// Returns a clean settings object, or null when anything is outside its range or unknown.
function normalizeSpinSettings(value) {
    if (value === undefined || value === null) return { ...SPIN_DEFAULTS };
    if (typeof value !== 'object' || Array.isArray(value)) return null;
    if (Object.keys(value).some(key => !(key in SPIN_DEFAULTS))) return null;
    const out = { ...SPIN_DEFAULTS, ...value };
    for (const [key, [lo, hi]] of Object.entries(RANGES)) {
        if (typeof out[key] !== 'number' || !Number.isFinite(out[key]) || out[key] < lo || out[key] > hi) return null;
    }
    if (typeof out.showMeter !== 'boolean' || !Number.isInteger(out.level) || !WEIGHT_MODES.includes(out.weights) || !MASS_COUNTS.includes(out.massCount)) return null;
    return out;
}

// What each worksheet face must contain (the MEM worksheet, matching the Canvas instructions): how many of each kind of item.
// 0 means no requirement. Counted by plain code: text = paragraphs, sources = distinct web links, images and video = attachments.
const FACES = ['who', 'what', 'when', 'where', 'why', 'how'];
const REQUIREMENT_KINDS = ['text', 'sources', 'images', 'video'];
const MAX_REQUIRED = 20;
const emptyRequirements = () => Object.fromEntries(FACES.map(face => [face, Object.fromEntries(REQUIREMENT_KINDS.map(kind => [kind, 0]))]));
// A clean requirements object, or null when anything is unknown, not a whole number, or outside 0..20.
function normalizeRequirements(value) {
    const out = emptyRequirements();
    if (value === undefined || value === null) return out;
    if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(face => !FACES.includes(face))) return null;
    for (const [face, row] of Object.entries(value)) {
        if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).some(kind => !REQUIREMENT_KINDS.includes(kind))) return null;
        for (const [kind, count] of Object.entries(row)) {
            if (!Number.isInteger(count) || count < 0 || count > MAX_REQUIRED) return null;
            out[face][kind] = count;
        }
    }
    return out;
}
// What the instructor may not change under students' feet: the rule, the scoring numbers and the requirements.
// (Name, whether the top is shown and how fast it plays are display only.)
const DISPLAY_ONLY = ['showMeter', 'speed'];
const SCORING_KEYS = Object.keys(SPIN_DEFAULTS).filter(key => !DISPLAY_ONLY.includes(key));
const scoringOf = ({ rule, settings, requirements }) => JSON.stringify({ rule, settings: Object.fromEntries(SCORING_KEYS.map(key => [key, settings[key]])), requirements });

const VERDICTS = ['done', 'partial', 'missing', 'wrong'];
/**
 * Rule OFF: the nod is a simple count of items not done or not done well.
 *   done    -> a link (impetus)
 *   missing -> mass (pull)
 *   wrong   -> mass, and a knock (a conflict with the instructor's material)
 *   partial -> split between the two by the strictness setting
 */
function countVerdicts(verdicts, { partialAsMass = SPIN_DEFAULTS.partialAsMass } = {}) {
    const n = name => verdicts.filter(v => v === name).length;
    const done = n('done'), partial = n('partial'), missing = n('missing'), wrong = n('wrong');
    return {
        done, partial, missing, wrong,
        links: done + (1 - partialAsMass) * partial,
        mass: missing + wrong + partialAsMass * partial,
        knocks: wrong,
    };
}

module.exports = { SPIN_DEFAULTS, WEIGHT_MODES, RULES, FACES, REQUIREMENT_KINDS, emptyRequirements, normalizeRequirements, scoringOf, VERDICTS, normalizeSpinSettings, countVerdicts, MASS_COUNTS };

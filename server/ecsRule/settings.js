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
    wobbleSensitivity: 3, // Rule OFF: how strongly each empty room and wrong fact makes the top wobble, 1 gentle .. 5 strong (3 = as before). Never changes when it falls
    severity: 3,         // Rule OFF: strictness of the 36-room rule (scube36), 1 very forgiving .. 5 very strict: how many wrong facts and how much lopsidedness stop the top
    massCount: 'equal',  // Rule ON: equal (every room counts the same) · position (a contradiction counts by its distance from the Who/What axis)
    // Student outputs: what students in this course can make. Display only (they never lock the assignment).
    outputPptx: true,    // the PowerPoint of the approved skit (and the PowerPoint window, where its slides are edited)
    outputMp4: false,    // the MP4 video of the skit; needs the PowerPoint, so it is off whenever outputPptx is off
    outputReport: true,  // the Engine 2 result and its downloadable report (the check itself always runs: it feeds the top)
    reportDetail: 'full', // Report Part 1: off (no findings; same as outputReport false) · hints (which points to look at, no explanation) · full (specific mistakes)
    outputRecording: true, // "Record your lines": students record their own voice for each line of the approved skit
    outputMp4AllRecorded: false, // the MP4 with the students' recordings needs every line recorded (off: they are only warned)
    // What kind of simulation the course makes (Under the Hood → Simulation type). Display only, like the student outputs.
    simulationType: 2,
});
// The simulation types. Only those marked ready can be chosen; the others show "Under Construction".
//   1 Narrative with Visualizations: a written narrative with pictures (Word and PDF), a sound file if the course asks for it
//   2 PowerPoint and PPT-based MP4: the skit, its editable PowerPoint and the MP4 with the students' voices
const SIMULATION_TYPES = Object.freeze([
    { id: 1, name: 'Narrative with Visualizations', ready: true },
    { id: 2, name: 'PowerPoint and PPT-based MP4', ready: true },
    { id: 3, name: 'Screen Audio-Visual', ready: false },
    { id: 4, name: 'Immersive Audio-Visual', ready: false },
]);
const TYPE_IDS = SIMULATION_TYPES.filter(type => type.ready).map(type => type.id);
const OUTPUT_KEYS = ['outputPptx', 'outputMp4', 'outputReport', 'outputRecording', 'outputMp4AllRecorded'];
const REPORT_DETAILS = ['off', 'hints', 'full'];
// Report Part 1 of a course's settings. Settings saved before reportDetail existed: their outputReport switch decides.
const reportDetailOf = settings => (settings?.outputReport === false ? 'off' : REPORT_DETAILS.includes(settings?.reportDetail) ? settings.reportDetail : 'full');
const WEIGHT_MODES = ['off', 'golden', 'shared'];
const MASS_COUNTS = ['equal', 'position'];
const RULES = ['off', 'on'];
const RANGES = { spinFactor: [0.5, 2], tipAngle: [30, 60], knockSize: [0.02, 0.2], partialAsMass: [0, 1], speed: [0.5, 4], bothSidesMass: [0, 1], oneSidedMass: [0, 1], level: [1, 3], severity: [1, 5], wobbleSensitivity: [1, 5] };

// Returns a clean settings object, or null when anything is outside its range or unknown.
function normalizeSpinSettings(value) {
    if (value === undefined || value === null) return { ...SPIN_DEFAULTS };
    if (typeof value !== 'object' || Array.isArray(value)) return null;
    if (Object.keys(value).some(key => !(key in SPIN_DEFAULTS))) return null;
    const out = { ...SPIN_DEFAULTS, ...value };
    for (const [key, [lo, hi]] of Object.entries(RANGES)) {
        if (typeof out[key] !== 'number' || !Number.isFinite(out[key]) || out[key] < lo || out[key] > hi) return null;
    }
    if (typeof out.showMeter !== 'boolean' || !Number.isInteger(out.level) || !Number.isInteger(out.severity) || !Number.isInteger(out.wobbleSensitivity) || !WEIGHT_MODES.includes(out.weights) || !MASS_COUNTS.includes(out.massCount)) return null;
    if (OUTPUT_KEYS.some(key => typeof out[key] !== 'boolean')) return null;
    // Report Part 1 and the older report switch say the same thing. The admin page sends both, always agreeing.
    // When they disagree (a client that changes only the switch, on top of saved settings), the switch decides on or off
    // and Part 1 keeps its level when it is on: switching the report on again from 'off' gives the full report.
    if (!REPORT_DETAILS.includes(out.reportDetail)) return null;
    if ('outputReport' in value && out.outputReport !== (out.reportDetail !== 'off')) out.reportDetail = out.outputReport ? 'full' : 'off';
    else if (!('outputReport' in value)) out.outputReport = out.reportDetail !== 'off';
    if (!TYPE_IDS.includes(out.simulationType)) return null;
    if (!out.outputPptx) out.outputMp4 = false;
    if (!out.outputMp4 || !out.outputRecording) out.outputMp4AllRecorded = false;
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
// (Name, whether the top is shown, how fast it plays and the student outputs are display only.)
const DISPLAY_ONLY = ['showMeter', 'speed', 'simulationType', 'reportDetail', ...OUTPUT_KEYS];
const typeOf = settings => (TYPE_IDS.includes(settings?.simulationType) ? settings.simulationType : SPIN_DEFAULTS.simulationType);
// The student outputs of a course's settings, as { type, pptx, mp4, report, recording, allRecorded }.
// The PowerPoint and the MP4 belong to type 2: a narrative course (type 1) has neither, whatever their switches say.
const outputsOf = (settings = SPIN_DEFAULTS) => {
    const value = key => (typeof settings?.[key] === 'boolean' ? settings[key] : SPIN_DEFAULTS[key]);
    const type = typeOf(settings);
    const pptx = type === 2 && value('outputPptx');
    const mp4 = pptx && value('outputMp4'), recording = value('outputRecording');
    return { type, pptx, mp4, report: value('outputReport'), reportDetail: reportDetailOf(settings), recording, allRecorded: mp4 && recording && value('outputMp4AllRecorded') };
};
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

module.exports = { DISPLAY_ONLY, OUTPUT_KEYS, REPORT_DETAILS, reportDetailOf, outputsOf, SIMULATION_TYPES, TYPE_IDS, typeOf, SPIN_DEFAULTS, WEIGHT_MODES, RULES, FACES, REQUIREMENT_KINDS, emptyRequirements, normalizeRequirements, scoringOf, VERDICTS, normalizeSpinSettings, countVerdicts, MASS_COUNTS };

// Will Hasty's 36-room ECS rule (scube36/scube36.py, trial of 28 Dec 2026), used for Rule OFF courses.
// It is run through judge() in scube36/spin_physics.py (trial of 30 Dec 2026), which adds the instructor's wobble dial
// (wobble_sensitivity 1-5) and otherwise is the same rule: calling apply_rule() directly would ignore the dial without an error.
// Will's Python files are kept exactly as he wrote them, so he can replace them; this file only runs them and maps our data to their input.
//
// Rooms: every face has six rooms: pure, its four neighbours, and inverse (36 in all). An instructor criterion sits in one room
// ("place"; pure unless the instructor chose another). Option A: a room with no criterion counts as "answer weight placed here",
// so it is full and only the rooms the instructor asked about can be empty. A face without criteria keeps its one answer item, pure.
const { spawn } = require('node:child_process');
const path = require('node:path');

const DIR = path.join(__dirname, 'scube36');
const FACE_NAMES = { who: 'Who', what: 'What', when: 'When', where: 'Where', why: 'Why', how: 'How' };
const OPPOSITE = { who: 'what', what: 'who', where: 'when', when: 'where', how: 'why', why: 'how' };
const FACES = Object.keys(FACE_NAMES);
const SEVERITIES = [1, 2, 3, 4, 5];
// The rooms of one face, as stored on a criterion: pure, inverse, or one of its four neighbours (lowercase face word).
const placesOf = face => ['pure', ...FACES.filter(other => other !== face && other !== OPPOSITE[face]), 'inverse'];
const validPlace = (face, place) => placesOf(face).includes(place);
const roomName = (face, place) => `${FACE_NAMES[face]}/${place === 'pure' || place === 'inverse' ? place : FACE_NAMES[place]}`;

const SCRIPT = [
    'import sys, json',
    'sys.dont_write_bytecode = True',
    'sys.path.insert(0, sys.argv[1])',
    'import spin_physics',
    'data = json.load(sys.stdin)',
    'try:',
    '    out = spin_physics.judge(data["entries"], data.get("settings"))',
    'except ValueError as error:',
    '    out = {"error": str(error)}',
    'print(json.dumps(out))',
].join('\n');

const MAX_RUNNING = 8, TIMEOUT_MS = 5000, CACHE_SIZE = 500;
let running = 0;
const waiting = [];
const cache = new Map();

function slot() {
    if (running < MAX_RUNNING) { running++; return Promise.resolve(); }
    return new Promise(resolve => waiting.push(resolve));
}
function release() {
    const next = waiting.shift();
    if (next) next(); else running--;
}

function fail(message, status = 503) { const error = new Error(message); error.status = status; return error; }

// Runs the rule on { entries, settings }. Resolves with its output; rejects with status 422 when the rule refuses the input.
async function runRule(input, { python = process.env.ECS_PYTHON || 'python3' } = {}) {
    const key = JSON.stringify(input);
    if (cache.has(key)) { const hit = cache.get(key); cache.delete(key); cache.set(key, hit); return hit; }
    await slot();
    try {
        const out = await new Promise((resolve, reject) => {
            const child = spawn(python, ['-I', '-c', SCRIPT, DIR], { stdio: ['pipe', 'pipe', 'pipe'], timeout: TIMEOUT_MS, killSignal: 'SIGKILL' });
            let stdout = '', stderr = '';
            child.stdout.on('data', chunk => { stdout += chunk; });
            child.stderr.on('data', chunk => { stderr += chunk; });
            child.on('error', () => reject(fail('The ECS rule could not be run on the server.')));
            child.on('close', code => {
                if (code !== 0) { console.error('ECS rule:', code, stderr.slice(-300)); return reject(fail('The ECS rule could not be run on the server.')); }
                try { resolve(JSON.parse(stdout)); } catch { reject(fail('The ECS rule gave no answer.')); }
            });
            child.stdin.end(key);
        });
        if (out.error) throw fail(`The ECS rule refused the settings: ${out.error}`, 422);
        cache.set(key, out);
        if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
        return out;
    } finally { release(); }
}

// What a judged item means to the rule. Will's judging instructions count an answer when it addresses the question of its room,
// so done, partly and wrong are answered and only missing is not (a room is all or nothing: one missing question leaves it empty).
// A wrong item always carries at least one wrong fact.
function entryOf(row) {
    const wrong = row.verdict === 'wrong' ? Math.max(1, Number.isInteger(row.wrongFacts) ? row.wrongFacts : 1) : 0;
    return { face: FACE_NAMES[row.face], place: roomName(row.face, row.place || 'pure').split('/')[1], answered: row.verdict === 'missing' ? 0 : 1, wrong_facts: wrong };
}

// The rule's input for a set of judged items (each { face, place, verdict, wrongFacts }), a severity 1..5 (when it stops)
// and a wobble sensitivity 1..5 (how strongly each empty room and wrong fact shows; 3 is the rule as it was).
function ruleInput(rows, severity = 3, wobble = 3) {
    const counts = {};
    for (const row of rows) { const room = roomName(row.face, row.place || 'pure'); counts[room] = (counts[room] || 0) + 1; }
    const items = {}, placed = {};
    for (const face of FACES) for (const place of placesOf(face)) {
        const room = roomName(face, place);
        if (counts[room]) items[room] = counts[room];
        else { items[room] = 1; placed[room] = 1; }          // Option A: answer weight placed here
    }
    return { entries: rows.map(entryOf), settings: { items_per_place: items, weight_placed: placed, severity: SEVERITIES.includes(severity) ? severity : 3,
        wobble_sensitivity: SEVERITIES.includes(wobble) ? wobble : 3 } };
}

// The top for a set of judged items: the rule's output, with the input rooms translated back for the app.
async function topFor(rows, severity, wobble, options) {
    return runRule(ruleInput(rows, severity, wobble), options);
}

// The part of the rule's report a student may see, by the instructor's Report Part 1 setting.
//   full  — everything; hints — only where to look (empty rooms and which way it leans); off — nothing.
function reportFor(top, detail) {
    if (!top) return top;
    if (detail === 'full') return top;
    const { report, still_empty: _empty, ...rest } = top;
    if (detail === 'off') return rest;
    return { ...rest, report: { stopped: report?.stopped, heavier_toward: report?.heavier_toward || [], places_still_empty: report?.places_still_empty || [] } };
}

module.exports = { runRule, ruleInput, topFor, reportFor, entryOf, placesOf, validPlace, roomName, FACE_NAMES, OPPOSITE, SEVERITIES, DIR };

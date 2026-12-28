// The questions of the rule, derived from the geometry (not typed in by hand). Checked against qrule.py (19 Dec 2026).
// Level 1 (tetrahedron, cube, octahedron): 32 questions
//   contradiction (mass): the 6 single faces, and the 8 corners of the cube (one face from each opposite pair)
//   complementarity (impetus): the 6 single faces, and the 12 pairs of adjacent faces (not opposite)
// Level 2 adds the dodecahedron: 12 directed-pair contradictions (one face leads, an adjacent one follows) and the 8 corners as
//   complementarity questions: 26 + 26 = 52.
// Level 3 adds the icosahedron: the other 12 directed pairs (the opposite direction of turn): 38 + 26 = 64.
// The wording is a first draft: the overview lists wording of the corner and directed-pair questions as still open.
const FACES = ['who', 'what', 'when', 'where', 'why', 'how'];
const OPPOSITE = [['who', 'what'], ['where', 'when'], ['how', 'why']];
const NOUN = { who: 'who took part', what: 'what happened', when: 'when it happened', where: 'where it happened', why: 'why it happened', how: 'how it happened' };
const label = face => face[0].toUpperCase() + face.slice(1);
const join = faces => [...faces].sort().join('+');
const LEVELS = [1, 2, 3];

// The three axes of the cube, as in qrule.py: x = Where/When, y = How/Why, z = Who/What.
// A dodecahedron corner such as (0, φ, 1/φ) leads with y and follows with z; the cyclic shifts give z→x and x→y.
// The icosahedron corners turn the other way: z→y, x→z, y→x.
const AXIS = { x: ['where', 'when'], y: ['how', 'why'], z: ['who', 'what'] };
const TURNS = { 2: [['y', 'z'], ['z', 'x'], ['x', 'y']], 3: [['z', 'y'], ['x', 'z'], ['y', 'x']] };
const SOLID = { 1: 'cube', 2: 'dodecahedron', 3: 'icosahedron' };

function directedPairs(level) {
    const out = [];
    for (const [lead, follow] of TURNS[level]) for (const a of AXIS[lead]) for (const b of AXIS[follow]) out.push([a, b]);
    return out;
}
const corners = () => {
    const out = [];
    for (const a of OPPOSITE[0]) for (const b of OPPOSITE[1]) for (const c of OPPOSITE[2]) out.push([a, b, c].sort());
    return out;
};

function questions(level = 1) {
    const top = LEVELS.includes(level) ? level : 1;
    const out = [];
    const add = (q, lv) => out.push({ ...q, level: lv, solid: SOLID[lv] });
    for (const face of FACES) add({ id: `c:${face}`, kind: 'contradiction', faces: [face], text: `Do the sources disagree about ${NOUN[face]}?` }, 1);
    for (const faces of corners()) add({ id: `c:${join(faces)}`, kind: 'contradiction', faces, text: `Do the sources conflict when ${faces.map(label).join(', ')} are taken together (a corner)?` }, 1);
    for (const face of FACES) add({ id: `m:${face}`, kind: 'complementarity', faces: [face], text: `Do the sources together fill in ${NOUN[face]}?` }, 1);
    for (let i = 0; i < FACES.length; i++) for (let j = i + 1; j < FACES.length; j++) {
        const faces = [FACES[i], FACES[j]];
        if (OPPOSITE.some(pair => pair.includes(faces[0]) && pair.includes(faces[1]))) continue;
        faces.sort();
        add({ id: `m:${join(faces)}`, kind: 'complementarity', faces, text: `Do the sources fit together across ${label(faces[0])} and ${label(faces[1])}?` }, 1);
    }
    for (let lv = 2; lv <= top; lv++) {
        for (const [lead, follow] of directedPairs(lv)) add({ id: `c:${lead}>${follow}`, kind: 'contradiction', faces: [lead, follow], lead,
            text: `Do the sources disagree about ${NOUN[lead]}, in a way that turns on ${NOUN[follow]}?` }, lv);
        if (lv === 2) for (const faces of corners()) add({ id: `m:${join(faces)}`, kind: 'complementarity', faces,
            text: `Do the sources fit together across ${faces.map(label).join(', ')} (a corner)?` }, lv);
    }
    return out;
}
const levelOf = settings => (LEVELS.includes(settings?.level) ? settings.level : 1);
module.exports = { questions, levelOf, FACES, LEVELS };

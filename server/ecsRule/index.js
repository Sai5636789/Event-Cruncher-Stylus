// The ECS rule, ported from the Hastings test code (data.py): which room an entry goes in, how the verdicts are
// counted, and the balance number R. Plain code, no AI: the same entries and settings always give the same result.
//
// An entry: { id, C: 'vertex'|'edge'|'coh'|null, addr: ['Where','How'] | null, lead, verdict, pair?, key?, weight? }
//   pair    true for a level 2/3 directed-pair contradiction: addr is [leading face, following face], in that order
//   key     the question it answers (defaults to its sorted address); weight its mass weight (defaults to 1)
//   C       which of the three Cs it answers: vertex = contradiction (mass), edge = complementarity (impetus), coh = the room itself
//   verdict S supported, P one side of a contested question, X conflicts with an agreed fact, U nothing to check, D dialogue only
const ROOMS = require('./rooms.json');

const sorted = list => [...list].sort();
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

function roomName(room) {
    const [first] = room.addr;
    if (room.kind === 'tetra') return 'Centre (tetrahedron)';
    if (room.kind === 'big') return 'Middle room';
    if (room.kind === 'corner') return 'Corner ' + room.addr.join('/');
    return first + (room.kind === 'roof' ? ' roof' : ' eye');
}
const roomsWithNames = ROOMS.map(room => ({ ...room, name: roomName(room) }));

// An entry goes in the smallest room that carries its question: an exact address match first, then volume, then the lead face.
function place(entries) {
    const out = {};
    for (const [id, entry] of Object.entries(entries)) {
        if (!entry.C) { out[id] = null; continue; }
        const addr = sorted(entry.addr || []);
        const candidates = roomsWithNames.filter(room => {
            if (entry.C === 'vertex' && entry.pair) return room.mass.some(key => key.length === 2 && key[0][0] === entry.addr[0] && key[1][0] === entry.addr[1]);
            if (entry.C === 'vertex') return room.mass.some(key => key.length === 1 && same(key[0], addr));
            if (entry.C === 'edge') return room.edge.some(key => same(key, addr));
            return same(sorted(room.addr), addr);
        });
        if (!candidates.length) { out[id] = 'none'; continue; }
        const rank = room => [same(sorted(room.addr), addr) ? 0 : 1, room.vol, room.addr.includes(entry.lead) ? 0 : 1, room.id];
        candidates.sort((a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; });
        out[id] = candidates[0].id;
    }
    return out;
}

/**
 * Counts for the physics.
 *   links (impetus) = distinct complementarity questions answered by a supported entry
 *   mass            = contested questions shown on both sides + one per conflict with an agreed fact
 * options.bothSidesWeight: mass for each contested question shown on both sides. 1 (the library default) is the old Hastings count the
 *   tests rely on; the assignment setting defaults to 0 (neutral) as agreed for the pilot.
 * options.oneSidedWeight: how much a contested question shown on ONE side only adds to the mass.
 *   0 (default, the working default in the overview) means hiding one side of a contradiction makes the top steadier;
 *   0.5 is the "half mass" fix proposed for open item 2.
 */
function spinCounts(entries, { oneSidedWeight = 0, bothSidesWeight = 1, position = false } = {}) {
    const list = Object.values(entries);
    const keyOf = e => e.key || sorted(e.addr).join('|');
    // With the position option each contradiction also counts by its lever (0 on the Who/What axis .. 1 on a side face).
    const weightOf = e => (typeof e.weight === 'number' ? e.weight : 1) * (position ? lever(e.addr) : 1);
    const links = new Set(list.filter(e => e.C === 'edge' && e.verdict === 'S').map(keyOf));
    const contested = new Map();
    for (const e of list) if (e.C === 'vertex' && e.verdict === 'P') {
        const key = keyOf(e), row = contested.get(key) || { ids: [], weight: weightOf(e), addr: e.key ? e.addr : sorted(e.addr) };
        row.ids.push(e.id); contested.set(key, row);
    }
    const two = [...contested.values()].filter(row => row.ids.length >= 2), one = [...contested.values()].filter(row => row.ids.length === 1);
    const conflictEntries = list.filter(e => e.verdict === 'X');
    const sum = rows => rows.reduce((total, row) => total + row.weight, 0);
    const linkAddr = new Map(list.filter(e => e.C === 'edge' && e.verdict === 'S').map(e => [keyOf(e), sorted(e.addr)]));
    return {
        links: links.size,
        mass: bothSidesWeight * sum(two) + conflictEntries.reduce((total, e) => total + weightOf(e), 0) + oneSidedWeight * sum(one),
        conflicts: conflictEntries.map(e => e.id),
        twoSided: two.map(row => row.addr), oneSided: one.map(row => row.addr),
        oneSidedKeys: [...contested].filter(([, row]) => row.ids.length === 1).map(([key]) => key),
        linkQuestions: [...links].map(key => linkAddr.get(key)).sort(),
    };
}

// The position option (data.py lever(), 19 Dec 2026): how far a question sits from the top's vertical axis. Who is on top
// and What on the bottom, so a contradiction there leans on the axis and tips the top least.
//   0 on the Who/What axis, 1 on a side face (Where, When, How, Why), 0.82 at a corner, 0.71 for a side face with Who or What.
const FACE_VECTOR = { where: [1, 0, 0], when: [-1, 0, 0], how: [0, 1, 0], why: [0, -1, 0], who: [0, 0, 1], what: [0, 0, -1] };
function lever(addr) {
    const v = [0, 0, 0];
    for (const face of addr || []) { const f = FACE_VECTOR[String(face).toLowerCase()]; if (f) for (let i = 0; i < 3; i++) v[i] += f[i]; }
    const length = Math.hypot(v[0], v[1], v[2]);
    return length === 0 ? 0 : Math.hypot(v[0], v[1]) / length;
}

// Balance number: about 1 or more means the top can stay up. spinFactor is the manager setting (default 1).
const balance = (mass, links, spinFactor = 1) => 0.1 * links * links / Math.max(mass, 1) * spinFactor * spinFactor;

module.exports = { ROOMS: roomsWithNames, roomName, place, spinCounts, balance, lever };

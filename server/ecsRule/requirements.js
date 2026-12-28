// Per-face worksheet requirements: counted by plain code from what the student wrote and attached.
//   text     paragraphs (non-empty lines that are not just a web link)
//   sources  distinct web links (http or https) in the answer
//   images / video   attachments of that kind
const { FACES, REQUIREMENT_KINDS } = require('./settings');
const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;

function countFace(answer = '', files = []) {
    const text = String(answer);
    const links = new Set((text.match(URL_PATTERN) || []).map(link => link.replace(/[.,;:!?]+$/, '').toLowerCase()));
    const paragraphs = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !/^https?:\/\/\S+$/i.test(line));
    const kind = prefix => files.filter(file => String(file.file_type || file.type || '').toLowerCase().startsWith(prefix)).length;
    return { text: paragraphs.length, sources: links.size, images: kind('image/'), video: kind('video/') };
}
// worksheets: { face: { answer, files } }  → per face what is needed, what is there, and whether it is met
function progress(requirements, worksheets) {
    const faces = {};
    let required = 0, met = 0;
    for (const face of FACES) {
        const have = countFace(worksheets[face]?.answer, worksheets[face]?.files);
        const need = requirements[face];
        const missing = Object.fromEntries(REQUIREMENT_KINDS.map(kind => [kind, Math.max(0, need[kind] - have[kind])]));
        for (const kind of REQUIREMENT_KINDS) if (need[kind] > 0) { required++; if (!missing[kind]) met++; }
        faces[face] = { need, have, missing };
    }
    return { faces, required, met, complete: required > 0 && required === met };
}
module.exports = { countFace, progress };

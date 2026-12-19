const { inflateRawSync } = require('node:zlib');
const MB = 1024 * 1024;
// Check ZIP/DOCX/XLSX metadata and actual inflation before handing input to a parser.
// Do not trust a ZIP's declared output size to bound allocation.
function assertArchiveLimits(buffer, budget = { bytes: 30 * MB }, depth = 0) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) return;
    const fail = () => { const error = new Error('Archive is invalid or expands beyond the document limits. Upload a smaller, simpler document.'); error.status = 413; throw error; };
    let end = -1;
    for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65557); offset--) {
        if (buffer.readUInt32LE(offset) === 0x06054b50 && offset + 22 + buffer.readUInt16LE(offset + 20) === buffer.length) { end = offset; break; }
    }
    if (end < 0 || depth > 2 || buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6)) fail();
    const count = buffer.readUInt16LE(end + 10), directorySize = buffer.readUInt32LE(end + 12);
    let offset = buffer.readUInt32LE(end + 16);
    const directoryEnd = offset + directorySize;
    if (count > 400 || count === 65535 || buffer.readUInt16LE(end + 8) !== count || directoryEnd !== end) fail();
    for (let i = 0; i < count; i++) {
        if (offset + 46 > end || buffer.readUInt32LE(offset) !== 0x02014b50) fail();
        const flags = buffer.readUInt16LE(offset + 8), method = buffer.readUInt16LE(offset + 10);
        const compressed = buffer.readUInt32LE(offset + 20), declared = buffer.readUInt32LE(offset + 24);
        const next = offset + 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
        const local = buffer.readUInt32LE(offset + 42);
        if (next > end || flags & 1 || ![0, 8].includes(method) || declared > 10 * MB || declared > budget.bytes ||
            local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) fail();
        const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
        if (start + compressed > buffer.length || compressed > buffer.length) fail();
        let output;
        try { output = method === 0 ? buffer.subarray(start, start + compressed) : inflateRawSync(buffer.subarray(start, start + compressed), { maxOutputLength: Math.min(10 * MB, budget.bytes) || 1 }); }
        catch { fail(); }
        if (output.length !== declared || output.length > budget.bytes || output.length > 10 * MB) fail();
        budget.bytes -= output.length;
        const name = buffer.subarray(offset + 46, offset + 46 + buffer.readUInt16LE(offset + 28)).toString('utf8');
        assertDocumentLimits(output, name, budget, depth + 1);
        offset = next;
    }
    if (offset !== directoryEnd) fail();
}
function assertDocumentLimits(buffer, name, budget, depth = 0) {
    if (/\.(zip|docx|xlsx)$/i.test(name || '') && (!Buffer.isBuffer(buffer) || buffer.length < 4 ||
        ![0x04034b50, 0x06054b50].includes(buffer.readUInt32LE(0)))) {
        const error = new Error('Upload a standard ZIP or Office document without an executable prefix.'); error.status = 413; throw error;
    }
    return assertArchiveLimits(buffer, budget, depth);
}
module.exports = { assertArchiveLimits, assertDocumentLimits };

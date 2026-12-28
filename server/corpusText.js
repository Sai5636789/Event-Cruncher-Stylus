const { PDFParse } = require('pdf-parse');
const mammoth = require('mammoth');
const { assertDocumentLimits } = require('./archiveLimits');

// The instructor's saved reference files as plain text, for Engine 2 to check student work against. Text-like files only; images and
// video are skipped. Extracted text is cached per file (a file never changes once stored, so id + size is a safe key).
const cache = new Map();
const MAX_CACHE = 40;

async function extract(file) {
    const key = `${file.id}:${file.size}`;
    if (cache.has(key)) return cache.get(key);
    assertDocumentLimits(file.data, file.name);
    let text = '';
    if (file.mime === 'application/pdf') { const parser = new PDFParse({ data: file.data }); try { text = (await parser.getText()).text; } finally { await parser.destroy(); } }
    else if (file.mime.includes('wordprocessingml')) text = (await mammoth.extractRawText({ buffer: file.data })).value;
    else if (file.mime.startsWith('text/')) text = file.data.toString('utf8');
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(key, text);
    return text;
}

/**
 * Returns { text, files } where text is "name:\n…" blocks within `budget` characters, and files lists the names that were included.
 * Never throws for a missing table or an unreadable file: Engine 2 then simply works from the source text it has.
 */
async function loadCorpusText(db, budget = 30000, courseId = null) {
    let rows = [];
    const read = () => db.query('SELECT id, name, mime, OCTET_LENGTH(data) AS size FROM ecs_corpus_files WHERE assignment_id <=> ? ORDER BY created_at, id LIMIT 20', [courseId]);
    try {
        try { [rows] = await read(); }
        catch (error) {
            if (error.code !== 'ER_BAD_FIELD_ERROR') throw error;
            // The table predates per-course files: add the column (existing files stay in the default library) and read again.
            await db.query('ALTER TABLE ecs_corpus_files ADD COLUMN assignment_id VARCHAR(40) NULL');
            [rows] = await read();
        }
    } catch (error) { if (error.code === 'ER_NO_SUCH_TABLE') return { text: '', files: [] }; throw error; }
    const parts = [], files = [];
    let left = budget;
    for (const row of rows) {
        if (left <= 0) break;
        if (!(row.mime.startsWith('text/') || row.mime === 'application/pdf' || row.mime.includes('wordprocessingml'))) continue;
        try {
            const [found] = await db.execute('SELECT data FROM ecs_corpus_files WHERE id = ?', [row.id]);
            if (!found.length) continue;
            const text = (await extract({ ...row, data: found[0].data })).trim();
            if (!text) continue;
            parts.push(`${row.name}:\n${text.slice(0, left)}`); files.push(row.name); left -= text.length;
        } catch (error) { console.error('Corpus text:', error.code || error.name); }
    }
    return { text: parts.join('\n\n'), files };
}
module.exports = { loadCorpusText };

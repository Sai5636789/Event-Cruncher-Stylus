const { recordingContext } = require('./recordingContext');
const { FACES } = require('./ecsRule/settings');

// Checks on the links and images in a student's worksheets that need no internet and no AI: the link or file itself is inspected.
// Each problem: { face, kind: 'link'|'image', subject, problem }.
const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];     // what the skit spin can read
const BIG_IMAGE = 8 * 1024 * 1024;
const privateHost = host => host === 'localhost' || host.endsWith('.local') || !host.includes('.') || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || host === '[::1]';

function checkAttachments(worksheets) {
    const problems = [], seenLinks = new Map(), seenImages = new Map();
    for (const face of FACES) {
        const { answer = '', files = [] } = worksheets[face] || {};
        for (const raw of String(answer).match(URL_PATTERN) || []) {
            const link = raw.replace(/[.,;:!?]+$/, '');
            let url = null;
            try { url = new URL(link); } catch { /* reported below */ }
            if (!url || !url.hostname) { problems.push({ face, kind: 'link', subject: link, problem: 'This is not a valid web address.' }); continue; }
            if (url.protocol === 'http:') problems.push({ face, kind: 'link', subject: link, problem: 'It uses http, not https, so browsers may warn that it is not secure.' });
            if (privateHost(url.hostname.toLowerCase())) problems.push({ face, kind: 'link', subject: link, problem: 'It points to a private or local address that other people cannot open.' });
            const key = url.href.toLowerCase();
            if (seenLinks.has(key)) problems.push({ face, kind: 'link', subject: link, problem: `The same link is already used in ${seenLinks.get(key) === face ? 'this worksheet' : 'the ' + seenLinks.get(key) + ' worksheet'}; it counts once.` });
            else seenLinks.set(key, face);
        }
        for (const file of files) {
            const type = String(file.file_type || '').toLowerCase(), name = file.file_name || 'image';
            if (!type.startsWith('image/')) continue;
            if (!IMAGE_TYPES.includes(type)) problems.push({ face, kind: 'image', subject: name, problem: 'The skit spin cannot read this image type. Use PNG, JPEG or WebP.' });
            if (Number(file.size) === 0) problems.push({ face, kind: 'image', subject: name, problem: 'The file is empty.' });
            else if (Number(file.size) > BIG_IMAGE) problems.push({ face, kind: 'image', subject: name, problem: `The image is very large (${(Number(file.size) / 1048576).toFixed(1)} MB). Shrink it so the spin stays quick.` });
            if (file.digest) {
                if (seenImages.has(file.digest)) problems.push({ face, kind: 'image', subject: name, problem: `The same image is already attached to ${seenImages.get(file.digest) === face ? 'this worksheet' : 'the ' + seenImages.get(file.digest) + ' worksheet'}.` });
                else seenImages.set(file.digest, face);
            }
        }
    }
    return problems;
}

function installReviewChecks(app, db, { authenticate }) {
    app.get('/api/review/checks', authenticate, recordingContext, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const scope = [req.workspaceUser, req.recordingContext];
            let answers = [], files = [];
            try {
                [answers] = await db.execute('SELECT face, answer FROM worksheet_tab_answers WHERE workspace_id = ? AND context_id = ?', scope);
                [files] = await db.execute("SELECT face, file_name, file_type, OCTET_LENGTH(file_data) AS size, MD5(file_data) AS digest FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? AND kind = 'answer' ORDER BY id", scope);
            } catch (error) { if (error.code !== 'ER_NO_SUCH_TABLE') throw error; }
            const worksheets = Object.fromEntries(FACES.map(face => [face, { answer: answers.find(row => row.face === face)?.answer || '', files: files.filter(row => row.face === face) }]));
            res.json({ problems: checkAttachments(worksheets) });
        } catch (error) { console.error('Review checks:', error.code || error.name); res.status(503).json({ error: 'Could not check your links and images. Please try again.' }); }
    });
}
module.exports = { checkAttachments, installReviewChecks };

// The six faces are locked after the first Spin (Will's "TDP User Interface", step 7): once a draft has a skit or a
// narrative, its worksheet answers, attachments and Speech Acts can no longer change; the student changes the draft
// instead. Clearing the skit or narrative unlocks them again. The lock is worked out from the draft itself (one indexed
// query each), so there is nothing extra to keep in step.
const FACES = ['who', 'what', 'when', 'where', 'why', 'how'];
const MIN_WORDS = 5;
const LOCKED_MESSAGE = 'Your faces are locked after the first Spin. Make your changes in your draft (or clear it to start over).';
const missingTable = error => error?.code === 'ER_NO_SUCH_TABLE';
const words = text => String(text || '').trim().split(/\s+/).filter(Boolean).length;

// 'skit', 'narrative' or null for this draft.
async function lockedBy(db, workspaceId, contextId) {
    try {
        const [skits] = await db.execute(`SELECT 1 FROM cycle1_tabs t JOIN cycle1_projects p ON p.id = t.project_id AND p.workspace_id = t.workspace_id
            WHERE t.workspace_id = ? AND t.context_id = ? AND p.current_version > 0 LIMIT 1`, [workspaceId, contextId]);
        if (skits.length) return 'skit';
    } catch (error) { if (!missingTable(error)) throw error; }
    try {
        const [narratives] = await db.execute('SELECT 1 FROM narrative_projects WHERE workspace_id = ? AND context_id = ? AND current_version > 0 LIMIT 1', [workspaceId, contextId]);
        if (narratives.length) return 'narrative';
    } catch (error) { if (!missingTable(error)) throw error; }
    return null;
}
function lockedError() {
    const error = new Error(LOCKED_MESSAGE); error.status = 409; error.code = 'FACES_LOCKED';
    return error;
}
// Express middleware for the routes that change a face. Needs req.workspaceUser and req.recordingContext.
// `unchanged(req)` (optional) lets a save through when it changes nothing, as the Spin's "save first" step does.
function refuseWhenLocked(db, { unchanged } = {}) {
    return async (req, res, next) => {
        try {
            if (!req.workspaceUser || !req.recordingContext) return next();
            if (!(await lockedBy(db, req.workspaceUser, req.recordingContext))) return next();
            if (unchanged && await unchanged(req)) return next();
            res.status(409).json({ error: LOCKED_MESSAGE, code: 'FACES_LOCKED' });
        } catch (error) {
            if (!res.headersSent) res.status(503).json({ error: 'Could not check whether your faces are locked. Please try again.' });
        }
    };
}

// The faces of this draft that are still empty: a face is filled with at least 5 words or an attached file.
async function emptyFaces(db, workspaceId, contextId) {
    const [answers] = await db.execute('SELECT face, answer FROM worksheet_tab_answers WHERE workspace_id = ? AND context_id = ?', [workspaceId, contextId]);
    const [files] = await db.execute("SELECT DISTINCT face FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? AND kind = 'answer'", [workspaceId, contextId]);
    const withFiles = new Set(files.map(row => row.face));
    return FACES.filter(face => !withFiles.has(face) && words(answers.find(row => row.face === face)?.answer) < MIN_WORDS);
}
const faceLabel = face => face.charAt(0).toUpperCase() + face.slice(1) + '?';
function emptyFacesMessage(missing) {
    return `Still empty: ${missing.map(faceLabel).join(', ')}. Write at least ${MIN_WORDS} words or attach a file in every face before the Spin.`;
}
// Throws 400 FACES_EMPTY, naming the empty faces, unless all six are filled.
async function requireAllFaces(db, workspaceId, contextId) {
    const missing = await emptyFaces(db, workspaceId, contextId);
    if (!missing.length) return;
    const error = new Error(emptyFacesMessage(missing)); error.status = 400; error.code = 'FACES_EMPTY'; error.missing = missing;
    throw error;
}

module.exports = { FACES, MIN_WORDS, LOCKED_MESSAGE, lockedBy, lockedError, refuseWhenLocked, emptyFaces, emptyFacesMessage, requireAllFaces };

const CONTEXT = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
let verifyDraft = null;
// The X-ECS-Recording-Context header names one of the signed-in person's drafts.
// It selects data and is never a credential: queries are always scoped by the authenticated workspace too,
// and the draft must be registered to that workspace (see drafts.js).
function recordingContext(req, res, next) {
    const value = req.headers['x-ecs-recording-context'];
    if (typeof value !== 'string' || !CONTEXT.test(value)) return res.status(400).json({ error: 'Open or create a draft first.', code: 'RECORDING_TAB_REQUIRED' });
    req.recordingContext = value;
    if (!verifyDraft) return next();
    verifyDraft(req).then(found => {
        if (found) return next();
        res.status(404).json({ error: 'This draft was not found in your account. Open it from your drafts list.', code: 'DRAFT_NOT_FOUND' });
    }).catch(() => res.status(503).json({ error: 'Could not open this draft. Please try again.' }));
}
recordingContext.useVerifier = fn => { verifyDraft = fn; };
module.exports = { recordingContext, CONTEXT };

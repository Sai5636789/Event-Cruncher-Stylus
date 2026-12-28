const { recordingContext } = require('./recordingContext');
const { progress } = require('./ecsRule/requirements');
const { FACES } = require('./ecsRule/settings');

// What the student's worksheets have against what their assignment requires, face by face. Plain counting, no AI.
function installRequirements(app, db, { authenticate, assignmentFor }) {
    app.get('/api/requirements/progress', authenticate, recordingContext, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const assignment = await assignmentFor(req.workspaceUser, req.recordingContext);
            const scope = [req.workspaceUser, req.recordingContext];
            let answers = [], files = [];
            try {
                [answers] = await db.execute('SELECT face, answer FROM worksheet_tab_answers WHERE workspace_id = ? AND context_id = ?', scope);
                [files] = await db.execute("SELECT face, file_type FROM worksheet_tab_files WHERE workspace_id = ? AND context_id = ? AND kind = 'answer'", scope);
            } catch (error) { if (error.code !== 'ER_NO_SUCH_TABLE') throw error; }
            const worksheets = Object.fromEntries(FACES.map(face => [face, { answer: answers.find(row => row.face === face)?.answer || '', files: files.filter(row => row.face === face) }]));
            res.json({ assignment: { id: assignment.id, name: assignment.name, version: assignment.version }, ...progress(assignment.requirements, worksheets) });
        } catch (error) { console.error('Requirements:', error.code || error.name); res.status(503).json({ error: 'Could not check the worksheet requirements. Please try again.' }); }
    });
}
module.exports = { installRequirements };

const { createHash } = require('node:crypto');
const { recordingContext } = require('./recordingContext');

// Script first: students write Speech Acts (lines with the speaker's name), build the script from them with a button (no AI, no spin),
// and mark it complete. When the instructor turns on "hold the Spin until the script is complete", the skit Spin refuses until then.
const MAX_LINES = 60;
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const DEFAULTS = Object.freeze({ holdSpinUntilScript: false, minScriptLines: 2 });
const settingsOf = cycle1 => ({ holdSpinUntilScript: cycle1?.holdSpinUntilScript === true, minScriptLines: Number.isInteger(cycle1?.minScriptLines) ? cycle1.minScriptLines : DEFAULTS.minScriptLines });

// Plain code: the script is the Speech Acts in order, empty ones skipped. Problems explain what stops it from being complete.
function compile(acts, { minScriptLines = DEFAULTS.minScriptLines } = {}) {
    const lines = [], problems = [];
    (Array.isArray(acts) ? acts : []).forEach((act, index) => {
        const speaker = typeof act?.speaker === 'string' ? act.speaker.trim() : '', text = typeof act?.text === 'string' ? act.text.trim() : '';
        if (!text) return;
        if (!speaker) problems.push(`Speech Act ${index + 1} has no speaker name.`);
        else if (/[:\r\n]/.test(speaker)) problems.push(`The speaker name “${speaker.slice(0, 40)}” for Speech Act ${index + 1} must not contain a colon or line break.`);
        lines.push({ id: typeof act.id === 'string' && /^[\w-]{1,128}$/.test(act.id) ? act.id : `line_${index + 1}`, speaker, text });
    });
    if (lines.length > MAX_LINES) problems.push(`Use at most ${MAX_LINES} lines for the script (you have ${lines.length}).`);
    if (lines.length < minScriptLines) problems.push(minScriptLines <= 1 ? 'Write at least one Speech Act.' : `Write at least ${minScriptLines} Speech Acts (you have ${lines.length}).`);
    const speakers = [...new Set(lines.map(line => line.speaker).filter(Boolean))];
    const hash = createHash('sha256').update(JSON.stringify(lines.map(line => [line.speaker, line.text]))).digest('hex');
    return { lines, speakers, problems, ready: problems.length === 0, hash, scriptText: lines.map(line => `${line.speaker}: ${line.text}`).join('\n\n') };
}

function installScriptFirst(app, db, { authenticate, loadSettings }) {
    let ready;
    const ensure = () => ready || (ready = (async () => {
        await db.query(`CREATE TABLE IF NOT EXISTS skit_script_state (
            workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, script_hash CHAR(64) NOT NULL, built_at TIMESTAMP NULL, complete_at TIMESTAMP NULL,
            PRIMARY KEY (workspace_id, context_id), FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB`);
        await db.query(`CREATE TABLE IF NOT EXISTS recording_tab_previews (workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, snapshot JSON NOT NULL,
            PRIMARY KEY(workspace_id, context_id), FOREIGN KEY(workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB`);
    })().catch(error => { ready = null; throw error; }));
    const route = handler => async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try { await ensure(); await handler(req, res); }
        catch (error) { if (!error.status) console.error('Script:', error.code || error.name); if (!res.headersSent) res.status(error.status || 503).json({ error: error.status ? error.message : 'Could not use your script. Please try again.' }); }
    };
    const instructor = async req => settingsOf((await loadSettings(req)).settings.cycle1);
    async function working(req) {
        const [rows] = await db.execute('SELECT data FROM recording_tab_drafts WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        const data = rows.length ? parse(rows[0].data) : {};
        const acts = Array.isArray(data.speechActs) && data.speechActs.length ? data.speechActs : data.scriptDraftLines;
        return { scriptId: data.scriptId, acts };
    }
    async function state(req, hash) {
        const [rows] = await db.execute('SELECT script_hash, built_at, complete_at FROM skit_script_state WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        const row = rows[0];
        return { built: !!row?.built_at && row.script_hash === hash, complete: !!row?.complete_at && row.script_hash === hash, stale: !!row && row.script_hash !== hash };
    }
    async function present(req) {
        const config = await instructor(req), { acts } = await working(req), script = compile(acts, config);
        return { hold: config.holdSpinUntilScript, minScriptLines: config.minScriptLines, lines: script.lines, speakers: script.speakers, problems: script.problems, ready: script.ready, ...(await state(req, script.hash)) };
    }

    app.get('/api/script', authenticate, recordingContext, route(async (req, res) => res.json(await present(req))));

    // Build the script from the Speech Acts: validated, and saved as this draft's script dialogue (what the Spin reads as the student's dialogue).
    app.post('/api/script/build', authenticate, recordingContext, route(async (req, res) => {
        const config = await instructor(req), { scriptId, acts } = await working(req), script = compile(acts, config);
        if (!script.ready) return res.status(422).json({ error: script.problems[0], problems: script.problems });
        const snapshot = { sourceScriptId: scriptId || 'script_built', lines: script.lines, scriptText: script.scriptText };
        await db.execute('INSERT INTO recording_tab_previews (workspace_id, context_id, snapshot) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE snapshot = VALUES(snapshot)', [req.workspaceUser, req.recordingContext, JSON.stringify(snapshot)]);
        await db.execute(`INSERT INTO skit_script_state (workspace_id, context_id, script_hash, built_at, complete_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP, NULL)
            ON DUPLICATE KEY UPDATE complete_at = IF(script_hash = VALUES(script_hash), complete_at, NULL), script_hash = VALUES(script_hash), built_at = VALUES(built_at)`, [req.workspaceUser, req.recordingContext, script.hash]);
        res.json(await present(req));
    }));

    // The student says the script is finished (or reopens it). Only a script that was built and still matches the Speech Acts can be complete.
    app.post('/api/script/complete', authenticate, recordingContext, route(async (req, res) => {
        const complete = req.body?.complete;
        if (typeof complete !== 'boolean') return res.status(400).json({ error: 'Say whether the script is complete.' });
        const config = await instructor(req), { acts } = await working(req), script = compile(acts, config), current = await state(req, script.hash);
        if (complete) {
            if (!script.ready) return res.status(422).json({ error: script.problems[0], problems: script.problems });
            if (!current.built) return res.status(409).json({ error: 'Build the script from your Speech Acts first.' });
            await db.execute('UPDATE skit_script_state SET complete_at = CURRENT_TIMESTAMP WHERE workspace_id = ? AND context_id = ? AND script_hash = ?', [req.workspaceUser, req.recordingContext, script.hash]);
        } else await db.execute('UPDATE skit_script_state SET complete_at = NULL WHERE workspace_id = ? AND context_id = ?', [req.workspaceUser, req.recordingContext]);
        res.json(await present(req));
    }));

    // For the skit Spin: throws a 409 while the instructor's hold is on and this draft's script is not complete.
    async function guardSpin(req) {
        await ensure();
        const config = await instructor(req);
        if (!config.holdSpinUntilScript) return;
        const { acts } = await working(req), script = compile(acts, config);
        if ((await state(req, script.hash)).complete) return;
        // After the first Spin the generated lines replace the Speech Acts, so the hash no longer matches the script that was completed.
        // A script that was completed and is still marked complete keeps the Spin open, as long as this draft already has a generated skit.
        const [rows] = await db.execute(`SELECT s.complete_at FROM skit_script_state s JOIN cycle1_tabs t ON t.workspace_id = s.workspace_id AND t.context_id = s.context_id
            WHERE s.workspace_id = ? AND s.context_id = ? AND s.complete_at IS NOT NULL`, [req.workspaceUser, req.recordingContext]).catch(error => { if (error.code === 'ER_NO_SUCH_TABLE') return [[]]; throw error; });
        if (rows.length) return;
        const error = new Error('Your instructor requires the script to be complete before the Spin. Build the script from your Speech Acts and mark it complete first.');
        error.status = 409; error.code = 'SCRIPT_REQUIRED';
        throw error;
    }
    return { guardSpin };
}
module.exports = { installScriptFirst, compile, settingsOf, DEFAULTS };

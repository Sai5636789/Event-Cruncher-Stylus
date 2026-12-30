// POST /api/workspace: the signed-in person's workspace (created on their first sign-in, restored on every later one).
function installWorkspaceOpen(app, identity) {
    app.post('/api/workspace', identity.guard, async (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        try {
            const user = await identity.open(req);
            res.json({ userId: user.id, authMode: identity.mode, ...(req.workspaceExpiresMs ? { expiresMs: req.workspaceExpiresMs } : {}), ...(identity.mode === 'shibboleth' ? { logoutUrl: identity.logoutPath } : {}) });
        } catch (error) { next(error); }
    });
}
module.exports = { installWorkspaceOpen };

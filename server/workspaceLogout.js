function installWorkspaceLogout(app, identity, authenticate) {
    app.post('/api/workspace/logout', authenticate, async (req, res) => {
        // Require an explicit same-site JSON action with the workspace this tab opened.
        if (!req.is('application/json') || req.headers['x-ecs-workspace-user'] !== String(req.workspaceUser)) {
            return res.status(409).json({ error: 'Reload your workspace before signing out.', code: 'WORKSPACE_IDENTITY_CHANGED' });
        }
        try {
            await identity.revoke(req);
            identity.clearSessionCookies(req, res);
            res.json({ loggedOut: true, logoutUrl: identity.mode === 'shibboleth' ? identity.logoutPath : null });
        } catch {
            res.status(503).json({ error: 'Could not end the server session. Your private data is hidden. Retry logout.' });
        }
    });
}
module.exports = { installWorkspaceLogout };

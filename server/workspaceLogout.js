function installWorkspaceLogout(app, identity, authenticate) {
    app.post('/api/workspace/logout', authenticate, async (req, res) => {
        // Require an explicit same-site JSON action with the workspace this tab opened.
        if (!req.is('application/json') || req.headers['x-ecs-workspace-user'] !== String(req.workspaceUser)) {
            return res.status(409).json({ error: 'Reload your workspace before signing out.', code: 'WORKSPACE_IDENTITY_CHANGED' });
        }
        // { everywhere: true } ends every session of this person (other devices and hostnames too), for shared computers.
        const everywhere = req.body?.everywhere === true;
        try {
            await (everywhere ? identity.revokeEverywhere(req) : identity.revoke(req));
            identity.clearSessionCookies(req, res);
            res.json({ loggedOut: true, everywhere, logoutUrl: identity.mode === 'shibboleth' ? identity.logoutPath : null });
        } catch {
            res.status(503).json({ error: 'Could not end the server session. Your private data is hidden. Retry logout.' });
        }
    });
}
module.exports = { installWorkspaceLogout };

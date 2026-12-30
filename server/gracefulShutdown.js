// Stopping the server without cutting off students' work. Docker (and Watchtower, when it installs a new image) sends
// SIGTERM; the server then stops taking new work, lets every request already running finish (a Spin, a slide, a video
// step, a draft voice) for up to ECS_SHUTDOWN_GRACE_MS (default 2 minutes), and only then closes the database and exits.
// A request that arrives meanwhile is answered "the server is restarting" (429 SERVICE_BUSY), so the browser waits and
// asks again by itself, and the new server picks it up. Docker must allow the grace time: stop_grace_period in compose.
function createShutdown({ server, onClosed = async () => {}, graceMs = Number(process.env.ECS_SHUTDOWN_GRACE_MS) || 120000, log = console, exit = code => process.exit(code) }) {
    let draining = false, running = 0, finished = null;
    const settled = [];
    // Counts the requests being worked on; once draining, new ones are turned away with a "wait" answer.
    function middleware(req, res, next) {
        if (draining) {
            res.set('Connection', 'close'); res.set('Retry-After', '5');
            return res.status(429).json({ error: 'The server is restarting. It carries on by itself in a moment.', retryAfter: 5, code: 'SERVICE_BUSY' });
        }
        running++;
        let done = false;
        const end = () => { if (done) return; done = true; running--; if (draining && running === 0) settled.splice(0).forEach(resolve => resolve()); };
        res.once('finish', end); res.once('close', end);
        next();
    }
    async function stop(signal) {
        if (finished) return finished;
        draining = true;
        log.log(`${signal}: finishing ${running} request(s) before stopping (up to ${Math.round(graceMs / 1000)} s).`);
        finished = (async () => {
            server.close();                          // no new connections
            server.closeIdleConnections?.();         // idle keep-alive connections go now
            const idle = running === 0 ? Promise.resolve() : new Promise(resolve => settled.push(resolve));
            const late = await Promise.race([idle.then(() => false), new Promise(resolve => setTimeout(resolve, graceMs, true))]);
            if (late) log.log(`Stopping with ${running} request(s) still running after the grace time.`);
            server.closeAllConnections?.();
            await onClosed().catch(error => log.error('Shutdown:', error.code || error.name));
            exit(0);
        })();
        return finished;
    }
    return { middleware, stop, state: () => ({ draining, running }) };
}
module.exports = { createShutdown };

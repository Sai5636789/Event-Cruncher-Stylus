const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createShutdown } = require('./gracefulShutdown');

function serve(graceMs) {
    const app = express(); let exited = null, closed = false;
    const server = http.createServer(app);
    const shutdown = createShutdown({ server, graceMs, onClosed: async () => { closed = true; }, exit: code => { exited = code; }, log: { log() {}, error() {} } });
    app.use(shutdown.middleware);
    app.get('/slow', (req, res) => setTimeout(() => res.json({ done: true }), Number(req.query.ms)));
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, shutdown, app, base: `http://127.0.0.1:${server.address().port}`, exited: () => exited, closed: () => closed })));
}

test('on stop, a request already running finishes; a new one is told the server is restarting; then it exits', async () => {
    const s = await serve(5000);
    const running = fetch(s.base + '/slow?ms=300').then(r => r.json());
    await new Promise(resolve => setTimeout(resolve, 50));
    const stopping = s.shutdown.stop('SIGTERM');
    assert.deepEqual(s.shutdown.state(), { draining: true, running: 1 });
    // A request that still arrives (on an open connection) waits and asks again.
    const late = await new Promise(resolve => s.shutdown.middleware({}, { set() {}, status(code) { return { json: body => resolve({ code, body }) }; } }, () => resolve('let through')));
    assert.equal(late.code, 429); assert.equal(late.body.code, 'SERVICE_BUSY'); assert.match(late.body.error, /restarting/);
    assert.deepEqual(await running, { done: true }, 'the running request was not cut off');
    await stopping;
    assert.equal(s.exited(), 0); assert.equal(s.closed(), true, 'the database was closed after the requests');
});

test('a request still running after the grace time does not keep the server from stopping', async () => {
    const s = await serve(100);
    fetch(s.base + '/slow?ms=3000').catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 50));
    const started = Date.now();
    await s.shutdown.stop('SIGTERM');
    assert.ok(Date.now() - started < 1000);
    assert.equal(s.exited(), 0);
});

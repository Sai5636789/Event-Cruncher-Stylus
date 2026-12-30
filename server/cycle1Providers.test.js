const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { synthesize } = require('./cycle1Providers');

test('stopping the draft audio stops the voice request at once, with its own message', async () => {
    // A voice service that never answers, like a long line on a slow CPU.
    const server = http.createServer(() => {});
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const env = { TTS_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` };
    try {
        const stop = new AbortController(), started = Date.now();
        setTimeout(() => stop.abort(), 100);
        await assert.rejects(synthesize('Hallo!', env, stop.signal), error => error.code === 'TTS_STOPPED' && /stopped/.test(error.message));
        assert.ok(Date.now() - started < 5000);
    } finally { server.closeAllConnections(); server.close(); }
});

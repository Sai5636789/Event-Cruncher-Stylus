const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFairQueue, QueueWait } = require('./fairQueue');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('first come, first served: later requests wait for a free slot instead of being turned away', async () => {
    const queue = createFairQueue({ concurrency: 2 }), served = [];
    const releases = {};
    for (const key of ['a', 'b', 'c', 'd']) queue.acquire(key).then(release => { served.push(key); releases[key] = release; });
    await tick();
    assert.deepEqual(served, ['a', 'b']);
    assert.equal(queue.position('c'), 0); assert.equal(queue.position('d'), 1);
    releases.b(); await tick();
    assert.deepEqual(served, ['a', 'b', 'c']);
    releases.a(); await tick();
    assert.deepEqual(served, ['a', 'b', 'c', 'd']);
    assert.deepEqual(queue.stats(), { active: 2, waiting: 0, held: 0, concurrency: 2 });
});

test('a waiter that waits too long is told its place, and keeps it when it comes back', async () => {
    let now = 0;
    const queue = createFairQueue({ concurrency: 1, holdMs: 10000, clock: () => now });
    const first = await queue.acquire('busy');
    const waited = queue.acquire('alice', { waitMs: 5 });
    queue.acquire('bob').catch(() => {});
    await assert.rejects(waited, error => error instanceof QueueWait && error.position === 0);
    assert.equal(queue.position('alice'), 0, 'Alice keeps the first place while she is away');
    // While Alice is away the slot goes to Bob, who is waiting: an absent place never blocks the others.
    first(); await tick();
    assert.equal(queue.stats().active, 1);
    assert.equal(queue.position('alice'), 0);
    // Alice is back within the hold time: she is next, ahead of Carol who came later.
    const back = queue.acquire('alice'); queue.acquire('carol').catch(() => {});
    assert.equal(queue.position('carol'), 1);
    assert.ok(back instanceof Promise);
    // A place nobody comes back for is dropped after the hold time.
    const dave = queue.acquire('dave', { waitMs: 5 });
    await assert.rejects(dave, QueueWait);
    now = 20000;
    assert.equal(queue.position('dave'), 2, 'gone: dave would now be last (behind alice and carol)');
});

test('a stopped waiter leaves the line; priority goes ahead of earlier normal requests', async () => {
    const queue = createFairQueue({ concurrency: 1 });
    const release = await queue.acquire('x');
    const stop = new AbortController(), served = [];
    const stopped = queue.acquire('gone', { signal: stop.signal });
    queue.acquire('background', { priority: -1 }).then(r => { served.push('background'); r(); });
    queue.acquire('normal').then(r => { served.push('normal'); r(); });
    queue.acquire('urgent', { priority: 1 }).then(r => { served.push('urgent'); r(); });
    stop.abort(new Error('Stopped.'));
    await assert.rejects(stopped, /Stopped/);
    release(); await tick(); await tick(); await tick();
    assert.deepEqual(served, ['urgent', 'normal', 'background']);
});

test('run() gives the slot back even when the task fails', async () => {
    const queue = createFairQueue({ concurrency: 1 });
    await assert.rejects(queue.run('a', async () => { throw new Error('boom'); }), /boom/);
    assert.equal(await queue.run('b', async () => 'ok'), 'ok');
    assert.equal(queue.stats().active, 0);
});

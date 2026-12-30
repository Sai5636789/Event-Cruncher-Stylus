// A fair waiting line for scarce work (AI requests, the voice service, media steps, recorded takes).
//
// Instead of turning a request away the moment every slot is taken, it waits in line, first come first served (a higher
// priority goes first). An HTTP request cannot wait for ever, so a waiter that has waited `waitMs` is answered "still
// waiting, N ahead of you" (QueueWait) and its place is HELD for `holdMs`: when the same person asks again (the browser
// retries by itself), they get their old place back instead of going to the end. A place nobody comes back for is dropped,
// and a slot is never given to a place whose waiter is away, so one absent student never blocks the rest.
class QueueWait extends Error {
    constructor(position, retryAfter) {
        super('Waiting in line.');
        this.name = 'QueueWait'; this.position = position; this.retryAfter = retryAfter;
    }
}

function createFairQueue({ concurrency = 1, holdMs = 45000, clock = Date.now } = {}) {
    const places = [];          // { key, priority, seq, waiter, heldUntil }
    let active = 0, seq = 0;
    const order = (a, b) => b.priority - a.priority || a.seq - b.seq;
    function sweep() {
        const now = clock();
        for (let i = places.length - 1; i >= 0; i--) if (!places[i].waiter && places[i].heldUntil <= now) places.splice(i, 1);
    }
    function pump() {
        sweep();
        places.sort(order);
        while (active < concurrency) {
            const at = places.findIndex(p => p.waiter);
            if (at < 0) return;
            const [place] = places.splice(at, 1);
            active++;
            place.waiter.grant();
        }
    }
    // How many places are ahead of this key (people being served are not counted).
    function position(key) {
        sweep(); places.sort(order);
        const at = places.findIndex(p => p.key === key);
        return at < 0 ? places.length : at;
    }
    // Resolves to release() once a slot is free; rejects with QueueWait after waitMs (place held), or with the signal's
    // reason when it aborts (place dropped).
    function acquire(key, { waitMs = Infinity, signal, priority = 0 } = {}) {
        return new Promise((resolve, reject) => {
            if (signal?.aborted) { reject(signal.reason || new Error('Stopped.')); return; }
            sweep();
            let place = places.find(p => p.key === key);
            if (!place) { place = { key, priority, seq: seq++, waiter: null, heldUntil: 0 }; places.push(place); }
            else place.priority = Math.max(place.priority, priority);
            if (place.waiter) place.waiter.leave(new QueueWait(position(key), 2));   // a newer request from the same person takes over
            let timer = null, done = false;
            const finish = () => { done = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
            const onAbort = () => {
                if (done) return; finish();
                const at = places.indexOf(place); if (at >= 0) places.splice(at, 1);
                reject(signal.reason || new Error('Stopped.')); pump();
            };
            place.waiter = {
                grant: () => {
                    if (done) return; finish();
                    let released = false;
                    resolve(() => { if (released) return; released = true; active--; pump(); });
                },
                leave: error => { if (done) return; finish(); place.waiter = null; place.heldUntil = clock() + holdMs; reject(error); },
            };
            signal?.addEventListener('abort', onAbort);
            if (Number.isFinite(waitMs)) timer = setTimeout(() => place.waiter?.leave(new QueueWait(position(key), 2)), waitMs);
            pump();
        });
    }
    // Runs task() in a slot; the slot is given back however the task ends.
    async function run(key, task, options) {
        const release = await acquire(key, options);
        try { return await task(); } finally { release(); }
    }
    return { acquire, run, position, stats: () => ({ active, waiting: places.filter(p => p.waiter).length, held: places.filter(p => !p.waiter).length, concurrency }) };
}

module.exports = { createFairQueue, QueueWait };

// The one line in front of the voice service (Chatterbox), shared by everything on this server that asks it for speech:
// the skits' draft voices and the Recording Space's reference voice. The service makes one line at a time (its model is
// not thread safe), so only as many requests as it can work on are sent (ECS_TTS_CONCURRENCY, default 1; raise it when
// the service runs more workers, for example on a GPU); the rest wait here, fairly, in the order they asked. The server's
// 4-minute limit per line therefore counts only the time the service really works on it, and a request that is stopped
// or closed while waiting is never sent at all.
const { createFairQueue } = require('./fairQueue');
const concurrency = (() => { const value = Number(process.env.ECS_TTS_CONCURRENCY); return Number.isInteger(value) && value > 0 ? value : 1; })();
const voiceQueue = createFairQueue({ concurrency });
module.exports = { voiceQueue };

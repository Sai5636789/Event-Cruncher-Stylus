// When the server is busy it answers "429, SERVICE_BUSY: you are number N in line" (see server/requestProtection.js and
// server/voiceQueue.js) and keeps that place for a while. whenFree() asks again after the time the server names, so the
// student keeps their place and the step carries on by itself; onWait gets the server's message to show meanwhile.

// The wait (in seconds) a busy answer asks for, or 0 when the answer is a real refusal. While the server restarts, the
// gateway in front of it answers 502/504 (or 503 without the server's own message): that is a wait too.
export const RESTARTING = 'The server is restarting or cannot be reached. Trying again by itself…';
export function busyDelayOf(status, body) {
  if (status === 429 && body?.code === 'SERVICE_BUSY') return Math.max(1, Number(body.retryAfter) || 2);
  if (status === 502 || status === 504 || (status === 503 && !body?.error)) return 3;
  return 0;
}
// fetch() itself fails (TypeError) when the connection is lost, for example while the server restarts.
const lostConnection = reason => reason instanceof TypeError && !reason.busyDelay;
// An Error for a refused request, carrying the busy wait and the place in line.
export function requestError(status, body, fallback) {
  const error = new Error(body?.error || ([502, 503, 504].includes(status) && !body?.error ? RESTARTING : fallback));
  error.status = status; error.code = body?.code; error.retryable = body?.retryable;
  error.busyDelay = busyDelayOf(status, body); error.position = body?.position || null; error.queue = body?.queue || null;
  return error;
}
const pause = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason || new Error('Stopped.')); return; }
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal.reason || new Error('Stopped.')); };
  signal?.addEventListener('abort', stop, { once: true });
});
export async function whenFree(attempt, { onWait, signal, forMs = 30 * 60 * 1000, keepGoing = () => true } = {}) {
  const until = Date.now() + forMs;
  for (;;) {
    try { return await attempt(); }
    catch (reason) {
      const delay = (reason?.busyDelay || (lostConnection(reason) ? 3 : 0)) * 1000;
      if (!delay || signal?.aborted || !keepGoing() || Date.now() + delay > until) throw reason;
      onWait?.(lostConnection(reason) ? RESTARTING : reason.message, reason);
      await pause(delay + Math.random() * 500, signal);
    }
  }
}

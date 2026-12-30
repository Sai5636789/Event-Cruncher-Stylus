import { busyDelayOf, requestError, whenFree } from './whenFree';

test('a busy answer is a wait; any other refusal is an error', () => {
  expect(busyDelayOf(429, { code: 'SERVICE_BUSY', retryAfter: 2 })).toBe(2);
  expect(busyDelayOf(429, { error: 'AI usage limit reached for you.' })).toBe(0);
  expect(busyDelayOf(409, { code: 'SERVICE_BUSY' })).toBe(0);
  const error = requestError(429, { error: 'You are number 4 in line', code: 'SERVICE_BUSY', retryAfter: 1, position: 4, queue: 'ai' }, 'x');
  expect(error).toMatchObject({ message: 'You are number 4 in line', busyDelay: 1, position: 4, queue: 'ai', status: 429 });
});

test('whenFree asks again after the wait the server names, and shows its message meanwhile', async () => {
  const busy = requestError(429, { error: 'number 2 in line', code: 'SERVICE_BUSY', retryAfter: 1, position: 2 }, '');
  const attempt = jest.fn().mockRejectedValueOnce(busy).mockResolvedValueOnce('done');
  const onWait = jest.fn(), started = Date.now();
  await expect(whenFree(attempt, { onWait })).resolves.toBe('done');
  expect(onWait).toHaveBeenCalledWith('number 2 in line', busy);
  expect(attempt).toHaveBeenCalledTimes(2);
  expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
});

test('a real refusal, or Stop while waiting, ends it', async () => {
  const refused = requestError(429, { error: 'AI usage limit reached for you.' }, '');
  await expect(whenFree(jest.fn().mockRejectedValue(refused))).rejects.toBe(refused);
  const stop = new AbortController();
  const busy = requestError(429, { error: 'wait', code: 'SERVICE_BUSY', retryAfter: 30 }, '');
  const waiting = whenFree(jest.fn().mockRejectedValue(busy), { signal: stop.signal, onWait: () => stop.abort(new Error('Stopped.')) });
  await expect(waiting).rejects.toThrow('Stopped.');
});

test('while the server restarts (lost connection or a gateway error) the step waits and asks again by itself', async () => {
  expect(busyDelayOf(502, {})).toBe(3); expect(busyDelayOf(504, {})).toBe(3);
  expect(busyDelayOf(503, {})).toBe(3);
  expect(busyDelayOf(503, { error: 'Cycle 1 could not finish this step.' })).toBe(0);
  expect(requestError(502, {}, 'x').message).toMatch(/restarting or cannot be reached/);
  const onWait = jest.fn();
  const attempt = jest.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce('back');
  await expect(whenFree(attempt, { onWait })).resolves.toBe('back');
  expect(onWait).toHaveBeenCalledWith(expect.stringMatching(/restarting or cannot be reached/), expect.any(TypeError));
}, 10000);

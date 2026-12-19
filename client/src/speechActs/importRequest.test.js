import { importSpeechActs } from './importRequest';

afterEach(() => { jest.restoreAllMocks(); });

test('replayed effects share one request for the one-use link', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ imported: true }) });
  const first = importSpeechActs('strict-mode-token');
  const replay = importSpeechActs('strict-mode-token');
  expect(first).toBe(replay);
  await expect(first).resolves.toEqual({ imported: true });
  expect(fetch).toHaveBeenCalledTimes(1);
  await importSpeechActs('strict-mode-token');
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('a failed request can be retried', async () => {
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'Temporary failure' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ imported: true }) });
  await expect(importSpeechActs('retry-token')).rejects.toThrow('Temporary failure');
  await expect(importSpeechActs('retry-token')).resolves.toEqual({ imported: true });
  expect(fetch).toHaveBeenCalledTimes(2);
});

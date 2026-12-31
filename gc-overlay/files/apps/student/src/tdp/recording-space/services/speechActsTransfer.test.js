import { copySpeechActsToEcs, removeSpeechActsFromEcs, whatWorksheetUrl } from './speechActsTransfer';
import { workspaceFetch } from './workspaceSession';

jest.mock('./workspaceSession', () => ({
  ECS_API_BASE: 'https://ecs.example.edu',
  workspaceFetch: jest.fn(),
  flushWorkspace: jest.fn(() => Promise.resolve()),
}));
jest.mock('./recordingTab', () => ({
  ECS_APP_URL: 'https://ecs.example.edu',
  getRecordingContext: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
}));
jest.mock('./recordingData', () => ({ getScriptId: () => 'script-1' }));

beforeEach(() => jest.clearAllMocks());

test('Speech Acts are saved into this draft, then ECS opens that draft by name (no code in the link)', async () => {
  workspaceFetch.mockResolvedValue({ ok: true, json: async () => ({ saved: true }) });
  const assign = jest.fn();
  await copySpeechActsToEcs([
    { id: 'act_1', speaker: 'Anna', text: 'Hallo!' },
    { id: 'act_2', speaker: '', text: 'no speaker' },
  ], { assign });
  const [url, options] = workspaceFetch.mock.calls[0];
  expect(url).toBe('https://ecs.example.edu/api/speech-acts/save');
  expect(JSON.parse(options.body)).toEqual({ sourceScriptId: 'script-1', lines: [{ id: 'act_1', speaker: 'Anna', text: 'Hallo!' }] });
  expect(assign).toHaveBeenCalledWith('https://ecs.example.edu/levels/cosmos?face=what&draft=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
});

test('nothing is opened when the save fails, and the reason is shown', async () => {
  workspaceFetch.mockResolvedValue({ ok: false, json: async () => ({ error: 'Your login has expired.' }) });
  const assign = jest.fn();
  await expect(copySpeechActsToEcs([{ id: 'a', speaker: 'A', text: 'x' }], { assign })).rejects.toThrow('Your login has expired.');
  expect(assign).not.toHaveBeenCalled();
});

test('an empty script is refused before anything is sent', async () => {
  await expect(copySpeechActsToEcs([{ id: 'a', speaker: ' ', text: 'x' }], { assign: jest.fn() })).rejects.toThrow(/Add a Speech Act/);
  expect(workspaceFetch).not.toHaveBeenCalled();
});

test('the draft goes in the query, which survives a trip through the university login', () => {
  expect(whatWorksheetUrl('d1', 'https://x.edu/')).toBe('https://x.edu/levels/cosmos?face=what&draft=d1');
});

test('a deleted Speech Act is removed from the ECS copy of this draft, by id only', async () => {
  workspaceFetch.mockResolvedValue({ ok: true, json: async () => ({ removed: 1, left: 0 }) });
  await expect(removeSpeechActsFromEcs(['act_1'])).resolves.toEqual({ removed: 1, left: 0 });
  const [url, options] = workspaceFetch.mock.calls[0];
  expect(url).toBe('https://ecs.example.edu/api/speech-acts/remove');
  expect(JSON.parse(options.body)).toEqual({ ids: ['act_1'] });
});

test('after the first Spin the removal says the line is still in ECS', async () => {
  workspaceFetch.mockResolvedValue({ ok: false, json: async () => ({ code: 'FACES_LOCKED', error: 'locked' }) });
  await expect(removeSpeechActsFromEcs(['act_1'])).rejects.toThrow(/locked after the first Spin, so this line is still in ECS/);
});

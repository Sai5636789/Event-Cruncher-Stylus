import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import RecordLines from './RecordLines';

// "Record your lines": the line list, choosing and deleting takes, recording with the countdown, and a take that
// could not be saved staying on this computer. The microphone and the recorder are fakes.
jest.mock('../project/workspaceFetch', () => ({ workspaceFetch: jest.fn(), workspaceUrl: url => url }));
jest.mock('./takeStore', () => ({ keepTake: jest.fn(async () => {}), dropTake: jest.fn(async () => {}), pendingTakes: jest.fn(async () => []) }));
const { workspaceFetch } = require('../project/workspaceFetch');
const store = require('./takeStore');

const script = { title: 'Neu in Gainesville', scenes: [{ id: 's1', title: 'Terrasse', lines: [{ id: 'l1' }, { id: 'l2' }] }] };
const take = (id, chosen, extra = {}) => ({ id, durationMs: 1500, chosen, outdated: false, source: 'ecs', createdAt: '2026-12-30T10:00:00Z', recordedText: '', ...extra });
const overview = lines => ({ version: 3, approved: true, recorded: lines.filter(l => l.status === 'recorded').length, total: lines.length, lines, outputs: { recording: true } });
const start = () => overview([
  { lineId: 'l1', speaker: 'Hans', text: 'Hallo! Was machst du heute?', status: 'recorded', takes: [take('t2', true), take('t1', false)] },
  { lineId: 'l2', speaker: 'Alice', text: 'Ich habe Bratwurst gegessen.', status: 'missing', takes: [] },
]);
let calls;
function setup(api = async (path, data, method) => { calls.push([path, data, method]); return start(); }) {
  calls = [];
  const onClose = jest.fn();
  render(<RecordLines project={{ id: 'p1', version: 3 }} script={script} build={{ slides: [{ lineId: 'l1', picture: 'pic1' }] }} audio={[{ lineId: 'l1', assetId: 'voice1' }]}
    api={api} assetUrl={id => `/asset/${id}`} onClose={onClose} />);
  return { onClose };
}
// A fake microphone and recorder: the recorder hands over one chunk of sound when it stops.
function fakeMicrophone() {
  const track = { stop: jest.fn() };
  navigator.mediaDevices = { getUserMedia: jest.fn(async () => ({ getTracks: () => [track] })), enumerateDevices: jest.fn(async () => []) };
  global.MediaRecorder = class {
    static isTypeSupported(type) { return type === 'audio/webm;codecs=opus'; }
    constructor(stream, options) { this.mimeType = options?.mimeType || 'audio/webm'; this.state = 'inactive'; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['sound'], { type: this.mimeType }) }); this.onstop(); }
  };
  return track;
}
beforeEach(() => {
  store.keepTake.mockImplementation(async () => {}); store.dropTake.mockImplementation(async () => {}); store.pendingTakes.mockImplementation(async () => []);
});
afterEach(() => { jest.useRealTimers(); delete global.MediaRecorder; });

test('lists every line with its status, and shows the slide, the words and the draft voice of the line', async () => {
  setup();
  const list = await screen.findByRole('list', { name: 'Lines' });
  expect(within(list).getAllByRole('button').map(b => b.textContent)).toEqual([
    'Hans Hallo! Was machst du heute?✓ recorded', 'Alice Ich habe Bratwurst gegessen.○ not recorded']);
  expect(screen.getByText('1 of 2 lines recorded')).toBeInTheDocument();
  expect(screen.getByText('„Hallo! Was machst du heute?“')).toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Slide of line 1' })).toHaveAttribute('src', '/asset/pic1');
  expect(screen.getByLabelText('Draft voice of this line')).toHaveAttribute('src', '/asset/voice1');
  expect(screen.getByText(/never sent to an AI service/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next line ▶' }));
  expect(screen.getByText(/No takes yet/)).toBeInTheDocument();
});

test('choosing and deleting a take', async () => {
  window.confirm = jest.fn(() => true);
  setup();
  const takes = await screen.findByRole('list', { name: 'Takes of this line' });
  expect(within(takes).getByRole('radio', { name: 'Take 2 · Used' })).toBeChecked();
  expect(within(takes).getByLabelText('Take 2')).toHaveAttribute('src', '/api/cycle1/projects/p1/takes/t2/audio');
  fireEvent.click(within(takes).getByRole('radio', { name: 'Take 1' }));
  await waitFor(() => expect(calls).toContainEqual(['/projects/p1/takes/t1/choose', {}, undefined]));
  fireEvent.click(within(takes).getAllByRole('button', { name: 'Delete' })[0]);
  await waitFor(() => expect(calls).toContainEqual(['/projects/p1/takes/t2', undefined, 'DELETE']));
});

test('a changed line asks to be recorded again', async () => {
  setup(async () => overview([{ lineId: 'l1', speaker: 'Hans', text: 'Hallo! Was machst du morgen?', status: 'outdated', takes: [take('t1', true, { outdated: true })] }]));
  expect(await screen.findByRole('note')).toHaveTextContent('This line was changed after you recorded it');
  expect(screen.getByText(/for the old words/)).toBeInTheDocument();
});

test('recording: a countdown, then Stop saves the take for this line and version; the microphone is released', async () => {
  const track = fakeMicrophone();
  workspaceFetch.mockImplementation(async () => ({ ok: true, status: 201, json: async () => ({ take: 't3', ...start() }) }));
  setup();
  await screen.findByRole('list', { name: 'Lines' });
  fireEvent.click(screen.getByRole('button', { name: 'Next line ▶' }));
  jest.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: '● Record' })); await act(async () => { await Promise.resolve(); });
  expect(screen.getByText('Starting in 3…')).toBeInTheDocument();
  await act(async () => { jest.advanceTimersByTime(3000); });
  const startedAt = Date.now();
  await act(async () => { jest.advanceTimersByTime(2000); });
  expect(screen.getByRole('timer')).toHaveTextContent('0:02 / 1:00');
  jest.spyOn(Date, 'now').mockReturnValue(startedAt + 2000);
  fireEvent.click(screen.getByRole('button', { name: '■ Stop' })); await act(async () => { await Promise.resolve(); });
  jest.useRealTimers(); Date.now.mockRestore?.();
  await waitFor(() => expect(workspaceFetch).toHaveBeenCalled());
  const [url, options] = workspaceFetch.mock.calls[0];
  expect(url).toBe('/api/cycle1/projects/p1/takes/line/l2');
  expect(options.method).toBe('POST');
  expect(options.body.get('version')).toBe('3');
  expect(options.body.get('audio').type).toBe('audio/webm;codecs=opus');
  expect(store.keepTake).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(store.dropTake).toHaveBeenCalledWith(store.keepTake.mock.calls[0][0].id));
  expect(track.stop).toHaveBeenCalled();
});

test('a take that could not be saved stays on this computer, with Save to try again', async () => {
  fakeMicrophone();
  workspaceFetch.mockImplementation(async () => { throw new Error('Your login has expired.'); });
  store.pendingTakes.mockImplementation(async () => store.keepTake.mock.calls.map(([t]) => t));
  setup();
  await screen.findByRole('list', { name: 'Lines' });
  jest.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: '● Record' })); await act(async () => { await Promise.resolve(); });
  await act(async () => { jest.advanceTimersByTime(3000); });
  const startedAt = Date.now();
  jest.spyOn(Date, 'now').mockReturnValue(startedAt + 1500);
  fireEvent.click(screen.getByRole('button', { name: '■ Stop' })); await act(async () => { await Promise.resolve(); });
  jest.useRealTimers(); Date.now.mockRestore?.();
  expect(await screen.findByRole('alert')).toHaveTextContent('Your take is kept on this computer');
  expect(store.dropTake).not.toHaveBeenCalled();
  const region = await screen.findByRole('region', { name: 'Takes not saved yet' });
  expect(within(region).getByRole('button', { name: 'Save' })).toBeEnabled();
});

test('a blocked microphone says how to allow it', async () => {
  fakeMicrophone();
  navigator.mediaDevices.getUserMedia = jest.fn(async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); });
  setup();
  await screen.findByRole('list', { name: 'Lines' });
  fireEvent.click(screen.getByRole('button', { name: '● Record' })); await act(async () => { await Promise.resolve(); });
  expect(screen.getByRole('alert')).toHaveTextContent('The microphone is blocked');
});

test('Escape and the ✕ close the window', async () => {
  const { onClose } = setup();
  await screen.findByRole('list', { name: 'Lines' });
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Close Record your lines' }));
  expect(onClose).toHaveBeenCalledTimes(2);
});

test('many takes being saved at once: the take waits its turn, shows its place in line, and is then saved by itself', async () => {
  fakeMicrophone();
  let calls = 0;
  workspaceFetch.mockImplementation(async () => (++calls === 1
    ? { ok: false, status: 429, json: async () => ({ error: 'Many recordings are being saved right now. Yours is number 7 in line; it is saved by itself.', retryAfter: 1, position: 7, queue: 'take', code: 'SERVICE_BUSY' }) }
    : { ok: true, status: 201, json: async () => ({ take: 't3', ...start() }) }));
  setup();
  await screen.findByRole('list', { name: 'Lines' });
  jest.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: '● Record' })); await act(async () => { await Promise.resolve(); });
  await act(async () => { jest.advanceTimersByTime(3000); });
  const startedAt = Date.now();
  jest.spyOn(Date, 'now').mockReturnValue(startedAt + 1500);
  fireEvent.click(screen.getByRole('button', { name: '■ Stop' })); await act(async () => { await Promise.resolve(); });
  Date.now.mockRestore?.();
  expect(await screen.findByText(/Yours is number 7 in line/)).toBeInTheDocument();
  for (let i = 0; i < 5; i++) await act(async () => { jest.advanceTimersByTime(500); await Promise.resolve(); });
  jest.useRealTimers();
  await waitFor(() => expect(store.dropTake).toHaveBeenCalled());
  expect(calls).toBe(2);
  expect(screen.queryByRole('alert')).toBeNull();
});

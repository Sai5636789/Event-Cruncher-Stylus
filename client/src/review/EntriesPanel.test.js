import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import EntriesPanel from './EntriesPanel';
import { workspaceFetch } from '../project/workspaceFetch';

jest.mock('../project/workspaceFetch', () => ({ workspaceFetch: jest.fn() }));
jest.mock('../spin/SpinTop', () => () => <div>spinning top</div>);

const questions = [
  { id: 'c:who', kind: 'contradiction', faces: ['who'], text: 'Do the sources disagree about who took part?' },
  { id: 'm:how+who', kind: 'complementarity', faces: ['how', 'who'], text: 'Do the sources fit together across How and Who?' },
];
const tags = { S: 'Supported by the sources', P: 'One side of a contested question', X: 'Conflicts with an agreed fact', U: 'Nothing to check' };
const base = { rule: 'on', assignment: { id: 'a', name: 'MEM', settings: { showMeter: true } }, questions, tags, mapReady: true, gaps: [], mapNotes: [], disagreements: [] };
const state = (entries, extra = {}) => ({ ...base, entries, counts: { links: 0, mass: 0, knocks: 0 }, ...extra });
const reply = body => Promise.resolve({ ok: true, json: async () => body });
afterEach(() => workspaceFetch.mockReset());

test('shows a disagreement in the log and lets the student settle it', async () => {
  const entry = { id: 'e1', text: 'Die Brücke fiel.', q: 'c:who', verdict: 'P', proposal: { q: 'm:how+who', verdict: 'S', reason: 'It joins how and who.' } };
  workspaceFetch.mockImplementation((url, options) => {
    if (url === '/api/entries') return reply(state([entry], { disagreements: ['e1'] }));
    expect(url).toBe('/api/entries/e1/settle');
    expect(JSON.parse(options.body)).toEqual({ choice: 'engine' });
    return reply(state([{ ...entry, q: 'm:how+who', verdict: 'S', settled: true }]));
  });
  render(<EntriesPanel />);
  await screen.findByText('Differs');
  expect(screen.getByText(/It joins how and who/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Use Engine 2’s tags' }));
  await screen.findByText('Settled');
  expect(screen.queryByText('Differs')).toBeNull();
});

test('only verdicts that fit the question are offered, and saving sends the tags', async () => {
  let saved;
  workspaceFetch.mockImplementation((url, options) => {
    if (options?.method === 'PUT') { saved = JSON.parse(options.body).entries; return reply(state([{ id: 'n1', ...saved[0] }])); }
    return reply(state([]));
  });
  render(<EntriesPanel />);
  await screen.findByRole('button', { name: 'Add entry' });
  fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  fireEvent.change(screen.getByLabelText('Entry 1'), { target: { value: 'Zwei Berichte.' } });
  fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'c:who' } });
  const verdicts = [...screen.getByLabelText('How it stands').options].map(option => option.value);
  expect(verdicts).toEqual(['P', 'X', 'U']);
  expect(screen.getByLabelText('How it stands').value).toBe('P');
  fireEvent.click(screen.getByRole('button', { name: 'Save entries' }));
  await waitFor(() => expect(saved).toEqual([{ id: null, text: 'Zwei Berichte.', q: 'c:who', verdict: 'P' }]));
});

test('gaps and corpus-map notes appear in the log', async () => {
  const entry = { id: 'e1', text: 'Nur eine Seite.', q: 'c:who', verdict: 'P' };
  workspaceFetch.mockImplementation(() => reply(state([entry], { gaps: [{ question: 'c:who', text: questions[0].text, message: 'Only one side of this contested question is shown.' }], mapNotes: [{ id: 'e1', message: 'Not in the corpus map.' }] })));
  render(<EntriesPanel />);
  await screen.findByText('Gap');
  expect(screen.getByText(/Only one side/)).toBeTruthy();
  expect(screen.getByText(/Not in the corpus map/)).toBeTruthy();
});

test('keeping your own tags needs a written reason, which is then sent and shown', async () => {
  const entry = { id: 'e1', text: 'Die Brücke fiel.', q: 'c:who', verdict: 'P', proposal: { q: 'm:how+who', verdict: 'S', reason: 'It joins how and who.' } };
  let sent;
  workspaceFetch.mockImplementation((url, options) => {
    if (url === '/api/entries') return reply(state([entry], { disagreements: ['e1'] }));
    sent = JSON.parse(options.body);
    return reply(state([{ ...entry, settled: true, settleNote: sent.note }]));
  });
  render(<EntriesPanel />);
  await screen.findByText('Differs');
  const keep = screen.getByRole('button', { name: 'Keep my tags' });
  expect(keep.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/Reason for keeping/), { target: { value: 'ok' } });
  expect(screen.getByRole('button', { name: 'Keep my tags' }).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/Reason for keeping/), { target: { value: 'The sources name them.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Keep my tags' }));
  await screen.findByText('Settled');
  expect(sent).toEqual({ choice: 'mine', note: 'The sources name them.' });
  expect(screen.getByText('The sources name them.')).toBeTruthy();
});

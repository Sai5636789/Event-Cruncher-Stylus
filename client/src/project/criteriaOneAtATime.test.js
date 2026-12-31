import React from 'react';
import { randomUUID } from 'crypto';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import UnderTheHood from './UnderTheHood';

// Item 5: Regenerate one criterion with Keep or Discard, Generate fills only empty worksheets,
// and the Corpus Space with one Prompt window under it.
jest.mock('./HoodCard', () => {
  const React = require('react');
  return function OpenCard({ title, startOpen, children, ...rest }) { return React.createElement('section', rest, children); };
});

const empty = () => ({ who: [], what: [], where: [], when: [], how: [], why: [] });
const response = (data, ok = true, status = 200) => Promise.resolve({ ok, status, json: async () => data });
const originalFetch = global.fetch, originalCrypto = global.crypto;
beforeEach(() => { global.crypto = { randomUUID }; });
afterEach(() => { global.crypto = originalCrypto; global.fetch = originalFetch; });

function open(settings, routes = {}) {
  const calls = [];
  global.fetch = jest.fn((url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : undefined });
    if (routes[url]) return routes[url](calls[calls.length - 1].body);
    if (url === '/api/admin/project-settings/corpus') return response({ files: [] });
    if (url === '/api/admin/assignments') return response({ assignments: [] });
    if (url === '/api/admin/corpus-map') return response({ questions: [], answers: {} });
    return response({ project: { name: 'ECS Workspace' }, settings, revision: 1 });
  });
  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><UnderTheHood /></MemoryRouter>);
  return calls;
}
const base = criteria => ({ criteria: { ...empty(), ...criteria }, sourceMaterial: 'Alice ist neu in Gainesville.', vocabulary: [], adminInstructions: 'A2 Deutsch.', criteriaInstructions: 'Kurze Fragen.', generation: { questions: 2, descriptions: 1 } });

test('Regenerate: one new criterion of the same kind; Keep puts it in place, Discard keeps the old text', async () => {
  const calls = open(base({ who: [{ id: 'w1', text: 'Wer ist Alice?', visible: false }, { id: 'w2', text: 'Alice ist Studentin.', visible: true }] }), {
    '/api/admin/project-settings/regenerate': body => response({ face: body.face, criterionId: body.criterionId,
      suggestion: body.criterionId === 'w1' ? { id: 'n1', kind: 'question', text: 'Woher kommt Alice?' } : { id: 'n2', kind: 'description', text: 'Alice wohnt in Gainesville.' } }),
  });
  await screen.findByLabelText('Who criterion 1');
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate who criterion 1' }));
  const box = await screen.findByRole('group', { name: 'Replacement for who criterion 1' });
  const sent = calls.find(c => c.url === '/api/admin/project-settings/regenerate').body;
  expect([sent.face, sent.criterionId, sent.settings.criteriaInstructions]).toEqual(['who', 'w1', 'Kurze Fragen.']);
  expect(within(box).getByText('New question for Who (pure)')).toBeInTheDocument();
  expect(within(box).getByText(/Keep puts it in place of the question above/)).toBeInTheDocument();
  expect(screen.getByLabelText('Who criterion 1')).toHaveValue('Wer ist Alice?');   // nothing changes before Keep
  fireEvent.click(within(box).getByRole('button', { name: 'Keep' }));
  expect(screen.getByLabelText('Who criterion 1')).toHaveValue('Woher kommt Alice?');
  expect(screen.getAllByRole('checkbox', { name: 'Show to students' })[0]).not.toBeChecked();   // same place, same setting
  expect(screen.getByText('Unsaved changes')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Regenerate who criterion 2' }));
  const second = await screen.findByRole('group', { name: 'Replacement for who criterion 2' });
  fireEvent.click(within(second).getByRole('button', { name: 'Discard' }));
  expect(screen.queryByRole('group', { name: /Replacement for/ })).toBeNull();
  expect(screen.getByLabelText('Who criterion 2')).toHaveValue('Alice ist Studentin.');
});

test('Regenerate that finds nothing shows why, and the criterion stays', async () => {
  open(base({ who: [{ id: 'w1', text: 'Wer ist Alice?', visible: true }] }), {
    '/api/admin/project-settings/regenerate': () => response({ error: 'No new question could be confirmed for Who. Try again, or edit the criterion yourself. Your criterion has not changed.' }, false, 422),
  });
  await screen.findByLabelText('Who criterion 1');
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate who criterion 1' }));
  expect(await screen.findByText(/No new question could be confirmed for Who/)).toBeInTheDocument();
  expect(screen.getByLabelText('Who criterion 1')).toHaveValue('Wer ist Alice?');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Regenerate who criterion 1' })).toBeEnabled());
});

test('Generate names the empty worksheets it fills, and is off when all six have criteria', async () => {
  const filled = Object.fromEntries(['who', 'what', 'where', 'when', 'how'].map(face => [face, [{ id: face, text: `Frage ${face}?`, visible: true }]]));
  const calls = open(base(filled), {
    '/api/admin/project-settings/generate': () => response({ faces: ['why'], notices: [], criteria: { ...empty(), why: [{ id: 's1', kind: 'question', text: 'Warum kommt Alice?' }] } }),
  });
  expect(await screen.findByText('Fills: Why')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Generate 5W1H criteria' }));
  expect(await screen.findByText('Warum kommt Alice?')).toBeInTheDocument();   // the Why worksheet opens with its suggestion
  expect(calls.find(c => c.url === '/api/admin/project-settings/generate').body.settings.criteria.who).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Keep suggestion' }));
  expect(screen.getByRole('button', { name: 'Generate 5W1H criteria' })).toBeDisabled();
  expect(screen.getAllByText(/All six worksheets have criteria/).length).toBeGreaterThan(0);
});

test('the Corpus Space has one Prompt window under it with both prompts', async () => {
  open(base({}));
  expect(await screen.findByRole('heading', { name: 'Corpus Space' })).toBeInTheDocument();
  expect(screen.queryByText('Corpus-level Data Input')).toBeNull();
  const prompts = screen.getByRole('region', { name: 'Prompt window' });
  expect(within(prompts).getByLabelText('For the criteria')).toHaveValue('Kurze Fragen.');
  expect(within(prompts).getByLabelText('For the script and draft')).toHaveValue('A2 Deutsch.');
  // In page order: Corpus Space, then the Prompt window, then Generate.
  const headings = screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent);
  expect(headings.indexOf('Prompt window')).toBe(headings.indexOf('Corpus Space') + 1);
  expect(headings.indexOf('Generate 5W1H criteria')).toBe(headings.indexOf('Prompt window') + 1);
});

test("Rule OFF: each criterion has a Room among its face's six (never itself or its opposite), saved with the criteria", async () => {
  const calls = open(base({ who: [{ id: 'w1', text: 'Wer ist Alice?', visible: true }, { id: 'w2', text: 'Wer hilft ihr?', visible: true, place: 'inverse' }] }));
  const room = await screen.findByRole('combobox', { name: 'Room of who criterion 1' });
  expect(room).toHaveValue('pure');
  expect(screen.getByRole('combobox', { name: 'Room of who criterion 2' })).toHaveValue('inverse');
  expect(within(room).getAllByRole('option').map(option => option.textContent)).toEqual(['Who (pure)', 'Who + When', 'Who + Where', 'Who + Why', 'Who + How', 'Who inverse']);
  fireEvent.change(room, { target: { value: 'why' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Room of who criterion 2' }), { target: { value: 'pure' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
  await waitFor(() => expect(calls.some(call => call.url === '/api/admin/project-settings' && call.body)).toBe(true));
  const saved = calls.find(call => call.url === '/api/admin/project-settings' && call.body).body.settings.criteria.who;
  expect(saved[0].place).toBe('why');
  expect('place' in saved[1]).toBe(false);          // pure is the default: not stored
});

test('Regenerate with no corpus says so under that criterion, without asking the AI', async () => {
  const calls = open({ ...base({ who: [{ id: 'w1', text: 'Wer ist Alice?', visible: true }] }), sourceMaterial: '' });
  await screen.findByLabelText('Who criterion 1');
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate who criterion 1' }));
  const note = await screen.findByText(/tick the checkbox beside an uploaded file in the Corpus Space, then regenerate/);
  expect(screen.getByLabelText('Who criterion 1').compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();   // under the criterion
  expect(calls.some(c => c.url === '/api/admin/project-settings/regenerate')).toBe(false);
});

test('Rule OFF: Regenerate sends the room chosen just now, and the new question says which room it is for', async () => {
  const calls = open(base({ who: [{ id: 'w1', text: 'Wer ist Alice?', visible: true }] }), {
    '/api/admin/project-settings/regenerate': body => response({ face: body.face, criterionId: body.criterionId, suggestion: { id: 'n1', kind: 'question', text: 'Wer trifft Alice wo?' } }),
  });
  await screen.findByLabelText('Who criterion 1');
  fireEvent.change(screen.getByLabelText('Room of who criterion 1'), { target: { value: 'where' } });
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate who criterion 1' }));
  const box = await screen.findByRole('group', { name: 'Replacement for who criterion 1' });
  expect(calls.find(c => c.url === '/api/admin/project-settings/regenerate').body.settings.criteria.who[0].place).toBe('where');
  expect(within(box).getByText('New question for Who + Where')).toBeInTheDocument();
});

test('generation notes show once, under Generate, and the × dismisses them', async () => {
  const filled = Object.fromEntries(['who', 'what', 'where', 'when', 'how'].map(face => [face, [{ id: face, text: `Frage ${face}?`, visible: true }]]));
  const note = 'Why: 1 of 3 suggestions passed review. 1 question(s) and 1 description(s) were withheld because they were missing, duplicated, or could not be confirmed in this category. You can edit or add criteria manually.';
  open(base(filled), {
    '/api/admin/project-settings/generate': () => response({ faces: ['why'], notices: [note], criteria: { ...empty(), why: [{ id: 's1', kind: 'question', text: 'Warum kommt Alice?' }] } }),
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Generate 5W1H criteria' }));
  const notes = await screen.findByRole('status', { name: 'Generation notes' });
  expect(screen.getAllByText(note)).toHaveLength(1);
  fireEvent.click(within(notes).getByRole('button', { name: 'Dismiss these notes' }));
  expect(screen.queryByText(note)).toBeNull();
  expect(screen.getByText('Warum kommt Alice?')).toBeInTheDocument();   // the suggestions stay
});

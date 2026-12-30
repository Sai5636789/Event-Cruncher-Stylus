import React, { createRef } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Cycle1Workspace from './Cycle1Workspace';
import { describeEntry } from './changeLog';
import { skitLogSection } from '../review/reportBuilders';

// Simulation type 1: the Spin button opens the Narrative workspace instead of the Skit workspace.
jest.mock('../project/workspaceFetch', () => ({ workspaceFetch: jest.fn(), workspaceUrl: url => url }));
jest.mock('../project/recordingTab', () => ({ getRecordingContext: () => 'tab-1' }));
jest.mock('../review/ReviewPanel', () => ({ runKey }) => <div>Engine 2 panel, run {runKey}</div>);
jest.mock('./ScriptFirstPanel', () => () => null);
jest.mock('./FinalizePanel', () => () => null);
const { workspaceFetch } = require('../project/workspaceFetch');

const narrative = { kind: 'narrative', title: 'Ein Tag in Gainesville', sections: [
  { id: 'section_a', order: 1, heading: 'Am Morgen', paragraphs: ['Hans wacht auf.', 'Er trinkt Kaffee.'], picture: 'a sunny campus', imageId: null },
  { id: 'section_b', order: 2, heading: 'Am Abend', paragraphs: ['Alle essen zusammen.'], picture: 'a dinner', imageId: 1 },
] };
const outputs = { type: 1, pptx: false, mp4: false, report: true, recording: false };
const summary = (over = {}) => ({ outputs, project: { id: 'p1', title: narrative.title, version: 1, approvedVersion: null, busy: false }, narrative, words: 130,
  pictures: [{ sectionId: 'section_a', source: 'drawn', status: 'missing' }, { sectionId: 'section_b', source: 'student', status: 'ready' }],
  build: { approved: false, total: 2, ready: 1, failed: 0, images: true, docx: null, pdf: null, done: false }, ...over });
const json = body => ({ ok: true, status: 200, json: async () => body });

let routes, calls;
// The test browser has no crypto; the real one gives every Spin its own request id.
beforeAll(() => { if (!global.crypto?.randomUUID) Object.defineProperty(global, 'crypto', { configurable: true, value: { randomUUID: () => require('crypto').randomUUID() } }); });
beforeEach(() => {
  calls = [];
  routes = { 'GET /api/cycle1/current': () => ({ outputs, project: null }), 'GET /api/narrative/current': () => ({ outputs, project: null, narrative: null }) };
  workspaceFetch.mockImplementation(async (path, options = {}) => {
    const key = `${options.method || 'GET'} ${path}`;
    calls.push({ key, body: options.body ? JSON.parse(options.body) : undefined });
    const handler = routes[key];
    if (!handler) return { ok: false, status: 404, json: async () => ({ error: `no route ${key}` }) };
    return json(handler(calls[calls.length - 1].body));
  });
});
async function mount() {
  const ref = createRef(), drafts = [];
  render(<Cycle1Workspace ref={ref} beforeSpin={async () => {}} onSpinAnimation={() => {}} onDraftStateChange={state => drafts.push(state)} />);
  await waitFor(() => expect(drafts.some(d => d.narrative)).toBe(true));
  return { ref, drafts };
}

test('a type 1 course: Spin writes a narrative, shown with its pictures, and nothing about PowerPoint', async () => {
  routes['POST /api/narrative/spin'] = () => summary();
  routes['GET /api/narrative/projects/p1/versions'] = () => ({ current: 1, you: 1, versions: [{ version: 1, approved: false, editorId: 1, editedAt: '2026-12-30T10:00:00Z', title: narrative.title, docx: null, pdf: null }] });
  const { ref, drafts } = await mount();
  await act(async () => { ref.current.spin(); });
  await screen.findByRole('dialog', { name: 'Narrative workspace' });
  await screen.findByText('Hans wacht auf.');
  expect(calls.find(c => c.key === 'POST /api/narrative/spin').body.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(screen.getByRole('img', { name: 'a dinner' })).toHaveAttribute('src', expect.stringContaining('/api/narrative/projects/p1/pictures/section_b'));
  expect(screen.getByText(/drawn after you approve/)).toBeInTheDocument();
  expect(screen.queryByText(/PowerPoint/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Approve narrative' })).toBeInTheDocument();
  expect(drafts[drafts.length - 1]).toMatchObject({ hasDraft: true, approved: false, pptx: false, narrative: true });
  // One Spin, one report: Engine 2 starts by itself, with no Run Engine 2 button.
  expect(screen.getByText('Engine 2 panel, run 1')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Engine 2 is writing its report');
  expect(screen.queryByRole('button', { name: 'Run Engine 2' })).toBeNull();
});

test('edit: every section can be changed with a reason, and the save sends the whole narrative', async () => {
  routes['GET /api/narrative/current'] = () => summary();
  routes['POST /api/narrative/projects/p1/edit'] = () => summary({ project: { id: 'p1', title: narrative.title, version: 2, approvedVersion: null, busy: false } });
  routes['GET /api/narrative/projects/p1/versions'] = () => ({ current: 1, you: 1, versions: [] });
  const { ref } = await mount();
  await act(async () => { ref.current.spin(); });
  fireEvent.click(await screen.findByRole('button', { name: 'Edit narrative' }));
  const texts = screen.getAllByLabelText('Text');
  expect(texts[0]).toHaveValue('Hans wacht auf.\n\nEr trinkt Kaffee.');
  // The student's own picture has no description to edit.
  expect(screen.getAllByLabelText(/Picture description/)).toHaveLength(1);
  fireEvent.change(screen.getAllByLabelText('Heading')[1], { target: { value: 'Am späten Abend' } });
  fireEvent.change(screen.getByLabelText(/Why did you make/), { target: { value: 'genauer' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText('Saved as version 2.');
  const sent = calls.find(c => c.key === 'POST /api/narrative/projects/p1/edit').body;
  expect(sent).toMatchObject({ version: 1, title: narrative.title, note: 'genauer' });
  expect(sent.sections[1]).toEqual({ id: 'section_b', heading: 'Am späten Abend', text: 'Alle essen zusammen.', picture: 'a dinner' });
});

test('approved: Make Word and PDF draws the pictures a step at a time, then offers both downloads', async () => {
  const approved = { project: { id: 'p1', title: narrative.title, version: 1, approvedVersion: 1, busy: false } };
  routes['GET /api/narrative/current'] = () => summary(approved);
  routes['GET /api/narrative/projects/p1/versions'] = () => ({ current: 1, you: 1, versions: [] });
  let step = 0;
  routes['POST /api/narrative/projects/p1/build'] = () => (++step === 1
    ? summary({ ...approved, pictures: [{ sectionId: 'section_a', source: 'drawn', status: 'ready' }, { sectionId: 'section_b', source: 'student', status: 'ready' }], build: { approved: true, total: 2, ready: 2, failed: 0, images: true, docx: null, pdf: null, done: false } })
    : summary({ ...approved, pictures: [{ sectionId: 'section_a', source: 'drawn', status: 'ready' }, { sectionId: 'section_b', source: 'student', status: 'ready' }], build: { approved: true, total: 2, ready: 2, failed: 0, images: true, docx: 'd1', pdf: 'f1', done: true } }));
  const { ref } = await mount();
  await act(async () => { ref.current.spin(); });
  fireEvent.click(await screen.findByRole('button', { name: 'Make Word and PDF' }));
  await screen.findByText('The Word and PDF files are ready.');
  expect(step).toBe(2);
  expect(screen.getByRole('link', { name: 'Download Word' })).toHaveAttribute('href', '/api/narrative/projects/p1/assets/d1');
  expect(screen.getByRole('link', { name: 'Open the PDF' })).toHaveAttribute('href', '/api/narrative/projects/p1/assets/f1?preview=1');
  expect(screen.getAllByRole('img')).toHaveLength(2);
  // The toolbar's PowerPoint button has nothing to open here.
  await act(async () => { ref.current.createPowerPoint(); });
  expect(screen.getByRole('alert')).toHaveTextContent('there is no PowerPoint');
});

test('the log and the report say narrative', () => {
  expect(describeEntry({ action: 'approve' }, 'narrative')).toBe('Approved the narrative');
  expect(describeEntry({ action: 'edit', slide: 'Section 2: Im Park', field: 'paragraphs', before: 'a', after: 'b' })).toBe('Section 2: Im Park: text “a” → “b”');
  const html = skitLogSection({ kind: 'narrative', entries: [{ action: 'approve', editorId: 1, version: 1, at: '2026-12-30T10:00:00Z' }] });
  expect(html).toContain('<h2>Narrative changes</h2>'); expect(html).toContain('Approved the narrative');
});

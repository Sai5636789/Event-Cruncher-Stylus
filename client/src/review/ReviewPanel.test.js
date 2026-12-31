import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ReviewPanel from './ReviewPanel';
import { workspaceFetch } from '../project/workspaceFetch';

jest.mock('../project/workspaceFetch', () => ({ workspaceFetch: jest.fn() }));
jest.mock('../spin/SpinTop', () => () => <div>spinning top</div>);
jest.mock('./EntriesPanel', () => () => <div>entries panel</div>);
jest.mock('./RequirementsChecklist', () => () => null);

const reply = body => Promise.resolve({ ok: true, json: async () => body });
const settings = { showMeter: true, partialAsMass: 0.5 };
const item = (extra = {}) => ({ id: 'who:a', face: 'who', text: 'Name the people', verdict: 'wrong', effect: 'mass+knock', finding: 'Contradicts the text.', ...extra });
const result = items => ({ assignment: { id: 'a1', name: 'Skit', rule: 'off', settings }, items, counts: { done: 0, partial: 0, missing: 0, wrong: 1, links: 0, mass: 1, knocks: 1 }, checkedAt: 'now' });
afterEach(() => workspaceFetch.mockReset());

function setup(handlers) {
  workspaceFetch.mockImplementation((url, options) => {
    if (handlers[url]) return handlers[url](options);
    if (url === '/api/assignments') return reply({ assignments: [{ id: 'a1', name: 'Skit', rule: 'off' }] });
    if (url === '/api/workspace/assignment') return reply({ assignment: { id: 'a1', name: 'Skit', rule: 'off', version: 1, settings } });
    if (url === '/api/review/checks') return reply({ problems: [] });
    throw new Error('unexpected ' + url);
  });
}

test('findings that need attention are listed first and the student can overrule one, but only with a reason', async () => {
  let sent;
  setup({
    '/api/engine2/result': () => reply({ result: result([item()]), stale: false }),
    '/api/engine2/override': options => { sent = JSON.parse(options.body); return reply({ result: result([item({ verdict: 'done', engineVerdict: 'wrong', overridden: true, note: sent.note })]) }); },
  });
  render(<ReviewPanel />);
  await screen.findByRole('region', { name: 'Needs attention' });
  fireEvent.change(await screen.findByLabelText(/Your decision/), { target: { value: 'done' } });
  const save = screen.getByRole('button', { name: 'Save decision' });
  expect(save.disabled).toBe(true);                                         // no reason yet: nothing is sent
  expect(sent).toBeUndefined();
  fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'abc' } });
  expect(screen.getByRole('button', { name: 'Save decision' }).disabled).toBe(true);   // too short
  fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'The text names them this way.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save decision' }));
  await waitFor(() => expect(sent).toEqual({ itemId: 'who:a', verdict: 'done', note: 'The text names them this way.' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Needs attention' })).toBeNull());   // now "done", nothing needs attention
  expect(screen.getByLabelText(/Reason/).value).toBe('The text names them this way.');
});

test('link and image problems are shown, and the report can be downloaded', async () => {
  setup({
    '/api/engine2/result': () => reply({ result: result([item()]), stale: false }),
    '/api/review/checks': () => reply({ problems: [{ face: 'who', kind: 'link', subject: 'http://x.org', problem: 'It uses http, not https.' }] }),
  });
  render(<ReviewPanel />);
  await screen.findByRole('region', { name: 'Links and images' });
  expect(screen.getByText(/It uses http, not https/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Download report' })).toBeTruthy();
});

test('the Spin runs the check: nothing is called until the run key goes up; reopening the window (a new panel, same key) never runs it twice', async () => {
  let checks = 0;
  setup({
    '/api/engine2/result': () => reply({ result: null, stale: false }),
    '/api/engine2/check': () => { checks++; return reply({ result: result([item()]), stale: false }); },
  });
  const ran = { current: 0 };
  const { rerender, unmount } = render(<ReviewPanel compact runKey={0} ranKeyRef={ran} />);
  await screen.findByText(/Your report appears here after the Spin/);
  expect(screen.queryByLabelText(/Assignment/)).toBeNull();                 // no assignment chooser in the workspace
  expect(checks).toBe(0);                                                   // never runs by itself
  rerender(<ReviewPanel compact runKey={1} ranKeyRef={ran} />);             // a Spin
  await screen.findByText('spinning top');
  expect(checks).toBe(1);
  rerender(<ReviewPanel compact runKey={1} ranKeyRef={ran} />);             // a re-render alone does not call the API again
  unmount();
  render(<ReviewPanel compact runKey={1} ranKeyRef={ran} />);               // the workspace window opened again
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled());
  expect(checks).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));     // after edits, the student checks again
  await waitFor(() => expect(checks).toBe(2));
});

test('Report Part 1 as hints or off: no explanations, and the student is told why', async () => {
  const hinted = { ...result([item({ verdict: 'wrong' })]), detail: 'hints' };
  delete hinted.items[0].finding;
  setup({ '/api/engine2/result': () => reply({ result: hinted, stale: false }) });
  const { unmount } = render(<ReviewPanel compact runKey={0} />);
  await screen.findByText(/Your instructor shows hints/);
  expect(screen.getByText(/Look at this point again\./)).toBeTruthy();
  unmount();
  setup({ '/api/engine2/result': () => reply({ result: { ...result([]), detail: 'off' }, stale: false }) });
  render(<ReviewPanel compact runKey={0} />);
  await screen.findByText(/turned off the findings/);
});

test("Rule OFF: the 36-room top's report is shown, with each finding's room and the faces still without a filled room", async () => {
  const top = { ready_to_generate: false, faces_without_entry: ['Why'], state: 'Untrued', strain_percent: 75, report: { heavier_toward: ['How'], places_still_empty: ['Why / pure'], places_with_wrong_facts: ['Who / pure'], wrong_facts: 1 } };
  setup({ '/api/engine2/result': () => reply({ result: { ...result([item({ place: 'where' })]), top, detail: 'full' }, stale: false }) });
  render(<ReviewPanel />);
  expect(await screen.findByText(/Still no filled room in: Why\?/)).toBeTruthy();
  expect(screen.getByText(/heavier toward How\?/)).toBeTruthy();
  expect(screen.getByText(/Rooms still empty: Why \/ pure/)).toBeTruthy();
  expect(screen.getByText(/Wrong facts \(1\) in: Who \/ pure/)).toBeTruthy();
  expect(screen.getByText(/room Who \+ Where/)).toBeTruthy();
});

test('Rule OFF: a face without a filled room lists its unanswered questions', async () => {
  const top = { ready_to_generate: false, faces_without_entry: ['When'], state: 'Untrued', strain_percent: 40, report: {} };
  const items = [item({ id: 'when:1', face: 'when', verdict: 'missing', text: 'When does John arrive in Berlin?' }), item({ id: 'when:2', face: 'when', verdict: 'partial', text: 'When do they leave?' })];
  setup({ '/api/engine2/result': () => reply({ result: { ...result(items), top, detail: 'hints' }, stale: false }) });
  render(<ReviewPanel />);
  const list = await screen.findByRole('list', { name: 'Questions to answer' });
  expect(list.textContent).toBe('When? “When does John arrive in Berlin?”');
});

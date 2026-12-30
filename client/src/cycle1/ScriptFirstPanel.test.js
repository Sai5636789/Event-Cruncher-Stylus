import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ScriptFirstPanel from './ScriptFirstPanel';
import { workspaceFetch } from '../project/workspaceFetch';

jest.mock('../project/workspaceFetch', () => ({ workspaceFetch: jest.fn() }));
const reply = (body, ok = true) => Promise.resolve({ ok, json: async () => body });
const state = (extra = {}) => ({ hold: true, minScriptLines: 2, lines: [{ id: 'a1', speaker: 'Hans', text: 'Hallo!' }, { id: 'a2', speaker: 'Alice', text: 'Guten Tag.' }],
  speakers: ['Hans', 'Alice'], problems: [], ready: true, built: false, complete: false, stale: false, ...extra });
afterEach(() => workspaceFetch.mockReset());

test('builds the script, marks it complete, and tells the workspace when the Spin may go ahead', async () => {
  const gates = [], posts = [];
  workspaceFetch.mockImplementation((url, options) => {
    if (!options?.method) return reply(state());
    posts.push(url);
    return reply(url === '/api/script/build' ? state({ built: true }) : state({ built: true, complete: true }));
  });
  render(<ScriptFirstPanel onGate={message => gates.push(message)} />);
  await screen.findByText('Script not built yet');
  expect(gates.at(-1)).toMatch(/requires a complete script/);                       // the hold applies until it is complete
  expect(screen.getByRole('button', { name: 'Mark script complete' }).disabled).toBe(true);   // not built yet
  fireEvent.click(screen.getByRole('button', { name: 'Build script from Speech Acts' }));
  await screen.findByText('Script built, not marked complete');
  fireEvent.click(screen.getByRole('button', { name: 'Mark script complete' }));
  await screen.findByText('Script complete');
  expect(posts).toEqual(['/api/script/build', '/api/script/complete']);
  expect(gates.at(-1)).toBe('');
  expect(screen.getByRole('button', { name: 'Reopen script' })).toBeTruthy();
});

test('shows why the script cannot be built while the instructor holds the Spin', async () => {
  workspaceFetch.mockImplementation(() => reply(state({ ready: false, lines: [], speakers: [], problems: ['Write at least 2 Speech Acts (you have 0).'] })));
  render(<ScriptFirstPanel onGate={() => {}} />);
  await screen.findByText(/Write at least 2 Speech Acts/);
  expect(screen.getByRole('button', { name: 'Build script from Speech Acts' }).disabled).toBe(true);
});

test('without the instructor hold the Script section is hidden and never gates the Spin', async () => {
  const gates = [];
  workspaceFetch.mockImplementation(() => reply(state({ hold: false })));
  render(<ScriptFirstPanel onGate={message => gates.push(message)} />);
  await waitFor(() => expect(gates.at(-1)).toBe(''));
  expect(screen.queryByRole('region', { name: 'Script from your Speech Acts' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Build script from Speech Acts' })).not.toBeInTheDocument();
});

test('on the What? face: Generate Script saves the faces first, asks before replacing Speech Acts, and shows what to do next', async () => {
  const order = [];
  workspaceFetch.mockImplementation((url, options) => {
    if (!options?.method) return reply(state({ hold: false }));
    order.push(url);
    return reply({ ...state({ hold: false, built: true }), generated: 8 });
  });
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  render(<ScriptFirstPanel place="face" beforeGenerate={async () => { order.push('save faces'); }} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate Script' }));
  await screen.findByText(/Your script has 8 lines/);
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/replaces your 2 Speech Act/));
  expect(order).toEqual(['save faces', '/api/script/generate']);
  expect(screen.getByText('Script built, not marked complete')).toBeTruthy();
  confirm.mockRestore();
});

test('Generate Script names the empty faces the server reports, and a locked or narrative draft offers no script to write', async () => {
  workspaceFetch.mockImplementation((url, options) => (!options?.method ? reply(state({ hold: false, lines: [], speakers: [] }))
    : reply({ error: 'Still empty: When?, Why?. Write at least 5 words or attach a file in every face before the Spin.', code: 'FACES_EMPTY', missing: ['when', 'why'] }, false)));
  const { unmount } = render(<ScriptFirstPanel place="face" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate Script' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Still empty: When?, Why?.');
  unmount();

  workspaceFetch.mockImplementation(() => reply(state({ hold: false, locked: true, complete: true })));
  const view = render(<ScriptFirstPanel place="face" />);
  await screen.findByText(/locked with your faces/);
  expect(screen.queryByRole('button', { name: 'Generate Script' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Reopen script' })).toBeTruthy();   // reopening lets the Spin write new lines
  view.unmount();

  workspaceFetch.mockImplementation(() => reply(state({ hold: true, narrative: true })));
  const { container } = render(<ScriptFirstPanel place="face" />);
  await waitFor(() => expect(workspaceFetch).toHaveBeenCalled());
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(container.innerHTML).toBe('');
});

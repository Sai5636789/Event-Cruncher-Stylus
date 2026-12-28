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

test('shows why the script cannot be built, and never gates when the instructor has no hold', async () => {
  const gates = [];
  workspaceFetch.mockImplementation(() => reply(state({ hold: false, ready: false, lines: [], speakers: [], problems: ['Write at least 2 Speech Acts (you have 0).'] })));
  render(<ScriptFirstPanel onGate={message => gates.push(message)} />);
  await screen.findByText(/Write at least 2 Speech Acts/);
  expect(screen.getByRole('button', { name: 'Build script from Speech Acts' }).disabled).toBe(true);
  await waitFor(() => expect(gates.at(-1)).toBe(''));
});

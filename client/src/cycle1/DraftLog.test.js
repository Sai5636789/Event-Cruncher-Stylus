import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import DraftLog, { loadFullLog } from './DraftLog';
import { fullLogSection } from '../review/reportBuilders';

// Item 6: the full log of a draft, read only, with filters, older pages and the full before/after text.
jest.mock('../project/workspaceFetch', () => ({ workspaceFetch: jest.fn() }));
const { workspaceFetch } = require('../project/workspaceFetch');
const at = '2026-12-30T15:08:00Z';
const entries = [
  { id: 'a9', kind: 'activity', area: 'recordings', action: 'recorded', label: 'Hallo, ich bin Alice.', note: '6.2 s', editorId: 7, version: 2, at },
  { id: 's3', kind: 'skit', area: 'draft', action: 'spin', after: 'Neue Freunde', editorId: 7, version: 1, at },
  { id: 'a8', kind: 'activity', area: 'report', action: 'verdict', label: 'Wer ist Alice?', before: 'wrong', after: 'done', note: 'Alice steht im Text.', editorId: 7, at },
  { id: 'a2', kind: 'activity', area: 'faces', action: 'answer', target: 'who', label: 'Who?', before: 'Hans und Alice.', after: 'Hans, Florian und Alice.', editorId: 7, at },
];
const reply = body => ({ ok: true, status: 200, json: async () => body });
let calls;
beforeEach(() => {
  calls = [];
  workspaceFetch.mockImplementation(async url => {
    calls.push(url);
    if (url.includes('cursor=c1')) return reply({ entries: [{ id: 'a1', kind: 'activity', area: 'faces', action: 'file-added', label: 'What?', after: 'Kapitel7.pdf', editorId: 8, at }], next: null, you: 7 });
    if (url.includes('area=faces')) return reply({ entries: entries.filter(e => e.area === 'faces'), next: null, you: 7 });
    return reply({ entries, next: 'c1', you: 7 });
  });
});

test('the Log: newest first, who and area on each entry, the full before and after of an answer, and older pages', async () => {
  render(<DraftLog />);
  const list = await screen.findByRole('list', { name: 'Log entries' });
  const items = within(list).getAllByRole('listitem');
  expect(items.map((li, i) => within(li).getByText(/^(Recorded|New draft|Changed|Who\?)/).textContent)).toEqual([
    'Recorded “Hallo, ich bin Alice.” (6.2 s)', 'New draft from Spin: “Neue Freunde”',
    'Changed Engine 2\'s verdict on “Wer ist Alice?”: wrong → done. Reason: Alice steht im Text.', 'Who? answer changed']);
  expect(items[0]).toHaveTextContent('You · Recordings · v2');
  expect(within(items[3]).getByText('Hans und Alice.')).toBeInTheDocument();
  expect(within(items[3]).getByText('Hans, Florian und Alice.')).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).toBeNull();                            // read only
  fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
  expect(await screen.findByText('What? attached “Kapitel7.pdf”')).toBeInTheDocument();
  expect(screen.getAllByText(/Workspace 8/)).toHaveLength(1);                  // someone else (a group member later)
  expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
});

test('a filter asks the server for that area only; an empty area says so', async () => {
  render(<DraftLog />);
  await screen.findByRole('list', { name: 'Log entries' });
  fireEvent.click(screen.getByRole('button', { name: 'Faces' }));
  await waitFor(() => expect(calls[calls.length - 1]).toBe('/api/drafts/log?area=faces'));
  await waitFor(() => expect(screen.queryByText(/Recorded/)).toBeNull());
  expect(await screen.findByText('Who? answer changed')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Faces' })).toHaveAttribute('aria-pressed', 'true');
  workspaceFetch.mockImplementation(async () => reply({ entries: [], next: null, you: 7 }));
  fireEvent.click(screen.getByRole('button', { name: 'Recordings' }));
  expect(await screen.findByText('Nothing in Recordings yet.')).toBeInTheDocument();
});

test('the downloaded report has the whole log, grouped by area, with the full text and the reasons', async () => {
  const log = await loadFullLog();
  expect(log.entries).toHaveLength(5);                                         // both pages
  const html = fullLogSection(log);
  expect(html.indexOf('<h3>Faces</h3>')).toBeLessThan(html.indexOf('<h3>Draft</h3>'));
  expect(html).toContain('Before:</span> Hans und Alice.');
  expect(html).toContain('After:</span> Hans, Florian und Alice.');
  expect(html).toContain('Workspace 8');
  expect(fullLogSection({ entries: [{ ...entries[0], label: '<script>alert(1)</script>' }], you: 7 })).not.toContain('<script>');
});

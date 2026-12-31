import React from 'react';
import { randomUUID } from 'crypto';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import UnderTheHood from './UnderTheHood';
import WorksheetGuidance from './WorksheetGuidance';

// The cards start collapsed (HoodCard.test.js covers that); these tests work on the content, so it is shown open.
jest.mock('./HoodCard', () => {
  const React = require('react');
  return function OpenCard({ title, startOpen, children, ...rest }) { return React.createElement('section', rest, children); };
});

const what = 'They cook Lammragout together and share it for dinner.';
const where = 'In the small kitchen of Fatima’s new apartment.';
const empty = () => ({ who: [], what: [], where: [], when: [], how: [], why: [] });
const response = data => Promise.resolve({ ok: true, json: async () => data });
const category = name => screen.getByRole('button', { name: new RegExp('^' + name + ' \\d+$') });
const originalFetch = global.fetch;
const originalCrypto = global.crypto;
beforeEach(() => { global.crypto = { randomUUID }; });
afterEach(() => {
  global.crypto = originalCrypto;
  global.fetch = originalFetch;
});

test('opens directly, preserves category drafts, and reloads the saved criteria', async () => {
  let settings = { criteria: empty(), sourceMaterial: '', vocabulary: [], adminInstructions: '' };
  global.fetch = jest.fn((url, options) => {
    if (url === '/api/admin/project-settings/corpus') return response({ files: [] });
    if (url === '/api/admin/assignments') return response({ assignments: [] });
    if (url === '/api/admin/corpus-map') return response({ questions: [], answers: {} });
    expect(url).toBe('/api/admin/project-settings');
    expect(options.headers?.Authorization).toBeUndefined();
    if (options.method === 'PUT') settings = JSON.parse(options.body).settings;
    return response({ project: { name: 'ECS Workspace' }, settings, revision: 1 });
  });

  const dashboard = () => <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <UnderTheHood />
  </MemoryRouter>;
  const view = render(dashboard());
  await screen.findByRole('button', { name: 'What 0' });
  fireEvent.click(category('What'));
  fireEvent.click(screen.getByRole('button', { name: 'Add criterion to What' }));
  fireEvent.change(screen.getByLabelText('What criterion 1'), { target: { value: what } });
  fireEvent.click(category('Where'));
  fireEvent.click(screen.getByRole('button', { name: 'Add criterion to Where' }));
  fireEvent.change(screen.getByLabelText('Where criterion 1'), { target: { value: where } });
  fireEvent.click(category('What'));
  expect(screen.getByLabelText('What criterion 1').value).toBe(what);
  fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
  await screen.findByText('Settings saved.');
  expect(settings.criteria.where[0].text).toBe(where);

  view.unmount();
  render(dashboard());
  await screen.findByRole('button', { name: 'What 1' });
  fireEvent.click(category('What'));
  expect(screen.getByLabelText('What criterion 1').value).toBe(what);
});

test('an unfinished entry does not prevent saving criteria in all six categories', async () => {
  let saved;
  global.fetch = jest.fn((url, options) => {
    if (url === '/api/admin/project-settings/corpus') return response({ files: [] });
    if (url === '/api/admin/assignments') return response({ assignments: [] });
    if (url === '/api/admin/corpus-map') return response({ questions: [], answers: {} });
    if (options.method === 'PUT') saved = JSON.parse(options.body).settings;
    return response({ project: { name: 'ECS Workspace' }, settings: saved || {
      criteria: empty(), sourceMaterial: '', vocabulary: [], adminInstructions: '',
    }, revision: 1 });
  });
  render(<MemoryRouter><UnderTheHood /></MemoryRouter>);
  await screen.findByRole('button', { name: 'Who 0' });
  for (const face of ['who', 'what', 'where', 'when', 'how', 'why']) {
    const label = face[0].toUpperCase() + face.slice(1);
    fireEvent.click(category(label));
    fireEvent.click(screen.getByRole('button', { name: 'Add criterion to ' + label }));
    fireEvent.change(screen.getByLabelText(label + ' criterion 1'), {
      target: { value: face + ' guidance' },
    });
  }
  fireEvent.click(category('Who'));
  fireEvent.click(screen.getByRole('button', { name: 'Add criterion to Who' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
  await screen.findByText('Settings saved.');
  for (const face of ['who', 'what', 'where', 'when', 'how', 'why']) {
    expect(saved.criteria[face]).toHaveLength(1);
    expect(saved.criteria[face][0].text).toBe(face + ' guidance');
  }
});

test('saved preview shows all visible categories in 5W1H order', async () => {
  const criteria = empty();
  for (const face of ['who', 'what', 'where', 'when', 'how', 'why']) {
    criteria[face] = [{ id: face, text: face + ' guidance', visible: true }];
  }
  criteria.what.push({ id: 'hidden', text: 'Private instruction', visible: false });
  global.fetch = jest.fn(url => url === '/api/admin/project-settings/corpus' ? response({ files: [] })
    : url === '/api/admin/assignments' ? response({ assignments: [] })
    : url === '/api/admin/corpus-map' ? response({ questions: [], answers: {} }) : url === '/api/project-guidance'
    ? response({ criteria: Object.fromEntries(Object.entries(criteria).map(([face, entries]) => [
      face, entries.filter(entry => entry.visible).map(({ id, text }) => ({ id, text })),
    ])) })
    : response({ project: { name: 'ECS Workspace' }, settings: {
      criteria, sourceMaterial: '', vocabulary: [], adminInstructions: '',
    }, revision: 1 }));

  render(<MemoryRouter><UnderTheHood /></MemoryRouter>);
  await screen.findByRole('button', { name: 'Who 1' });
  fireEvent.click(screen.getByRole('button', { name: 'Preview saved criteria' }));
  await screen.findByRole('region', { name: 'Who worksheet' });
  const preview = screen.getByRole('heading', { name: 'Saved worksheet preview' });
  const section = preview.parentElement;
  expect(within(section).getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual(['Who', 'What', 'Where', 'When', 'How', 'Why']);
  for (const face of ['who', 'what', 'where', 'when', 'how', 'why']) {
    expect(within(section).getByText(face + ' guidance')).toBeTruthy();
  }
  expect(within(section).queryByText('Private instruction')).toBeNull();
});

test('with no draft open, the worksheet shows no criteria and never asks for the default set', async () => {
  global.fetch = jest.fn(url => (String(url).includes('/api/workspace/guidance')
    ? Promise.resolve({ ok: false, status: 400, json: async () => ({ code: 'RECORDING_TAB_REQUIRED' }) })
    : response({ criteria: { ...empty(), who: [{ id: 'g', text: 'Wer ist Gabi?' }] } })));
  render(<WorksheetGuidance face="who" />);
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(screen.queryByText('Wer ist Gabi?')).toBeNull();
  expect(global.fetch.mock.calls.map(([url]) => String(url)).some(url => url.includes('/api/project-guidance'))).toBe(false);
});

test('worksheet guidance follows the selected face without replacing the What editor', async () => {
  global.fetch = jest.fn(() => response({ criteria: {
    ...empty(), where: [{ id: 'where', text: where }], what: [{ id: 'what', text: what }],
  } }));
  const worksheet = face => <>
    <WorksheetGuidance face={face} />
    <textarea aria-label="Worksheet answer" defaultValue="Fatima: Guten Abend!" />
  </>;
  const view = render(worksheet('what'));
  await screen.findByText(what);
  expect(screen.queryByText(where)).toBeNull();
  expect(screen.getByRole('textbox').value).toBe('Fatima: Guten Abend!');
  view.rerender(worksheet('where'));
  expect(within(screen.getByRole('region', { name: 'Criteria' })).getByText(where)).toBeTruthy();
  expect(screen.queryByText(what)).toBeNull();
});

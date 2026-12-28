import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import RequirementsChecklist from './RequirementsChecklist';
import { workspaceFetch } from '../project/workspaceFetch';

jest.mock('../project/workspaceFetch', () => ({ workspaceFetch: jest.fn() }));
const reply = body => Promise.resolve({ ok: true, json: async () => body });
const face = (need, have) => ({ need: { text: 0, sources: 0, images: 0, video: 0, ...need }, have: { text: 0, sources: 0, images: 0, video: 0, ...have },
  missing: Object.fromEntries(['text', 'sources', 'images', 'video'].map(k => [k, Math.max(0, (need[k] || 0) - (have[k] || 0))])) });
afterEach(() => workspaceFetch.mockReset());

test('lists only the faces that require something, marking what is met and what is open', async () => {
  workspaceFetch.mockImplementation(() => reply({ required: 3, met: 2, faces: { who: face({ text: 2, sources: 1 }, { text: 2 }), what: face({ images: 1 }, { images: 1 }),
    when: face({}, {}), where: face({}, {}), why: face({}, {}), how: face({}, {}) } }));
  render(<RequirementsChecklist />);
  await screen.findByText(/2 of 3 met/);
  expect(screen.getByText(/✓ 2 of 2 paragraphs/)).toBeTruthy();
  expect(screen.getByText(/○ 0 of 1 links/)).toBeTruthy();
  expect(screen.getByText(/✓ 1 of 1 images/)).toBeTruthy();
  expect(screen.queryByText('When:')).toBeNull();
});
test('shows nothing when the assignment requires nothing', async () => {
  workspaceFetch.mockImplementation(() => reply({ required: 0, met: 0, faces: {} }));
  render(<RequirementsChecklist />);
  await waitFor(() => expect(workspaceFetch).toHaveBeenCalled());
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(screen.queryByLabelText('Worksheet requirements')).toBeNull();
});

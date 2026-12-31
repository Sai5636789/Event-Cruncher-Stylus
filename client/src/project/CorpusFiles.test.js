import React from 'react';
import { render, screen } from '@testing-library/react';
import CorpusFiles from './CorpusFiles';

const originalFetch = global.fetch;
beforeEach(() => { global.fetch = jest.fn(() => Promise.resolve({ ok: true, json: async () => ({ files: [{ id: 'f1', name: 'Kapitel 7-8.pdf', size: 2048 }] }) })); });
afterEach(() => { global.fetch = originalFetch; });

test('the list says which course its reference files belong to', async () => {
  render(<CorpusFiles courseName="German Skits" selected={[]} onSelect={() => {}} onError={() => {}} />);
  expect(screen.getByText(/Reference files for/)).toHaveTextContent('Reference files for German Skits. The Spin and the answer check of its drafts read all of them.');
  expect(await screen.findByText('Kapitel 7-8.pdf')).toBeInTheDocument();
});

test('with no course chosen it names the default set, used by drafts with no course', async () => {
  render(<CorpusFiles selected={[]} onSelect={() => {}} onError={() => {}} />);
  expect(screen.getByText(/Reference files for the/)).toHaveTextContent('Reference files for the default set, used by drafts with no course.');
  await screen.findByText('Kapitel 7-8.pdf');
});

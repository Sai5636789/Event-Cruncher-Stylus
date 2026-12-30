import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import FinalizePanel from './FinalizePanel';

jest.mock('../project/workspaceFetch', () => ({ workspaceFetch: jest.fn() }));
const { workspaceFetch } = require('../project/workspaceFetch');
const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body, headers: { get: () => null } });
const checklist = ok => [{ key: 'approved', ok: true, label: 'Skit approved', todo: 'Approve the skit in Review draft.' }, { key: 'pptx', ok, label: 'PowerPoint made', todo: 'Make the PowerPoint in the PowerPoint window.' }];
const final = { version: 3, kind: 'skit', title: 'Berlin', agreedAt: '2026-12-30T10:00:00Z', size: 2400000, files: ['skit.pptx', 'report.html', 'README.txt'] };
afterEach(() => workspaceFetch.mockReset());

test('Finalize lists what is missing and keeps Agree off until everything is there', async () => {
  workspaceFetch.mockImplementation(() => reply({ final: null, kind: 'skit', version: 3, checklist: checklist(false), ready: false }));
  render(<FinalizePanel version={3} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Finalize' }));
  expect(await screen.findByText(/PowerPoint made — Make the PowerPoint/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'I agree: version 3 is final' })).toBeDisabled();
});

test('Agree sends the version, then the draft shows as final with Download and Unlock, and tells the workspace', async () => {
  let sent; const onFinal = jest.fn();
  workspaceFetch.mockImplementation((path, options = {}) => {
    if (path === '/api/final/agree') { sent = JSON.parse(options.body); return reply({ final }); }
    return reply({ final: null, kind: 'skit', version: 3, checklist: checklist(true), ready: true });
  });
  render(<FinalizePanel version={3} onFinal={onFinal} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Finalize' }));
  fireEvent.click(await screen.findByRole('button', { name: 'I agree: version 3 is final' }));
  expect(await screen.findByText(/Final: version 3/)).toBeTruthy();
  expect(sent).toEqual({ version: 3 });
  expect(onFinal).toHaveBeenLastCalledWith(final);
  expect(screen.getByRole('button', { name: 'Download final package (ZIP)' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Unlock' })).toBeTruthy();
  expect(screen.getByText(/2\.3 MB, 3 files/)).toBeTruthy();
});

test('a refused Agree shows the reason and the updated checklist', async () => {
  workspaceFetch.mockImplementation(path => (path === '/api/final/agree'
    ? reply({ error: 'Before you finalize: Make the PowerPoint in the PowerPoint window.', code: 'FINAL_NOT_READY', checklist: checklist(false) }, 409)
    : reply({ final: null, kind: 'skit', version: 3, checklist: checklist(true), ready: true })));
  render(<FinalizePanel version={3} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Finalize' }));
  fireEvent.click(await screen.findByRole('button', { name: 'I agree: version 3 is final' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Before you finalize');
  await waitFor(() => expect(screen.getByRole('button', { name: 'I agree: version 3 is final' })).toBeDisabled());
});

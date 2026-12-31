import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AssignmentsAdmin, { CourseRequests } from './AssignmentsAdmin';

// The cards start collapsed (HoodCard.test.js covers that); these tests work on the content, so it is shown open.
jest.mock('./HoodCard', () => {
  const React = require('react');
  return function OpenCard({ title, startOpen, children, ...rest }) { return React.createElement('section', rest, children); };
});


const reply = body => Promise.resolve({ ok: true, json: async () => body });
const original = global.fetch;
afterEach(() => { global.fetch = original; });

test('a new assignment saves the display speed with the other settings, and locked versions are labelled', async () => {
  let posted;
  global.fetch = jest.fn((url, options) => {
    if (options.method === 'POST') { posted = JSON.parse(options.body); return reply({ assignment: { id: 'x', version: 1 } }); }
    return reply({ assignments: [{ id: 'a', name: 'MEM', rule: 'on', version: 2, locked: true, drafts: 3, settings: { spinFactor: 1, tipAngle: 45, showMeter: true }, requirements: {} }] });
  });
  render(<AssignmentsAdmin />);
  await screen.findByText(/version 2 \(locked: 3 drafts started\)/);
  fireEvent.click(screen.getByRole('button', { name: 'New assignment' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'German skit' } });
  fireEvent.change(screen.getByLabelText(/Speed of the spinning top/), { target: { value: '3.5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save assignment' }));
  await waitFor(() => expect(posted).toBeTruthy());
  expect(posted.settings.speed).toBe(3.5);
  expect(posted.rule).toBe('off');
  expect(posted.requirements.who.text).toBe(0);
});

test('a course change request is accepted after a warning that the old drafts are deleted, and says what was deleted', async () => {
  const decided = [];
  let waiting = [{ id: 4, login: 'albert', fromName: 'German Skits', toName: 'MEM3510', reason: 'wrong course', createdAt: '2026-12-28T10:00:00Z' }];
  global.fetch = jest.fn((url, options) => {
    if (options.method === 'POST') { decided.push([url, JSON.parse(options.body).decision]); waiting = []; return reply({ decided: 'accept', removed: 2, keptFinal: 1 }); }
    return reply({ requests: waiting });
  });
  const confirm = jest.spyOn(window, 'confirm');
  render(<CourseRequests />);
  await screen.findByText('albert');
  expect(screen.getByText(/German Skits → MEM3510/)).toBeTruthy();
  confirm.mockReturnValueOnce(false);
  fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
  expect(confirm.mock.calls[0][0]).toMatch(/Their drafts in German Skits are deleted/);
  expect(decided).toEqual([]);   // cancelled: nothing sent
  confirm.mockReturnValueOnce(true);
  fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
  await screen.findByText('albert moved to MEM3510. 2 drafts in German Skits deleted. 1 final draft kept.');
  confirm.mockRestore();
  expect(decided).toEqual([['/api/admin/course-requests/4', 'accept']]);
  expect(screen.getByText('No requests waiting.')).toBeTruthy();
});

test('Student outputs sit under the rule: MP4 can be switched on; turning the PowerPoint off turns MP4 off with it', async () => {
  let posted;
  global.fetch = jest.fn((url, options) => {
    if (options.method === 'PUT') { posted = JSON.parse(options.body); return reply({ assignment: { id: 'a', version: 2 }, newVersion: false }); }
    return reply({ assignments: [{ id: 'a', name: 'German Skits', rule: 'off', version: 2, locked: true, drafts: 3, settings: { spinFactor: 1, tipAngle: 45, showMeter: true }, requirements: {} }] });
  });
  render(<AssignmentsAdmin />);
  await screen.findByText(/PowerPoint on · MP4 off · Engine 2 report specific mistakes · recording on/);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const group = screen.getByRole('group', { name: 'Student outputs' });
  const pptx = screen.getByRole('checkbox', { name: /PowerPoint: students can make/ }), report = screen.getByRole('radio', { name: /Off: students see no report/ });
  expect(group).toContainElement(pptx);
  expect(pptx).toBeChecked(); expect(report).not.toBeChecked(); expect(screen.getByRole('radio', { name: /Specific mistakes/ })).toBeChecked();
  fireEvent.click(screen.getByRole('radio', { name: /Hints: what to look at again/ })); expect(screen.getByRole('radio', { name: /Hints/ })).toBeChecked();
  const mp4 = screen.getByRole('checkbox', { name: /MP4 video/ });
  expect(mp4).toBeEnabled(); expect(mp4).not.toBeChecked();
  const all = screen.getByRole('checkbox', { name: /Every line recorded before the MP4/ });
  expect(all).toBeDisabled();
  fireEvent.click(mp4); expect(mp4).toBeChecked();
  expect(all).toBeEnabled(); fireEvent.click(all); expect(all).toBeChecked();
  // It needs recording too: switching recording off clears it.
  const recording = screen.getByRole('checkbox', { name: /Recording: students record/ });
  fireEvent.click(recording); expect(all).not.toBeChecked(); expect(all).toBeDisabled();
  fireEvent.click(recording); fireEvent.click(all); expect(all).toBeChecked();
  expect(screen.getByRole('note')).toHaveTextContent(/the student outputs/);
  fireEvent.click(pptx); fireEvent.click(report);
  expect(mp4).not.toBeChecked(); expect(mp4).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: /Every line recorded before the MP4/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Save assignment' }));
  await waitFor(() => expect(posted).toBeTruthy());
  expect(posted.settings).toMatchObject({ outputPptx: false, outputMp4: false, outputReport: false, reportDetail: 'off', outputMp4AllRecorded: false });
});

test('Rule OFF has Strictness and the wobble dial (the 36-room rule) instead of the physics sliders; Rule ON keeps them', async () => {
  let posted;
  global.fetch = jest.fn((url, options) => {
    if (options.method === 'POST') { posted = JSON.parse(options.body); return reply({ assignment: { id: 'x', version: 1 } }); }
    return reply({ assignments: [] });
  });
  render(<AssignmentsAdmin />);
  fireEvent.click(await screen.findByRole('button', { name: 'New assignment' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'German skit' } });
  expect(screen.queryByLabelText(/Tip angle/)).toBeNull();
  fireEvent.change(screen.getByLabelText('Strictness of the top'), { target: { value: '5' } });
  expect(screen.getByLabelText('Wobble of the top').value).toBe('3');
  fireEvent.change(screen.getByLabelText('Wobble of the top'), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save assignment' }));
  await waitFor(() => expect(posted).toBeTruthy());
  expect(posted.settings.severity).toBe(5);
  expect(posted.settings.wobbleSensitivity).toBe(1);
  fireEvent.click(await screen.findByRole('button', { name: 'New assignment' }));
  fireEvent.click(screen.getByLabelText(/ON: historical simulations/));
  expect(screen.getByLabelText(/Tip angle/)).toBeTruthy();
  expect(screen.queryByLabelText('Strictness of the top')).toBeNull();
  expect(screen.queryByLabelText('Wobble of the top')).toBeNull();
});

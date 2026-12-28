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

test('a course change request is accepted or rejected from the list', async () => {
  const decided = [];
  let waiting = [{ id: 4, login: 'albert', fromName: 'German Skits', toName: 'MEM3510', reason: 'wrong course', createdAt: '2026-12-28T10:00:00Z' }];
  global.fetch = jest.fn((url, options) => {
    if (options.method === 'POST') { decided.push([url, JSON.parse(options.body).decision]); waiting = []; return reply({ decided: 'accept' }); }
    return reply({ requests: waiting });
  });
  render(<CourseRequests />);
  await screen.findByText('albert');
  expect(screen.getByText(/German Skits → MEM3510/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
  await screen.findByText('albert moved to MEM3510.');
  expect(decided).toEqual([['/api/admin/course-requests/4', 'accept']]);
  expect(screen.getByText('No requests waiting.')).toBeTruthy();
});

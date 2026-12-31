import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import SimulationTypeMenu from './SimulationTypeMenu';

const original = global.fetch;
afterEach(() => { global.fetch = original; });
const course = { id: 'c1', name: 'MEM 3510', rule: 'on', settings: { simulationType: 2 } };

test('shows the four types for the course, with 3 and 4 under construction', () => {
  render(<SimulationTypeMenu course={course} />);
  const options = screen.getAllByRole('radio');
  expect(options).toHaveLength(4);
  expect(screen.getByLabelText(/2\. PowerPoint and PPT-based MP4/)).toBeChecked();
  expect(screen.getByText(/3\. Screen Audio-Visual/).textContent).toMatch(/Under Construction/);
  expect(screen.getByText(/4\. Immersive Audio-Visual/).textContent).toMatch(/Under Construction/);
  expect(screen.getByText(/An editable PowerPoint and an MP4 video/)).toBeInTheDocument();
});

test('choosing type 3 or 4 only says Under Construction and saves nothing', () => {
  global.fetch = jest.fn();
  render(<SimulationTypeMenu course={course} />);
  fireEvent.click(screen.getByLabelText(/3\. Screen Audio-Visual/));
  expect(screen.getByRole('alert').textContent).toMatch(/Under Construction.*Screen Audio-Visual is not available yet.*stays on PowerPoint and PPT-based MP4/);
  fireEvent.click(screen.getByLabelText(/4\. Immersive Audio-Visual/));
  expect(screen.getByRole('alert').textContent).toMatch(/Immersive Audio-Visual is not available yet/);
  expect(global.fetch).not.toHaveBeenCalled();
  expect(screen.getByLabelText(/2\. PowerPoint/)).toBeChecked();
});

test('choosing the narrative saves it at once and reports the saved course', async () => {
  let sent;
  global.fetch = jest.fn((url, options) => { sent = { url, method: options.method, body: JSON.parse(options.body) };
    return Promise.resolve({ ok: true, json: async () => ({ assignment: { ...course, settings: { simulationType: 1 } } }) }); });
  const onSaved = jest.fn();
  render(<SimulationTypeMenu course={course} onSaved={onSaved} />);
  fireEvent.click(screen.getByLabelText(/1\. Narrative with Visualizations/));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ settings: { simulationType: 1 } })));
  expect(sent).toEqual({ url: '/api/admin/assignments/c1/type', method: 'PUT', body: { simulationType: 1 } });
  expect(screen.getByRole('status').textContent).toBe('Saved. Students in MEM 3510 now make: Narrative with Visualizations.');
  expect(screen.getByLabelText(/1\. Narrative with Visualizations\s*✓ Saved automatically/)).toBeInTheDocument();   // the badge sits on the saved type
  expect(screen.getAllByText('✓ Saved automatically')).toHaveLength(1);
});

test('the note says it saves on click, and the badge goes when another type is chosen or a save is refused', async () => {
  expect.hasAssertions();
  render(<SimulationTypeMenu course={course} />);
  expect(screen.getByText(/It saves as soon as you click: Save settings is not needed/)).toBeInTheDocument();
  expect(screen.queryByText('✓ Saved automatically')).toBeNull();      // nothing was saved yet
  global.fetch = jest.fn(() => Promise.resolve({ ok: false, json: async () => ({ error: 'Refused.' }) }));
  fireEvent.click(screen.getByLabelText(/1\. Narrative/));
  await screen.findByText('Refused.');
  expect(screen.queryByText('✓ Saved automatically')).toBeNull();
});

test('a refused save shows the server message', async () => {
  global.fetch = jest.fn(() => Promise.resolve({ ok: false, json: async () => ({ error: 'Someone else just changed this assignment. Reload and try again.' }) }));
  render(<SimulationTypeMenu course={course} />);
  fireEvent.click(screen.getByLabelText(/1\. Narrative/));
  await screen.findByText('Someone else just changed this assignment. Reload and try again.');
});

test('the default set has no type: it asks for a course', () => {
  render(<SimulationTypeMenu course={null} />);
  expect(screen.queryAllByRole('radio')).toHaveLength(0);
  expect(screen.getByText(/Choose a course above to set its simulation type/)).toBeInTheDocument();
});

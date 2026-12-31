import React, { createRef } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Cycle1Workspace from './Cycle1Workspace';

// Student outputs (Under the Hood): the Skit workspace shows only what the course lets students make.
jest.mock('../project/workspaceFetch', () => ({ workspaceFetch: jest.fn(), workspaceUrl: url => url }));
jest.mock('../project/recordingTab', () => ({ getRecordingContext: () => 'tab-1' }));
jest.mock('../review/ReviewPanel', () => () => <div>Engine 2 panel</div>);
jest.mock('./ScriptFirstPanel', () => () => null);
jest.mock('./FinalizePanel', () => () => null);
jest.mock('./NarrativeWorkspace', () => { const React = require('react'); return React.forwardRef(function NarrativeStandIn(props, ref) { React.useImperativeHandle(ref, () => ({ spin: () => {} })); return <div>Narrative workspace</div>; }); });
jest.mock('./VersionList', () => () => <div>Versions list</div>);
jest.mock('./DeckEditor', () => ({ onRecord, recordKey }) => <div>Deck (record windows closed: {recordKey}){onRecord && <button type="button" onClick={onRecord}>Record from the MP4 steps</button>}</div>);
jest.mock('./RecordLines', () => ({ onClose }) => <div role="dialog" aria-label="Record your lines"><button type="button" onClick={onClose}>Close recording</button></div>);
const { workspaceFetch } = require('../project/workspaceFetch');

const script = { title: 'Neu in Gainesville', cast: [{ id: 'h', name: 'Hans' }], scenes: [{ id: 's1', order: 1, title: 'Terrasse', setting: '', lines: [{ id: 'l1', speakerId: 'h', text: 'Hallo!' }] }] };
const current = outputs => ({ project: { id: 'p1', title: 'Neu in Gainesville', version: 2, reviewedVersion: 2, busy: false }, ...(outputs ? { outputs } : {}), script, original: script, audio: [], exports: [], build: { done: false }, tts: { configured: false } });

async function openWorkspace(outputs) {
  workspaceFetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => current(outputs) }));
  const ref = createRef(), drafts = [];
  render(<Cycle1Workspace ref={ref} onDraftStateChange={state => drafts.push(state)} />);
  await waitFor(() => expect(drafts.some(d => d.hasDraft)).toBe(true));
  await act(async () => { ref.current.spin(); });
  await screen.findByRole('dialog', { name: 'Skit workspace' });
  return { ref, drafts };
}

test('everything on (and an older server that sends no switches): PowerPoint and the Engine 2 result are offered, with no separate Run Engine 2 button', async () => {
  await openWorkspace(undefined);
  expect(screen.getByRole('button', { name: 'Create PowerPoint' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Run Engine 2' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Engine 2 result' })).toBeInTheDocument();
});

test('PowerPoint off: no PowerPoint button here or in the tool bar, and the PowerPoint cannot be opened', async () => {
  const { ref, drafts } = await openWorkspace({ pptx: false, mp4: false, report: true });
  expect(screen.queryByRole('button', { name: /PowerPoint/ })).toBeNull();
  expect(drafts[drafts.length - 1]).toMatchObject({ approved: true, pptx: false });
  await act(async () => { ref.current.createPowerPoint(); });
  expect(screen.getByRole('alert')).toHaveTextContent('Your instructor has turned off the PowerPoint for this course.');
  expect(screen.queryByRole('dialog', { name: /PowerPoint ·/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Engine 2 result' })).toBeInTheDocument();
});

test('Engine 2 report off: no result view and no report; the skit and the PowerPoint stay', async () => {
  await openWorkspace({ pptx: true, mp4: false, report: false });
  expect(screen.queryByRole('button', { name: 'Run Engine 2' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Engine 2 result' })).toBeNull();
  expect(screen.queryByText('Engine 2 panel')).toBeNull();
  expect(screen.getByText('Hallo!', { exact: false })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Create PowerPoint' })).toBeInTheDocument();
  // The draft's full log is there with the report off too.
  fireEvent.click(screen.getByRole('button', { name: 'Log' }));
  expect(await screen.findByRole('heading', { name: 'Log' })).toBeInTheDocument();
  expect(workspaceFetch).toHaveBeenCalledWith('/api/drafts/log');
  expect(screen.getByText('Hallo!', { exact: false })).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Original skit' }));
  expect(screen.getByText('Hallo!', { exact: false })).toBeVisible();
});

test('an approved skit offers Record your lines (in ECS, no Recording Space link); with recording off for the course it is not offered', async () => {
  await openWorkspace({ pptx: true, mp4: false, report: true, recording: true });
  expect(screen.getByRole('button', { name: 'Record your lines' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Recording Space/ })).toBeNull();
});
test('recording switched off: no Record your lines', async () => {
  await openWorkspace({ pptx: true, mp4: false, report: true, recording: false });
  expect(screen.queryByRole('button', { name: 'Record your lines' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Create PowerPoint' })).toBeInTheDocument();
});

test('Record your lines opened from the PowerPoint window comes back to the PowerPoint window, which then asks for the new count', async () => {
  workspaceFetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ ...current({ pptx: true, mp4: true, report: true, recording: true }), build: { done: true, slides: [] } }) }));
  const ref = createRef(), drafts = [];
  render(<Cycle1Workspace ref={ref} onDraftStateChange={state => drafts.push(state)} />);
  await waitFor(() => expect(drafts.some(d => d.hasDraft)).toBe(true));
  await act(async () => { ref.current.createPowerPoint(); });
  await screen.findByText('Deck (record windows closed: 0)');
  fireEvent.click(screen.getByRole('button', { name: 'Record from the MP4 steps' }));
  expect(await screen.findByRole('dialog', { name: 'Record your lines' })).toBeInTheDocument();
  expect(screen.queryByText(/^Deck/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close recording' }));
  expect(await screen.findByText('Deck (record windows closed: 1)')).toBeInTheDocument();
  expect(screen.queryByRole('dialog', { name: 'Skit workspace' })).toBeNull();
});

test('a new draft in a narrative course (no skit yet) opens the narrative workspace, so Spin writes the narrative', async () => {
  workspaceFetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ project: null, outputs: { type: 1, pptx: false, mp4: false, report: true } }) }));
  render(<Cycle1Workspace />);
  expect(await screen.findByText('Narrative workspace')).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Narrative workflow' })).toBeInTheDocument();
});

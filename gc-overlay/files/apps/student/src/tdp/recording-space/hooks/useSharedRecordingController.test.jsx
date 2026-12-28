import React from 'react';
import ReactDOM from 'react-dom';
import { act } from 'react-dom/test-utils';
import useSharedRecordingController from './useSharedRecordingController';
import * as api from '../services/recordingApi';
import { takeVault } from '../services/takeVault';
import { recordingData } from '../services/recordingData';

jest.mock('../services/recordingApi', () => ({
  saveRecording: jest.fn(), replaceOriginal: jest.fn(), selectSavedTake: jest.fn(),
  loadRecordingsMeta: jest.fn(), fetchRecordingAudioUrl: jest.fn(),
  deleteRemoteRecording: jest.fn(), getEcsUserId: () => 1,
}));

// The application boundary verifies this session before mounting the controller.
jest.mock('../services/workspaceSession', () => ({
  getWorkspaceSession: () => ({ userId: 1, data: { scriptId: 'script_test' } }),
  subscribeWorkspace: () => () => {},
  updateWorkspaceData: jest.fn(),
  LOGIN_RESTORED_EVENT: 'tdp-login-restored',
}));
jest.mock('../services/recordingTab', () => ({ getRecordingContext: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }));
const DRAFT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const vaulted = () => takeVault.list({ userId: 1, contextId: DRAFT, scriptId: 'script_test' });

let controller;
let host;
let nextUrl;
let playedAudio;

function Harness() {
  controller = useSharedRecordingController('act_1');
  return null;
}

class FakeMediaRecorder {
  static isTypeSupported() { return true; }
  constructor() { this.state = 'inactive'; }
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive';
    this.ondataavailable({ data: new Blob(['audio'], { type: 'audio/webm' }) });
    this.onstop();
  }
}

beforeEach(async () => {
  jest.clearAllMocks();
  await takeVault.clear();
  localStorage.clear();
  nextUrl = 0;
  URL.createObjectURL = jest.fn(() => `blob:take-${++nextUrl}`);
  URL.revokeObjectURL = jest.fn();
  global.Audio = jest.fn().mockImplementation((src) => {
    playedAudio = { src, pause: jest.fn(), play: jest.fn().mockResolvedValue() };
    return playedAudio;
  });
  window.MediaRecorder = FakeMediaRecorder;
  global.MediaRecorder = FakeMediaRecorder;
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: jest.fn().mockResolvedValue({ getTracks: () => [{ stop: jest.fn() }] }),
      enumerateDevices: jest.fn().mockResolvedValue([]),
    },
  });
  api.loadRecordingsMeta.mockResolvedValue([]);
  api.saveRecording.mockResolvedValue({ id: 11 });
  api.replaceOriginal.mockResolvedValue({ id: 33 });
  api.selectSavedTake.mockResolvedValue({ success: true });
  host = document.createElement('div');
  await act(async () => { ReactDOM.render(<Harness />, host); });
});

afterEach(() => {
  act(() => { ReactDOM.unmountComponentAtNode(host); });
});

async function record(start) {
  await act(async () => { await start('act_1'); });
  await act(async () => { controller.stopRecording(); await Promise.resolve(); });
}

test('promotes two Retakes without saving, then saves only the final Original', async () => {
  await record(controller.startRecording);
  const first = controller.pendingOriginals.act_1;

  await record(controller.startRedo);
  const second = controller.pendingRetakes.act_1;
  await act(async () => { await controller.saveOriginal('act_1'); });
  act(() => controller.promoteRetake('act_1'));
  expect(controller.pendingOriginals.act_1.audioUrl).toBe(second.audioUrl);
  expect(controller.pendingRetakes.act_1).toBeUndefined();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith(first.audioUrl);

  await record(controller.startRedo);
  const third = controller.pendingRetakes.act_1;
  act(() => controller.promoteRetake('act_1'));
  expect(URL.revokeObjectURL).toHaveBeenCalledWith(second.audioUrl);
  expect(api.saveRecording).not.toHaveBeenCalled();
  expect(api.replaceOriginal).not.toHaveBeenCalled();

  await act(async () => { await controller.saveOriginal('act_1'); });
  expect(api.saveRecording).toHaveBeenCalledTimes(1);
  expect(api.saveRecording).toHaveBeenCalledWith(expect.objectContaining({
    speechActId: 'act_1', audioBlob: third.blob, createOnly: true,
  }));
  expect(controller.recordings.act_1).toMatchObject({ remoteId: 11, audioUrl: third.audioUrl });
  expect(controller.pendingOriginals.act_1).toBeUndefined();
  expect(controller.redos.act_1).toBeUndefined();
  expect(controller.archivedTakes.act_1).toBeUndefined();

  await act(async () => { await controller.togglePlayPlayback('act_1', 'selected'); });
  expect(playedAudio.src).toBe(third.audioUrl);
});

test('can save the first Original immediately', async () => {
  await record(controller.startRecording);
  const draft = controller.pendingOriginals.act_1;
  await act(async () => { await controller.saveOriginal('act_1'); });
  expect(api.saveRecording).toHaveBeenCalledWith(expect.objectContaining({ audioBlob: draft.blob }));
  expect(controller.recordings.act_1.audioUrl).toBe(draft.audioUrl);
});

test('reload restores the saved Retake selection and both take slots', async () => {
  act(() => { ReactDOM.unmountComponentAtNode(host); });
  api.loadRecordingsMeta.mockResolvedValue([
    { id: 11, speechActId: 'act_1', recordingType: 'active', selectedTake: 'retake', mimeType: 'audio/webm' },
    { id: 22, speechActId: 'act_1', recordingType: 'redo', mimeType: 'audio/webm' },
  ]);
  await act(async () => { ReactDOM.render(<Harness />, host); });
  expect(controller.recordings.act_1.remoteId).toBe(11);
  expect(controller.redos.act_1.remoteId).toBe(22);
  expect(controller.selectedTakes.act_1).toBe('retake');
});

test('discarding a Retake keeps the working Original and another Speech Act intact', async () => {
  await record(controller.startRecording);
  const first = controller.pendingOriginals.act_1;
  await record(controller.startRedo);
  act(() => controller.cancelRetake('act_1'));
  await record(() => controller.startRecording('act_2'));

  expect(controller.pendingOriginals.act_1).toBe(first);
  expect(controller.pendingOriginals.act_2).toBeDefined();
  expect(controller.pendingRetakes.act_1).toBeUndefined();
  expect(api.saveRecording).not.toHaveBeenCalled();
  expect(api.replaceOriginal).not.toHaveBeenCalled();
});

async function loadSavedPair() {
  act(() => { ReactDOM.unmountComponentAtNode(host); });
  api.loadRecordingsMeta.mockResolvedValue([
    { id: 11, speechActId: 'act_1', recordingType: 'active' },
    { id: 22, speechActId: 'act_1', recordingType: 'redo' },
    { id: 44, speechActId: 'act_2', recordingType: 'active' },
  ]);
  await act(async () => { ReactDOM.render(<Harness />, host); });
}

test('promoting a saved Retake makes a previewable draft and Cancel restores the saved pair', async () => {
  await loadSavedPair();
  act(() => controller.promoteRetake('act_1'));
  api.fetchRecordingAudioUrl.mockResolvedValueOnce('blob:saved-retake');
  await act(async () => { await controller.togglePlayPlayback('act_1', 'review'); });
  expect(playedAudio.src).toBe('blob:saved-retake');
  expect(api.replaceOriginal).not.toHaveBeenCalled();
  act(() => controller.cancelOriginal('act_1'));
  expect(controller.pendingOriginals.act_1).toBeUndefined();
  expect(controller.recordings.act_1.remoteId).toBe(11);
  expect(controller.redos.act_1.remoteId).toBe(22);
});

test('can save a promoted saved Retake directly', async () => {
  await loadSavedPair();
  act(() => controller.promoteRetake('act_1'));
  api.replaceOriginal.mockResolvedValueOnce({ id: 22 });
  await act(async () => { await controller.saveOriginal('act_1'); });
  expect(api.replaceOriginal).toHaveBeenCalledWith(expect.objectContaining({
    originalId: 11, retakeId: 22, audioBlob: null,
  }));
  expect(controller.recordings.act_1.remoteId).toBe(22);
  expect(controller.redos.act_1).toBeUndefined();
});

test('can redo a promoted saved Retake and retry a failed final save', async () => {
  await loadSavedPair();
  act(() => controller.promoteRetake('act_1'));
  await record(controller.startRedo);
  const finalDraft = controller.pendingRetakes.act_1;
  act(() => controller.promoteRetake('act_1'));
  api.replaceOriginal.mockRejectedValueOnce(new Error('Server unavailable'));
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await act(async () => { await controller.saveOriginal('act_1'); });
  } finally {
    warning.mockRestore();
  }
  expect(controller.saveStatus.act_1).toBe('error');
  expect(controller.pendingOriginals.act_1.audioUrl).toBe(finalDraft.audioUrl);
  expect(controller.recordings.act_1.remoteId).toBe(11);
  expect(controller.redos.act_1.remoteId).toBe(22);

  await act(async () => { await controller.saveOriginal('act_1'); });
  expect(api.replaceOriginal).toHaveBeenLastCalledWith(expect.objectContaining({
    speechActId: 'act_1', originalId: 11, retakeId: 22, audioBlob: finalDraft.blob,
  }));
  expect(controller.recordings.act_1.remoteId).toBe(33);
  expect(controller.redos.act_1).toBeUndefined();
  expect(controller.archivedTakes.act_1).toBeUndefined();
  expect(controller.recordings.act_2.remoteId).toBe(44);
});

test('reload restores an earlier Original selected for the skit', async () => {
  act(() => { ReactDOM.unmountComponentAtNode(host); });
  api.loadRecordingsMeta.mockResolvedValue([
    { id: 11, speechActId: 'act_1', recordingType: 'archive_11', mimeType: 'audio/webm' },
    { id: 22, speechActId: 'act_1', recordingType: 'active', selectedTake: 'archive', selectedRecordingId: 11, mimeType: 'audio/webm' },
    { id: 33, speechActId: 'act_1', recordingType: 'redo', mimeType: 'audio/webm' },
  ]);
  await act(async () => { ReactDOM.render(<Harness />, host); });
  expect(controller.recordings.act_1.remoteId).toBe(22);
  expect(controller.archivedTakes.act_1[0].remoteId).toBe(11);
  expect(controller.redos.act_1.remoteId).toBe(33);
  expect(controller.selectedTakes.act_1).toBe('archive:11');
});

test('a take that is not saved yet is kept on this computer, and leaves it once saved', async () => {
  await record(controller.startRecording);
  await settle();
  const kept = await vaulted();
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ actId: 'act_1', slot: 'original', blob: controller.pendingOriginals.act_1.blob });
  await act(async () => { await controller.saveOriginal('act_1'); });
  await settle();
  expect(await vaulted()).toHaveLength(0);
});

test('cancelling a take removes it from this computer', async () => {
  await record(controller.startRecording);
  await settle();
  act(() => controller.cancelOriginal('act_1'));
  await settle();
  expect(await vaulted()).toHaveLength(0);
});

test('a failed save keeps the take; after a reload it comes back, ready to save', async () => {
  await record(controller.startRecording);
  const blob = controller.pendingOriginals.act_1.blob;
  api.saveRecording.mockRejectedValueOnce(new Error('Server unavailable'));
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try { await act(async () => { await controller.saveOriginal('act_1'); }); } finally { warning.mockRestore(); }
  expect(controller.warningMessage).toMatch(/kept on this computer/);
  await settle();
  expect(await vaulted()).toHaveLength(1);

  act(() => { ReactDOM.unmountComponentAtNode(host); });
  const state = jest.spyOn(recordingData, 'getState').mockReturnValue({ speechActs: [{ id: 'act_1', speaker: 'A', text: 'Hallo' }] });
  try {
    await act(async () => { ReactDOM.render(<Harness />, host); });
    await settle();
    expect(controller.pendingOriginals.act_1.blob).toBe(blob);
    expect(controller.reviewSelections.act_1).toBe('original');
    expect(controller.warningMessage).toMatch(/not saved yet/);
    await act(async () => { await controller.saveOriginal('act_1'); });
    expect(api.saveRecording).toHaveBeenLastCalledWith(expect.objectContaining({ speechActId: 'act_1', audioBlob: blob }));
    expect(controller.recordings.act_1.remoteId).toBe(11);
  } finally { state.mockRestore(); }
  await settle();
  expect(await vaulted()).toHaveLength(0);
});

test('a take from a line that is no longer in the script is not restored', async () => {
  await record(controller.startRecording);
  await settle();
  act(() => { ReactDOM.unmountComponentAtNode(host); });
  const state = jest.spyOn(recordingData, 'getState').mockReturnValue({ speechActs: [{ id: 'act_9', speaker: 'B', text: 'x' }] });
  try {
    await act(async () => { ReactDOM.render(<Harness />, host); });
    await settle();
    expect(controller.pendingOriginals.act_1).toBeUndefined();
  } finally { state.mockRestore(); }
});

test('after signing in again, a take whose save failed is saved automatically', async () => {
  await record(controller.startRecording);
  api.saveRecording.mockRejectedValueOnce(new Error('login required'));
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try { await act(async () => { await controller.saveOriginal('act_1'); }); } finally { warning.mockRestore(); }
  expect(controller.saveStatus.act_1).toBe('error');
  await act(async () => { window.dispatchEvent(new CustomEvent('tdp-login-restored')); await Promise.resolve(); });
  await settle();
  expect(api.saveRecording).toHaveBeenCalledTimes(2);
  expect(controller.saveStatus.act_1).toBe('saved');
  expect(await vaulted()).toHaveLength(0);
});

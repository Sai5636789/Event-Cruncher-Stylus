import React from 'react';
import ReactDOM from 'react-dom';
import { act } from 'react-dom/test-utils';
import { renderToStaticMarkup } from 'react-dom/server';
import SpeechActs from './SpeechActs';
import { removeSpeechActsFromEcs } from '../services/speechActsTransfer';

jest.mock('../services/speechActsTransfer', () => ({
  ...jest.requireActual('../services/speechActsTransfer'),
  removeSpeechActsFromEcs: jest.fn(),
}));

const speechActs = [{ id: 'line-a', speaker: 'Anna', text: 'Guten Morgen!' }];
const original = { audioUrl: 'blob:original', savedToBackend: true };
const retake = { audioUrl: 'blob:retake', savedToBackend: true };

function makeController(overrides = {}) {
  return {
    selectedSpeechActId: 'line-a', activeRecordingActId: null,
    activeRecordingType: 'active', recordingStatus: 'idle', formattedDuration: '0:00',
    activePlayingActId: null, activePlayingVersion: null, playbackStatus: 'idle',
    recordings: { 'line-a': original }, redos: {}, pendingOriginals: {}, pendingRetakes: {},
    selectedTakes: {}, reviewSelections: {}, selectionStatus: {}, saveStatus: {},
    selectSpeechAct: jest.fn(), startRecording: jest.fn(), startRedo: jest.fn(),
    stopRecording: jest.fn(), togglePlayPlayback: jest.fn(), cancelOriginal: jest.fn(),
    saveOriginal: jest.fn(), selectReviewTake: jest.fn(), cancelRetake: jest.fn(),
    selectTake: jest.fn(), promoteRetake: jest.fn(), deleteRecording: jest.fn(),
    downloadRecording: jest.fn(), ...overrides,
  };
}

function renderControls(overrides = {}) {
  return renderToStaticMarkup(<SpeechActs speechActs={speechActs} controller={makeController(overrides)} />);
}

test('one saved take shows Play and Redo without a take switch', () => {
  const html = renderControls();
  expect(html).toContain('Original saved');
  expect(html).toContain('>Play</button>');
  expect(html).toContain('>Redo</button>');
  expect(html).not.toContain('tdp-recording-take-switch');
});

test('two saved takes show one Play button and a reversible take switch', () => {
  const html = renderControls({
    redos: { 'line-a': retake }, selectedTakes: { 'line-a': 'retake' },
  });
  expect(html).toContain('tdp-recording-take-switch');
  expect(html).toContain('aria-pressed="false" class=""');
  expect(html).toContain('aria-pressed="true" class="tdp-take-selected"');
  expect(html).toContain('>Original</button>');
  expect(html).toContain('>Retake</button>');
  expect(html).toContain('2 takes available');
  expect(html).toContain('Use in skit:');
  expect((html.match(/>Play<\/button>/g) || []).length).toBe(1);
  expect(html).toContain('>Make Retake Original</button>');
});

test('promoted Retake leaves an Earlier Original in the take switch', () => {
  const html = renderControls({
    archivedTakes: { 'line-a': [{ remoteId: 11, audioUrl: 'blob:earlier-original' }] },
    selectedTakes: { 'line-a': 'archive:11' },
  });
  expect(html).toContain('2 takes available');
  expect(html).toContain('>Earlier Original 1</button>');
  expect(html).not.toContain('>Retake</button>');
  expect(html).not.toContain('>Make Retake Original</button>');
});

test('a new Retake must be promoted or discarded before saving', () => {
  const html = renderControls({
    pendingRetakes: { 'line-a': { audioUrl: 'blob:preview' } },
  });
  expect(html).toContain('>Preview</button>');
  expect(html).toContain('>Make Retake Original</button>');
  expect(html).toContain('>Discard Retake</button>');
  expect(html).not.toContain('>Save Original</button>');
  expect(html).not.toContain('>Save Retake</button>');
});

test('after recording or promoting an Original, you can retake again or save', () => {
  const html = renderControls({
    pendingOriginals: { 'line-a': { remoteId: 22, replacesOriginalId: 11 } },
  });
  expect(html).toContain('>Preview</button>');
  expect(html).toContain('>Record Retake</button>');
  expect(html).toContain('>Save Original</button>');
  expect(html).toContain('Original not saved');
  expect(html).not.toContain('>Make Retake Original</button>');
});

test('More closes on an outside click and Escape', () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  act(() => { ReactDOM.render(<SpeechActs speechActs={speechActs} controller={makeController()} />, host); });
  const more = host.querySelector('.tdp-recording-take-more-toggle');
  act(() => { more.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(host.querySelector('.tdp-recording-take-more-actions')).not.toBeNull();
  act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
  expect(host.querySelector('.tdp-recording-take-more-actions')).toBeNull();
  act(() => { more.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(host.querySelector('.tdp-recording-take-more-actions')).toBeNull();
  act(() => { ReactDOM.unmountComponentAtNode(host); });
  host.remove();
});

test('deleting a card removes its line from ECS and shows why when that was refused', async () => {
  removeSpeechActsFromEcs.mockRejectedValue(new Error('The What? worksheet is locked after the first Spin, so this line is still in ECS.'));
  const onDeleteSpeechAct = jest.fn();
  const host = document.createElement('div');
  document.body.appendChild(host);
  act(() => { ReactDOM.render(<SpeechActs speechActs={speechActs} controller={makeController()} onDeleteSpeechAct={onDeleteSpeechAct} />, host); });
  const remove = host.querySelector('[aria-label="Delete Anna\'s line"]');
  await act(async () => { remove.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(onDeleteSpeechAct).toHaveBeenCalledWith('line-a');
  expect(removeSpeechActsFromEcs).toHaveBeenCalledWith(['line-a']);
  expect(host.querySelector('[role="alert"]').textContent).toMatch(/still in ECS/);
  ReactDOM.unmountComponentAtNode(host);
  host.remove();
});

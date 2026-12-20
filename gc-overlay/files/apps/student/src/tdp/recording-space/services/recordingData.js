/**
 * TDP Recording Space Data & Draft Persistence Service
 *
 * Manages reactive state and workspace draft persistence for:
 * - Sentence Bank text editor (Change 2)
 * - Script paragraph editor (Change 3)
 * - Speech Acts entries ({ id, speaker, text, category }) (Change 6)
 *
 * Compatible with React 16.8 (zero Redux overhead, pure immutable state).
 */

import { useState, useEffect } from 'react';
import { parseScript, formatScript } from './scriptDialogue';
import { getWorkspaceSession, subscribeWorkspace, updateWorkspaceData } from './workspaceSession';

export function getScriptId() {
  const session = getWorkspaceSession();
  if (!session.data) throw new Error('Your workspace is not ready.');
  return session.data.scriptId;
}

// Helper: Generate stable unique identifiers
export function generateId(prefix = 'item') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
}

const DEFAULT_SENTENCE_BANK_TEXT = '';
const DEFAULT_SCRIPT_TEXT = '';
const DEFAULT_SPEECH_ACTS = [];
function loadInitialState() {
  return { sentenceBankText: '', scriptText: '', speechActs: [], scriptDraftLines: [] };
}

function draftLines(text, previous) {
  try { return parseScript(text, previous); }
  catch (_) { return [{ id: generateId('act'), speaker: '', text, category: 'Dialogue' }]; }
}
let state = loadInitialState();
state.scriptDraftLines = state.scriptDraftLines || draftLines(state.scriptText, state.speechActs);
const listeners = new Set();

function emitChange() {
  updateWorkspaceData({
    sentenceBankText: state.sentenceBankText, scriptText: state.scriptText,
    scriptDraftLines: state.scriptDraftLines, speechActs: state.speechActs,
  });

}

let hydratedData;
subscribeWorkspace(session => {
  if (session.locked) {
    hydratedData = null; state = loadInitialState(); listeners.forEach(listener => listener(state)); return;
  }
  if (!session.data || session.data === hydratedData) return;
  hydratedData = session.data;
  state = { sentenceBankText: session.data.sentenceBankText, scriptText: session.data.scriptText,
    speechActs: session.data.speechActs || [], scriptDraftLines: session.data.scriptDraftLines || draftLines(session.data.scriptText, session.data.speechActs || []) };
  listeners.forEach(listener => listener(state));
});

export const recordingData = {
  getState() {
    return state;
  },

  // ── Sentence Bank Action (Change 2) ──
  setSentenceBankText(text) {
    state = {
      ...state,
      sentenceBankText: text,
    };
    emitChange();
  },

  // ── Script Editor Action (Change 3) ──
  setScriptText(text) {
    state = {
      ...state,
      scriptText: text,
      scriptDraftLines: draftLines(text, state.speechActs),
    };
    emitChange();
  },

  setScriptDraftLines(lines) {
    state = { ...state, scriptDraftLines: lines, scriptText: formatScript(lines) };
    emitChange();
  },

  commitSavedScript(text, lines) {
    // Do not overwrite a newer edit made while the request was in flight.
    if (state.scriptText !== text) return;
    state = { ...state, speechActs: lines, scriptDraftLines: lines };
    emitChange();
  },

  // ── Speech Acts Actions (Change 6) ──
  addSpeechAct(speaker, text, category = 'Dialogue') {
    if (!speaker || !text) return;
    const newAct = {
      id: generateId('act'),
      speaker: speaker.trim(),
      text: text.trim(),
      category: category ? category.trim() : 'Dialogue',
    };
    state = {
      ...state,
      speechActs: [...state.speechActs, newAct],
    };
    state = { ...state, scriptText: formatScript(state.speechActs), scriptDraftLines: state.speechActs.map(act => ({ ...act })) };
    emitChange();
    return newAct;
  },

  updateSpeechAct(id, speaker, text, category) {
    state = {
      ...state,
      speechActs: state.speechActs.map((act) =>
        act.id === id
          ? {
              ...act,
              speaker: speaker !== undefined ? speaker.trim() : act.speaker,
              text: text !== undefined ? text.trim() : act.text,
              category: category !== undefined ? category.trim() : act.category,
            }
          : act
      ),
    };
    state = { ...state, scriptText: formatScript(state.speechActs), scriptDraftLines: state.speechActs.map(act => ({ ...act })) };
    emitChange();
  },

  deleteSpeechAct(id) {
    state = {
      ...state,
      speechActs: state.speechActs.filter((a) => a.id !== id),
    };
    state = { ...state, scriptText: formatScript(state.speechActs), scriptDraftLines: state.speechActs.map(act => ({ ...act })) };
    emitChange();
  },

  resetToDefaults() {
    state = {
      sentenceBankText: DEFAULT_SENTENCE_BANK_TEXT,
      scriptText: DEFAULT_SCRIPT_TEXT,
      speechActs: DEFAULT_SPEECH_ACTS,
      scriptDraftLines: draftLines(DEFAULT_SCRIPT_TEXT, DEFAULT_SPEECH_ACTS),
    };
    emitChange();
  },

  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/**
 * React 16.8 compatible hook for subscribing to recording space data.
 */
export function useRecordingData() {
  const [data, setData] = useState(recordingData.getState());

  useEffect(() => {
    const unsubscribe = recordingData.subscribe((newData) => {
      setData(newData);
    });
    return unsubscribe;
  }, []);

  return data;
}

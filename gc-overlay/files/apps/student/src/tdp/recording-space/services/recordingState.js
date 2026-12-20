import { useState, useEffect } from 'react';

/**
 * Feature flag: Enable or disable TDP Recording Space.
 * When false, GC behaves 100% identically to its pristine upstream version.
 */
export const ENABLE_TDP_RECORDING = true;

export const RECORDING_PANEL_PRESETS = {
  MINIMIZE: 85,
  MAXIMIZE: 25,
  RESTORE: 65,
};

const STORAGE_KEY = 'tdp_recording_split_ratio';

function getInitialSplitRatio() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = parseFloat(saved);
      if (!isNaN(parsed) && parsed >= 15 && parsed <= 85) {
        return parsed;
      }
    }
  } catch (e) {}
  return 65; // Percentage of width allocated to GC (default: 65% GC, 35% Recording Space)
}

// Internal state store
let state = {
  isOpen: false,
  splitRatio: getInitialSplitRatio(),
};

const listeners = new Set();

function emitChange() {
  listeners.forEach((listener) => {
    try {
      listener(state);
    } catch (e) {
      console.error('Error in recordingState listener:', e);
    }
  });
}

export const recordingState = {
  getState() {
    return state;
  },

  isOpen() {
    return state.isOpen;
  },

  getSplitRatio() {
    return state.splitRatio;
  },

  open() {
    state = { ...state, isOpen: true };
    emitChange();
  },

  close() {
    state = { ...state, isOpen: false };
    emitChange();
  },

  toggle() {
    state = { ...state, isOpen: !state.isOpen };
    emitChange();
  },

  setSplitRatio(ratio) {
    // Clamp split ratio between 15% and 85% to maintain usable panel widths
    const clamped = Math.max(15, Math.min(85, Math.round(ratio * 10) / 10));
    state = { ...state, splitRatio: clamped };
    try {
      localStorage.setItem(STORAGE_KEY, String(clamped));
    } catch (e) {}
    emitChange();
  },

  // Presets from Section 2 of Master Prompt
  minimize() {
    this.setSplitRatio(85); // 85% GC, 15% compact Recording Space
  },

  maximize() {
    this.setSplitRatio(25); // 25% GC, 75% large Recording Space
  },

  restore() {
    this.setSplitRatio(65); // Default 65/35
  },

  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/**
 * React 16.8 compatible hook for subscribing to recording state changes.
 */
export function useRecordingState() {
  const [currentState, setCurrentState] = useState(recordingState.getState());

  useEffect(() => {
    const unsubscribe = recordingState.subscribe((newState) => {
      setCurrentState(newState);
    });
    return unsubscribe;
  }, []);

  return currentState;
}


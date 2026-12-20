/**
 * TDP Recording Space Module Entry Point
 * 
 * Provides an isolated, modular voice recording space designed to integrate seamlessly
 * alongside Grammar Cruncher with near-zero Git conflicts and zero Redux overhead.
 */

export const ENABLE_TDP_RECORDING = true;

export { default as RecordingWorkspace } from './layout/RecordingWorkspace';
export { default as RecordingSpace } from './components/RecordingSpace';
export {
  recordingState,
  useRecordingState,
  RECORDING_PANEL_PRESETS
} from './services/recordingState';
export {
  recordingData,
  useRecordingData
} from './services/recordingData';
export { default as useAudioRecorder } from './hooks/useAudioRecorder';
export { default as useSpeechActsRecorder } from './hooks/useSpeechActsRecorder';
export { default as useSharedRecordingController } from './hooks/useSharedRecordingController';


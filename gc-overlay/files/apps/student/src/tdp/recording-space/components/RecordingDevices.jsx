import React from 'react';

/**
 * Recording Devices Component (Slide 1 — Middle Column)
 *
 * Implements Professor Will's Requirements:
 * - Consistent playback indicators for EVERY Speech Act.
 * - Accurate representation of audio output device (Headphones, Speaker, Neutral).
 * - Full-Script Sequential Playback control:
 *     - "▶ Play Full Script" plays ONLY active recordings in sequence
 *     - Advances automatically from utterance to utterance on 'ended'
 *     - Displays progress indicator
 * - Redo Recording workflow integration:
 *     - "↺ Redo" button initiates a candidate redo session without losing original
 *     - Context badge when selected utterance has a pending redo candidate
 * - Red microphone feedback during live recording.
 * - Responsive layout adaptation across wide, medium, and compact workspace widths.
 */
export default function RecordingDevices({
  controller,
  selectedSpeechAct = null,
  speechActs = [],
}) {
  const {
    selectedSpeechActId,
    activeRecordingType,
    recordingStatus,
    formattedDuration,
    activePlayingActId,
    activePlayingVersion,
    playbackStatus,
    outputType = 'unknown',
    recordings = {},
    redos = {},
    pendingOriginals = {},
    pendingRetakes = {},
    selectedTakes = {},
    selectionStatus = {},
    saveStatus = {},
    fullScriptStatus = 'idle',
    fullScriptProgress = { current: 0, total: 0 },
    micError,
    warningMessage,
    isDownloadingMp3 = false,
    downloadProgress = 0,
    startRecording,
    startRedo,
    pauseRecording,
    resumeRecording,
    stopRecording,
    togglePlayPlayback,
    playFullScript,
    pauseFullScript,
    resumeFullScript,
    stopFullScript,
    downloadRecording,
  } = controller;

  const isRecording = recordingStatus === 'recording';
  const isPaused = recordingStatus === 'paused';
  const isRequesting = recordingStatus === 'requesting';
  const isPlaying = playbackStatus === 'playing';
  const isRecordingRedo = isRecording && activeRecordingType === 'redo';

  // Current playing speaker info (works whether started from Speech Acts or Recording Devices)
  const playingSpeechAct = activePlayingActId
    ? speechActs.find((a) => a.id === activePlayingActId) || selectedSpeechAct
    : selectedSpeechAct;
  const playingSpeaker = playingSpeechAct ? playingSpeechAct.speaker : 'None';

  // Check if currently selected Speech Act has an active recording or pending redo
  const selectedRec = selectedSpeechActId ? recordings[selectedSpeechActId] : null;
  const selectedRedo = selectedSpeechActId ? redos[selectedSpeechActId] : null;
  const hasRecordingForSelected = Boolean(selectedRec && (selectedRec.audioUrl || selectedRec.remoteId));
  const hasRedoForSelected = Boolean(selectedRedo && (selectedRedo.audioUrl || selectedRedo.remoteId));
  const hasPendingOriginal = Boolean(selectedSpeechActId && pendingOriginals[selectedSpeechActId]);
  const hasPendingRetake = Boolean(selectedSpeechActId && pendingRetakes[selectedSpeechActId]);
  const hasPendingForSelected = hasPendingOriginal || hasPendingRetake;
  const selectedTake = selectedTakes[selectedSpeechActId] || 'original';
  const selectedTakeLabel = selectedTake === 'retake' && hasRedoForSelected ? 'Retake'
    : selectedTake.indexOf('archive:') === 0 ? 'Earlier Original' : 'Original';
  const isSwitchingTake = selectionStatus[selectedSpeechActId] === 'saving';
  const isSavingOriginal = saveStatus[selectedSpeechActId] === 'saving';

  const selectedSpeaker = selectedSpeechAct ? selectedSpeechAct.speaker : 'None';

  // Active output device indicator
  const isHeadphonesActive = isPlaying && outputType === 'headphones';
  const isSpeakerActive = isPlaying && outputType === 'speakers';
  const isNeutralActive = isPlaying && outputType === 'unknown';

  // Count how many utterances have active recordings
  const activeRecordingsCount = speechActs.filter(
    (a) => recordings[a.id] && (recordings[a.id].audioUrl || recordings[a.id].remoteId)
  ).length;

  const handleRecordButtonClick = () => {
    if (isRequesting || isSavingOriginal || isSwitchingTake ||
        (hasPendingRetake && !isRecording && !isPaused)) return;
    if (isRecording) {
      pauseRecording();
    } else if (isPaused) {
      resumeRecording();
    } else if (hasRecordingForSelected || hasPendingOriginal) {
      // If already recorded, clicking Record initiates Redo candidate
      startRedo(selectedSpeechActId);
    } else {
      startRecording(selectedSpeechActId);
    }
  };

  const handlePlayButtonClick = () => {
    if (isSwitchingTake) return;
    if (isPlaying && activePlayingActId) {
      togglePlayPlayback(activePlayingActId, activePlayingVersion || 'selected');
    } else if (hasPendingForSelected) {
      togglePlayPlayback(selectedSpeechActId, 'review');
    } else if (hasRecordingForSelected) {
      togglePlayPlayback(selectedSpeechActId, 'selected');
    }
  };

  return (
    <div className="tdp-recording-panel tdp-recording-devices-panel">
      <div className="tdp-recording-panel-header tdp-recording-devices-header">
        <h3 className="tdp-recording-panel-title">Recording Devices</h3>
      </div>

      {/* Selected Speaker Context Banner */}
      <div className="tdp-recording-context-pill">
        <span className="tdp-recording-context-label">
          {isPlaying ? (activePlayingVersion === 'redo' ? 'Playing Retake:' : 'Playing:') : 'Speaker:'}
        </span>{' '}
        <strong>{isPlaying ? playingSpeaker : selectedSpeaker}</strong>
      </div>

      {/* ── Device Icons Stack ── */}
      <div className="tdp-recording-device-icons-stack">
        {/* Microphone — turns red during active recording */}
        <div
          className={`tdp-recording-device-unit ${
            isRecording
              ? 'tdp-recording-mic-active'
              : isPaused
              ? 'tdp-recording-mic-paused'
              : isRequesting
              ? 'tdp-recording-mic-requesting'
              : ''
          }`}
          title={
            isRecordingRedo
              ? `Microphone: Recording Redo for ${selectedSpeaker}...`
              : isRecording
              ? `Microphone: Recording ${selectedSpeaker}...`
              : isPaused
              ? 'Microphone: Paused'
              : isRequesting
              ? 'Microphone: Accessing permission...'
              : 'Microphone: Ready'
          }
        >
          <svg
            className="tdp-recording-device-svg tdp-recording-mic-svg"
            viewBox="0 0 24 24"
            width="46"
            height="46"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          >
            <rect x="9" y="2" width="6" height="12" rx="3" />
            <path d="M5 10v1a7 7 0 0 0 14 0v-1" />
            <line x1="12" y1="18" x2="12" y2="22" />
            <line x1="8" y1="22" x2="16" y2="22" />
          </svg>
          <span className="tdp-recording-device-label">
            {isRecordingRedo ? (
              <strong style={{ color: '#dc2626' }}>Redo...</strong>
            ) : isRecording ? (
              <strong style={{ color: '#dc2626' }}>Recording...</strong>
            ) : isPaused ? (
              <strong style={{ color: '#d97706' }}>Paused</strong>
            ) : isRequesting ? (
              'Accessing...'
            ) : (
              'Microphone'
            )}
          </span>
        </div>

        {/* Headphones — active ONLY when output is verified as headphones */}
        <div
          className={`tdp-recording-device-unit ${
            isHeadphonesActive ? 'tdp-recording-headphones-active' : ''
          }`}
          title={
            isHeadphonesActive
              ? `Playing audio through Headphones (${playingSpeaker})`
              : 'Headphones (Idle)'
          }
        >
          <svg
            className="tdp-recording-device-svg tdp-recording-headphones-svg"
            viewBox="0 0 24 24"
            width="46"
            height="46"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          >
            <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
            <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
          </svg>
          <span className="tdp-recording-device-label">
            {isHeadphonesActive ? (
              <strong style={{ color: '#2563eb' }}>Headphones</strong>
            ) : (
              'Headphones'
            )}
          </span>
        </div>

        {/* Speaker — active ONLY when output is verified as speakers */}
        <div
          className={`tdp-recording-device-unit ${
            isSpeakerActive ? 'tdp-recording-speaker-active' : ''
          }`}
          title={
            isSpeakerActive
              ? `Playing audio through Speakers (${playingSpeaker})`
              : 'Speakers (Idle)'
          }
        >
          <svg
            className="tdp-recording-device-svg tdp-recording-speaker-svg"
            viewBox="0 0 24 24"
            width="46"
            height="46"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          >
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
          </svg>
          <span className="tdp-recording-device-label">
            {isSpeakerActive ? (
              <strong style={{ color: '#16a34a' }}>Speaker</strong>
            ) : (
              'Speaker'
            )}
          </span>
        </div>
      </div>

      {/* Neutral Hardware Fallback Pill */}
      {isNeutralActive && (
        <div className="tdp-recording-neutral-pill" role="status">
          <span className="tdp-recording-neutral-dot" />
          Audio Output Active ({playingSpeaker})
        </div>
      )}

      {/* ── Slide 1 Timer Display: 00:00 ── */}
      <div className="tdp-recording-timer-container">
        <span
          className={`tdp-recording-timer ${
            isRecording ? 'tdp-recording-timer-live' : ''
          }`}
        >
          {formattedDuration}
        </span>
        {isRecordingRedo && <span className="tdp-recording-pulse-tag" style={{ background: '#7c3aed' }}>REDO</span>}
        {isRecording && !isRecordingRedo && <span className="tdp-recording-pulse-tag">REC</span>}
        {isPaused && <span className="tdp-recording-paused-tag">PAUSED</span>}
        {isRequesting && (
          <span className="tdp-recording-requesting-tag">WAITING MIC</span>
        )}
        {isPlaying && <span className="tdp-recording-playing-tag">PLAYING</span>}
      </div>

      {micError && (
        <div className="tdp-recording-error-banner" role="alert">
          {micError}
        </div>
      )}

      {warningMessage && (
        <div className="tdp-recording-warning-banner" role="alert">
          ℹ {warningMessage}
        </div>
      )}

      {/* ── Wireframe Controls: Stop (Square), Record (Circle), Play (Triangle) ── */}
      <div className="tdp-recording-controls-stack">
        {/* Stop Button */}
        <div className="tdp-recording-ctrl-item">
          <button
            type="button"
            className="tdp-recording-ctrl-btn tdp-recording-ctrl-stop"
            onClick={stopRecording}
            disabled={!isRecording && !isPaused}
            title={
              isRecording || isPaused
                ? 'Stop Recording'
                : 'Recording not active'
            }
            aria-label="Stop Recording"
          >
            <span className="tdp-recording-icon-stop" />
          </button>
          <span className="tdp-recording-ctrl-label">Stop</span>
        </div>

        {/* Record / Pause Button */}
        <div className="tdp-recording-ctrl-item">
          <button
            type="button"
            className={`tdp-recording-ctrl-btn tdp-recording-ctrl-record ${
              isRecording ? 'tdp-recording-btn-recording' : ''
            }`}
            onClick={handleRecordButtonClick}
            disabled={isRequesting || isSavingOriginal || isSwitchingTake ||
              (hasPendingRetake && !isRecording && !isPaused)}
            title={
              isRecording
                ? 'Pause Recording'
                : isPaused
                ? 'Resume Recording'
                : hasPendingOriginal
                ? `Record Retake for ${selectedSpeaker}`
                : hasRecordingForSelected
                ? `Record Redo for ${selectedSpeaker}`
                : `Start Recording for ${selectedSpeaker}`
            }
            aria-label="Record / Pause"
          >
            <span className="tdp-recording-circle-outer">
              <span className="tdp-recording-circle-inner" />
            </span>
          </button>
          <span className="tdp-recording-ctrl-label">
            {isRecording ? 'Pause' : isPaused ? 'Resume' : hasPendingRetake ? 'Review' : hasPendingOriginal ? 'Retake' : hasRecordingForSelected ? 'Redo' : 'Record'}
          </span>
        </div>

        {/* Play Button */}
        <div className="tdp-recording-ctrl-item">
          <button
            type="button"
            className={`tdp-recording-ctrl-btn tdp-recording-ctrl-play ${
              isPlaying ? 'tdp-recording-btn-playing' : ''
            }`}
            onClick={handlePlayButtonClick}
            disabled={isSwitchingTake || (!hasPendingForSelected && !hasRecordingForSelected && !isPlaying)}
            title={
              isPlaying
                ? `Pause ${playingSpeaker}'s Audio`
                : hasPendingForSelected
                ? `Preview ${selectedSpeaker}'s take`
                : hasRecordingForSelected
                ? `Play ${selectedSpeaker}'s ${selectedTakeLabel}`
                : `No recording available for ${selectedSpeaker}`
            }
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            <span className={isPlaying ? 'tdp-recording-icon-pause' : 'tdp-recording-icon-play'} />
          </button>
          <span className="tdp-recording-ctrl-label">
            {isPlaying ? 'Pause' : 'Play'}
          </span>
        </div>
      </div>

      {/* Secondary Actions: Redo & Download */}
      {hasRecordingForSelected && !hasPendingForSelected && (
        <div className="tdp-recording-extra-actions">
          <button
            type="button"
            className="tdp-recording-btn tdp-recording-btn-secondary tdp-recording-btn-sm"
            onClick={() => startRedo(selectedSpeechActId)}
            disabled={isSwitchingTake}
            title={`Record a new candidate version for ${selectedSpeaker}`}
          >
            ↺ Redo
          </button>
          <button
            type="button"
            className="tdp-recording-btn tdp-recording-btn-secondary tdp-recording-btn-sm"
            onClick={() => {
              const safeSpeaker = (selectedSpeaker || 'speaker')
                .toLowerCase()
                .replace(/[^a-z0-9_-]/g, '_');
              downloadRecording(
                selectedSpeechActId,
                `${safeSpeaker}-${selectedSpeechActId}.mp3`,
                'selected'
              );
            }}
            disabled={isDownloadingMp3}
            title={
              isDownloadingMp3
                ? 'Converting audio to genuine MP3, please wait...'
                : `Download ${selectedSpeaker}'s dialogue as MP3`
            }
          >
            {isDownloadingMp3
              ? `⏳ MP3 ${downloadProgress > 0 ? `${downloadProgress}%` : '...'}`
              : '⬇ Download MP3'}
          </button>
        </div>
      )}

      {/* ── Full-Script Playback Integration (Requirement 7) ── */}
      <div className="tdp-recording-full-script-card">
        <div className="tdp-recording-fs-header">
          <span className="tdp-recording-fs-title">Full Script Audio</span>
          <span className="tdp-recording-fs-badge">
            {activeRecordingsCount} of {speechActs.length}
          </span>
        </div>

        {fullScriptStatus === 'playing' || fullScriptStatus === 'paused' ? (
          <div className="tdp-recording-fs-active-controls">
            <div className="tdp-recording-fs-progress-pill">
              ▶ Playing {fullScriptProgress.current} of {fullScriptProgress.total}
            </div>
            <div className="tdp-recording-fs-btn-group">
              <button
                type="button"
                className="tdp-recording-btn tdp-recording-btn-sm tdp-recording-btn-secondary"
                onClick={fullScriptStatus === 'playing' ? pauseFullScript : resumeFullScript}
              >
                {fullScriptStatus === 'playing' ? '⏸ Pause' : '▶ Resume'}
              </button>
              <button
                type="button"
                className="tdp-recording-btn tdp-recording-btn-sm tdp-recording-btn-secondary"
                onClick={stopFullScript}
              >
                ⏹ Stop
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="tdp-recording-btn tdp-recording-btn-primary tdp-recording-btn-sm tdp-recording-btn-full"
            onClick={() => playFullScript(speechActs)}
            disabled={activeRecordingsCount === 0 || isRecording || isPaused}
            title={
              activeRecordingsCount === 0
                ? 'Record speech acts first to enable full script playback'
                : 'Play all active recordings sequentially in dialogue order'
            }
          >
            ▶ Play Full Script ({activeRecordingsCount})
          </button>
        )}
      </div>
    </div>
  );
}

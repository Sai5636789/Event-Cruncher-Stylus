import React, { useEffect, useState } from 'react';
import useReferenceVoice from '../hooks/useReferenceVoice';
import { copySpeechActsToEcs, removeSpeechActsFromEcs, transferableSpeechActs } from '../services/speechActsTransfer';

/**
 * Speech Acts Component (Slide 1 — Right Column)
 *
 * Keeps dialogue editing intact while offering one inline playback control,
 * reversible saved-take selection, and preview/save/cancel for new retakes.
 */
export default function SpeechActs({
  speechActs = [],
  onUpdateSpeechAct,
  onAddSpeechAct,
  onDeleteSpeechAct,
  controller,
}) {
  const {
    selectedSpeechActId,
    activeRecordingActId,
    activeRecordingType,
    recordingStatus,
    formattedDuration,
    activePlayingActId,
    activePlayingVersion,
    playbackStatus,
    recordings,
    redos = {},
    archivedTakes = {},
    pendingOriginals = {},
    pendingRetakes = {},
    reviewSelections = {},
    selectedTakes = {},
    selectionStatus = {},
    saveStatus = {},
    micError,
    warningMessage,
    selectSpeechAct,
    startRecording,
    startRedo,
    stopRecording,
    togglePlayPlayback,
    cancelOriginal,
    cancelRetake,
    selectReviewTake,
    saveOriginal,
    selectTake,
    promoteRetake,
    deleteRecording,
    downloadRecording,
    isDownloadingMp3,
  } = controller;

  const { voice, toggleVoice, stopVoice, prepare, prepared, normalize } = useReferenceVoice();
  // Generate every line's voice in the background as soon as it is written, so play is instant.
  useEffect(() => { prepare(speechActs.map((act) => act.text)); }, [speechActs, prepare]);
  // Recording is off while the reference voice is being prepared or playing, so the mic never picks it up.
  const voiceBusy = voice.status === 'loading' || voice.status === 'playing';
  const [showAddForm, setShowAddForm] = useState(false);
  const [newSpeaker, setNewSpeaker] = useState('');
  const [newLine, setNewLine] = useState('');
  const [copyStatus, setCopyStatus] = useState('idle');
  const [copyError, setCopyError] = useState('');
  const [openMoreId, setOpenMoreId] = useState(null);
  const hasDialogue = transferableSpeechActs(speechActs).length > 0;

  useEffect(() => {
    // Back navigation can restore a page with its previous disabled button state.
    const resetCopyStatus = () => setCopyStatus('idle');
    window.addEventListener('pageshow', resetCopyStatus);
    return () => window.removeEventListener('pageshow', resetCopyStatus);
  }, []);

  useEffect(() => {
    const closeOnOutsideClick = (event) => {
      if (!event.target.closest('.tdp-recording-take-more')) setOpenMoreId(null);
    };
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setOpenMoreId(null);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, []);

  const handleCopyToEcs = async () => {
    setCopyStatus('copying');
    setCopyError('');
    try {
      await copySpeechActsToEcs(speechActs);
    } catch (error) {
      setCopyError(error.message);
    } finally {
      setCopyStatus('idle');
    }
  };

  const handleAddSubmit = (e) => {
    e.preventDefault();
    if (newSpeaker.trim() && newLine.trim()) {
      const created = onAddSpeechAct && onAddSpeechAct(newSpeaker.trim(), newLine.trim());
      if (created && created.id) {
        selectSpeechAct(created.id);
      }
      setNewSpeaker('');
      setNewLine('');
      setShowAddForm(false);
    }
  };

  const handleCircleButtonClick = (actId, hasExistingRecording, hasOriginalDraft, e) => {
    if (e) e.stopPropagation();
    if (voiceBusy) return;

    // If currently recording this act, clicking stops it
    if (activeRecordingActId === actId) {
      stopRecording();
      return;
    }

    // If another act is actively recording, show warning through controller
    if (activeRecordingActId && activeRecordingActId !== actId) {
      startRecording(actId);
      return;
    }

    if (hasExistingRecording || hasOriginalDraft) {
      // Start recording a candidate redo
      startRedo(actId);
      return;
    }

    startRecording(actId);
  };

  const handleDeleteRecordingWithConfirm = (actId, e) => {
    if (e) e.stopPropagation();
    const confirmDelete = window.confirm(
      'Are you sure you want to delete this audio recording?'
    );
    if (confirmDelete) {
      deleteRecording(actId);
    }
  };

  const handleDeleteSpeechActCard = (actId, e) => {
    if (e) e.stopPropagation();
    deleteRecording(actId);
    if (onDeleteSpeechAct) {
      onDeleteSpeechAct(actId);
    }
    // The ECS What? worksheet drops the line too (an edit still waits for Copy to ECS).
    setCopyError('');
    removeSpeechActsFromEcs([actId]).catch((error) => setCopyError(error.message));
    if (selectedSpeechActId === actId) {
      const remaining = speechActs.filter((a) => a.id !== actId);
      if (remaining.length > 0) {
        selectSpeechAct(remaining[0].id);
      }
    }
  };

  return (
    <div
      id="tdp-recording-speech-acts"
      className="tdp-recording-panel tdp-recording-speech-acts-panel"
      tabIndex="-1"
    >
      <div className="tdp-recording-panel-header">
        <div>
          <h3 className="tdp-recording-panel-title">Speech Acts</h3>
          <span className="tdp-recording-panel-subtitle">
            (click speaker to select &bull; click circle to record)
          </span>
        </div>
        <button
          type="button"
          className="tdp-recording-copy-ecs-btn"
          onClick={handleCopyToEcs}
          disabled={copyStatus === 'copying' || !hasDialogue}
          aria-label="Copy Speech Acts to ECS"
          title={hasDialogue ? 'Copy Speech Acts to ECS' : 'Add a Speech Act with a speaker and dialogue first'}
        >
          <span className="tdp-recording-copy-link" aria-hidden="true">
            <span />
            <span />
          </span>
          <span>{copyStatus === 'copying' ? 'Copying…' : 'ECS'}</span>
        </button>
      </div>

      {copyError && <div className="tdp-recording-error-banner" role="alert">{copyError}</div>}

      {micError && (
        <div className="tdp-recording-error-banner" role="alert">
          ⚠ {micError}
        </div>
      )}

      {warningMessage && (
        <div className="tdp-recording-warning-banner" role="alert">
          ℹ {warningMessage}
        </div>
      )}

      {/* Toolbar to add speaker lines */}
      <div className="tdp-recording-speech-acts-toolbar">
        <button
          type="button"
          className="tdp-recording-wireframe-btn tdp-recording-btn-sm"
          onClick={() => setShowAddForm(!showAddForm)}
        >
          {showAddForm ? '✕ Close' : '+ Add Speaker Line'}
        </button>
      </div>

      {showAddForm && (
        <form onSubmit={handleAddSubmit} className="tdp-recording-speech-act-form">
          <div className="tdp-recording-form-row">
            <input
              type="text"
              className="tdp-recording-input tdp-recording-speaker-input"
              placeholder="Speaker name (e.g. Anna)"
              value={newSpeaker}
              onChange={(e) => setNewSpeaker(e.target.value)}
              required
              autoFocus
            />
          </div>
          <textarea
            className="tdp-recording-textarea tdp-recording-line-textarea"
            placeholder="Dialogue line (German, e.g. Guten Morgen! Wie geht es dir?)"
            value={newLine}
            onChange={(e) => setNewLine(e.target.value)}
            rows={2}
            required
          />
          <div className="tdp-recording-form-actions">
            <button
              type="submit"
              className="tdp-recording-btn tdp-recording-btn-primary tdp-recording-btn-sm"
            >
              Add Line
            </button>
          </div>
        </form>
      )}

      {/* Speech Acts Cards List */}
      <div className="tdp-recording-speech-acts-list" role="list">
        {speechActs.length === 0 ? (
          <div className="tdp-recording-empty-placeholder">
            No Speech Acts yet. Click "+ Add Speaker Line" above to add dialogue.
          </div>
        ) : (
          speechActs.map((item) => {
            const isSelected = selectedSpeechActId === item.id;
            const isRecordingThis =
              activeRecordingActId === item.id &&
              (recordingStatus === 'recording' || recordingStatus === 'paused');
            const isRecordingRedo = isRecordingThis && activeRecordingType === 'redo';

            const rec = recordings[item.id];
            const redo = redos[item.id];
            const earlierOriginals = archivedTakes[item.id] || [];
            const pendingOriginal = pendingOriginals[item.id];
            const pendingRetake = pendingRetakes[item.id];
            const hasRecording = Boolean(rec && (rec.audioUrl || rec.remoteId));
            const hasRedo = Boolean(redo && (redo.audioUrl || redo.remoteId));
            const hasPending = Boolean(pendingOriginal || pendingRetake);
            const isPendingRetake = Boolean(pendingRetake);
            const hasOriginalDraft = Boolean(pendingOriginal && !pendingRetake);
            const selectedTake = selectedTakes[item.id] || 'original';
            const reviewTake = reviewSelections[item.id] || 'original';
            const isSwitchingTake = selectionStatus[item.id] === 'saving';

            const actSaveStatus = (saveStatus || {})[item.id];
            const isSavingPending = actSaveStatus === 'saving';
            const reviewDisabled = isSavingPending || isSwitchingTake || recordingStatus === 'requesting';
            const isPlayingOriginal =
              activePlayingActId === item.id &&
              activePlayingVersion === 'original' &&
              playbackStatus === 'playing';
            const isPlayingRedo =
              activePlayingActId === item.id &&
              activePlayingVersion === 'redo' &&
              playbackStatus === 'playing';
            const reviewVersion = reviewTake === 'retake' && isPendingRetake ? 'preview-retake'
              : pendingOriginal ? 'preview-original' : 'original';
            const isPlayingReview =
              activePlayingActId === item.id &&
              activePlayingVersion === reviewVersion &&
              playbackStatus === 'playing';
            const isPlayingSelected = selectedTake === 'retake' ? isPlayingRedo
              : selectedTake.indexOf('archive:') === 0
                ? activePlayingActId === item.id && activePlayingVersion === selectedTake && playbackStatus === 'playing'
                : isPlayingOriginal;

            return (
              <div
                key={item.id}
                className={`tdp-recording-speech-act-card ${
                  isSelected ? 'tdp-recording-speech-act-selected' : ''
                } ${isRecordingThis ? 'tdp-recording-speech-act-recording' : ''} ${
                  hasRecording ? 'tdp-recording-speech-act-has-audio' : ''
                }`}
                role="listitem"
                onClick={() => selectSpeechAct(item.id)}
                title={`Click to select ${item.speaker}`}
              >
                {/* ── Left / Content Area: Editable Speaker & Dialogue ── */}
                <div className="tdp-recording-speech-act-body">
                  <div className="tdp-recording-sa-header-row">
                    <input
                      type="text"
                      className="tdp-recording-speaker-editable-input"
                      value={item.speaker}
                      onChange={(e) =>
                        onUpdateSpeechAct &&
                        onUpdateSpeechAct(item.id, e.target.value, item.text)
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        selectSpeechAct(item.id);
                      }}
                      title="Click to edit speaker name"
                      placeholder="Speaker"
                    />
                    <span className="tdp-recording-colon">:</span>

                    {/* Status Badge */}
                    {isRecordingRedo ? (
                      <span className="tdp-recording-badge-live-rec tdp-recording-badge-live-redo">
                        <span className="tdp-recording-live-pulse" />
                        REC REDO {formattedDuration}
                      </span>
                    ) : isRecordingThis ? (
                      <span className="tdp-recording-badge-live-rec">
                        <span className="tdp-recording-live-pulse" />
                        REC {formattedDuration}
                      </span>
                    ) : hasPending ? (
                      <span className="tdp-recording-badge-comparison">
                        {isSavingPending
                          ? 'Saving…'
                          : isPendingRetake ? 'Review Retake' : 'Original not saved'}
                      </span>
                    ) : actSaveStatus === 'saving' ? (
                      <span className="tdp-recording-badge-saving">
                        Saving…
                      </span>
                    ) : actSaveStatus === 'saved' || (rec && rec.savedToBackend) ? (
                      <span className="tdp-recording-badge-saved" title="Saved recordings remain available after a page refresh">
                        {1 + Number(hasRedo) + earlierOriginals.length > 1
                          ? `${1 + Number(hasRedo) + earlierOriginals.length} takes available`
                          : 'Original saved'}
                      </span>
                    ) : hasRecording ? (
                      <span className="tdp-recording-badge-recorded">
                        Original not saved
                      </span>
                    ) : (
                      <span className="tdp-recording-badge-ready">
                        ○ Ready
                      </span>
                    )}

                    {/* Hear this line in the German reference voice */}
                    {(() => {
                      const mine = voice.id === item.id ? voice.status : 'idle';
                      const lineState = prepared[normalize(item.text)];
                      const label = mine === 'loading' ? 'Preparing voice… (click to cancel)'
                        : mine === 'playing' ? `Pause ${item.speaker}'s line`
                        : mine === 'paused' ? `Resume ${item.speaker}'s line`
                        : lineState === 'preparing' ? `Hear ${item.speaker}'s line (voice still being prepared)`
                        : `Hear ${item.speaker}'s line`;
                      return (
                        <button
                          type="button"
                          className={`tdp-recording-voice-btn tdp-recording-voice-${mine} ${mine === 'idle' && lineState === 'preparing' ? 'tdp-recording-voice-preparing' : ''}`}
                          onClick={(e) => { e.stopPropagation(); toggleVoice(item.id, item.text); }}
                          disabled={!item.text.trim() || recordingStatus === 'recording' || recordingStatus === 'paused'}
                          title={mine === 'error' ? voice.error : label}
                          aria-label={label}
                          aria-pressed={mine === 'playing'}
                        >
                          {mine === 'loading' ? <span className="tdp-recording-voice-spinner" aria-hidden="true" />
                            : mine === 'playing' ? <span aria-hidden="true">❚❚</span>
                            : <span aria-hidden="true">▶</span>}
                        </button>
                      );
                    })()}

                    {/* Delete Speech Act Entry */}
                    <button
                      type="button"
                      className="tdp-recording-btn-icon tdp-recording-btn-delete-act"
                      onClick={(e) => handleDeleteSpeechActCard(item.id, e)}
                      disabled={isSavingPending}
                      title="Delete this Speech Act"
                      aria-label={`Delete ${item.speaker}'s line`}
                    >
                      ×
                    </button>
                  </div>

                  {/* Editable Dialogue Line */}
                  <textarea
                    className="tdp-recording-dialogue-editable-textarea"
                    value={item.text}
                    rows={2}
                    onChange={(e) =>
                      onUpdateSpeechAct &&
                      onUpdateSpeechAct(item.id, item.speaker, e.target.value)
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      selectSpeechAct(item.id);
                    }}
                    title="Click to edit dialogue text"
                    placeholder="Type dialogue text..."
                  />

                  {hasPending && !isRecordingThis ? (
                    <div className="tdp-recording-take-controls tdp-recording-take-review">
                      <button
                        type="button"
                        className="tdp-recording-btn tdp-recording-btn-secondary tdp-recording-btn-sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePlayPlayback(item.id, 'review');
                        }}
                      >
                        {isPlayingReview ? 'Pause preview' : 'Preview'}
                      </button>
                      {isPendingRetake ? (
                        <>
                          <div className="tdp-recording-take-switch" role="group" aria-label={`Preview take for ${item.speaker}`}>
                            <button
                              type="button"
                              aria-pressed={reviewTake === 'original'}
                              className={reviewTake === 'original' ? 'tdp-take-selected' : ''}
                              disabled={reviewDisabled}
                              onClick={(e) => { e.stopPropagation(); selectReviewTake(item.id, 'original'); }}
                            >Original</button>
                            <button
                              type="button"
                              aria-pressed={reviewTake === 'retake'}
                              className={reviewTake === 'retake' ? 'tdp-take-selected' : ''}
                              disabled={reviewDisabled}
                              onClick={(e) => { e.stopPropagation(); selectReviewTake(item.id, 'retake'); }}
                            >Retake</button>
                          </div>
                          <button
                            type="button"
                            className="tdp-recording-btn tdp-recording-btn-primary tdp-recording-btn-sm"
                            onClick={(e) => { e.stopPropagation(); promoteRetake(item.id); }}
                            disabled={reviewDisabled}
                            title="Replace the draft Original with this Retake"
                          >Make Retake Original</button>
                          <button
                            type="button"
                            className="tdp-recording-btn tdp-recording-btn-secondary tdp-recording-btn-sm"
                            onClick={(e) => { e.stopPropagation(); cancelRetake(item.id); }}
                            disabled={reviewDisabled}
                          >Discard Retake</button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="tdp-recording-btn tdp-recording-btn-secondary tdp-recording-btn-sm"
                            onClick={(e) => { e.stopPropagation(); startRedo(item.id); }}
                            disabled={reviewDisabled || voiceBusy}
                          >Record Retake</button>
                          <button
                            type="button"
                            className="tdp-recording-btn tdp-recording-btn-secondary tdp-recording-btn-sm"
                            onClick={(e) => { e.stopPropagation(); cancelOriginal(item.id); }}
                            disabled={reviewDisabled}
                          >Cancel</button>
                          <button
                            type="button"
                            className="tdp-recording-btn tdp-recording-btn-primary tdp-recording-btn-sm"
                            onClick={(e) => { e.stopPropagation(); saveOriginal(item.id); }}
                            disabled={reviewDisabled}
                          >{isSavingPending ? 'Saving…' : 'Save Original'}</button>
                        </>
                      )}
                      {pendingOriginal?.replacesOriginalId && !isPendingRetake && (
                        <span className="tdp-recording-take-note">
                          Saving replaces the previously saved Original for this line.
                        </span>
                      )}
                      {actSaveStatus === 'error' && !isPendingRetake && (
                        <span className="tdp-recording-take-error" role="alert">
                          Could not save. Your draft is still available. Try again.
                        </span>
                      )}
                    </div>
                  ) : hasRecording && !isRecordingThis ? (
                    <div className="tdp-recording-take-controls">
                      <button
                        type="button"
                        className="tdp-recording-btn tdp-recording-btn-primary tdp-recording-btn-sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePlayPlayback(item.id, 'selected');
                        }}
                        disabled={isSwitchingTake}
                      >
                        {isPlayingSelected ? 'Pause' : 'Play'}
                      </button>
                      {(hasRedo || earlierOriginals.length > 0) && (
                        <div className="tdp-recording-take-switch" role="group" aria-label={`Skit take for ${item.speaker}`}>
                          <span className="tdp-recording-take-switch-label">Use in skit:</span>
                          <button
                            type="button"
                            aria-pressed={selectedTake === 'original'}
                            className={selectedTake === 'original' ? 'tdp-take-selected' : ''}
                            disabled={isSwitchingTake}
                            onClick={(e) => { e.stopPropagation(); selectTake(item.id, 'original'); }}
                          >Original</button>
                          {hasRedo && <button
                            type="button"
                            aria-pressed={selectedTake === 'retake'}
                            className={selectedTake === 'retake' ? 'tdp-take-selected' : ''}
                            disabled={isSwitchingTake}
                            onClick={(e) => { e.stopPropagation(); selectTake(item.id, 'retake'); }}
                          >Retake</button>}
                          {earlierOriginals.map((take, index) => (
                            <button
                              key={take.remoteId}
                              type="button"
                              aria-pressed={selectedTake === `archive:${take.remoteId}`}
                              className={selectedTake === `archive:${take.remoteId}` ? 'tdp-take-selected' : ''}
                              disabled={isSwitchingTake}
                              onClick={(e) => { e.stopPropagation(); selectTake(item.id, `archive:${take.remoteId}`); }}
                            >Earlier Original {index + 1}</button>
                          ))}
                        </div>
                      )}
                      {hasRedo && (
                        <button
                          type="button"
                          className="tdp-recording-btn tdp-recording-btn-secondary tdp-recording-btn-sm"
                          onClick={(e) => { e.stopPropagation(); promoteRetake(item.id); }}
                          disabled={isSwitchingTake}
                          title="Use the saved Retake as the draft Original"
                        >Make Retake Original</button>
                      )}
                      <button
                        type="button"
                        className="tdp-recording-btn tdp-recording-btn-secondary tdp-recording-btn-sm"
                        onClick={(e) => { e.stopPropagation(); startRedo(item.id); }}
                        disabled={isSwitchingTake || actSaveStatus === 'saving' || voiceBusy}
                        title="Record a new retake without changing the saved takes"
                      >Redo</button>
                      <div className="tdp-recording-take-more" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="tdp-recording-take-more-toggle"
                          aria-expanded={openMoreId === item.id}
                          aria-label={`More recording options for ${item.speaker}`}
                          onClick={() => setOpenMoreId(openMoreId === item.id ? null : item.id)}
                        >More</button>
                        {openMoreId === item.id && <div className="tdp-recording-take-more-actions">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const safeSpeaker = (item.speaker || 'speaker').toLowerCase().replace(/[^a-z0-9_-]/g, '_');
                              downloadRecording(item.id, `${safeSpeaker}-${item.id}.mp3`, 'selected');
                              setOpenMoreId(null);
                            }}
                            disabled={isDownloadingMp3}
                          >Download MP3</button>
                          <button type="button" onClick={(e) => {
                            setOpenMoreId(null);
                            handleDeleteRecordingWithConfirm(item.id, e);
                          }}>
                            Delete recording
                          </button>
                        </div>}
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* ── Right Action: Circular Button (Record / Redo / Stop) ── */}
                <div className="tdp-recording-sa-right-ctrl">
                  <button
                    type="button"
                    className={`tdp-recording-circle-action-btn ${
                      isRecordingThis ? 'tdp-recording-circle-recording' : ''
                    } ${hasRecording ? 'tdp-recording-circle-recorded' : ''}`}
                    onClick={(e) =>
                      handleCircleButtonClick(item.id, hasRecording, hasOriginalDraft, e)
                    }
                    disabled={isPendingRetake || reviewDisabled || (voiceBusy && !isRecordingThis)}
                    title={
                      isRecordingThis
                        ? 'Stop Recording'
                        : hasOriginalDraft
                        ? 'Record a Retake'
                        : isPendingRetake
                        ? 'Review this Retake before recording again'
                        : hasRecording
                        ? 'Record another take'
                        : `Start Recording for ${item.speaker}`
                    }
                    aria-label={
                      isRecordingThis
                        ? 'Stop Recording'
                        : hasOriginalDraft
                        ? `Record Retake for ${item.speaker}`
                        : hasRecording
                        ? `Record another take for ${item.speaker}`
                        : `Record dialogue for ${item.speaker}`
                    }
                  >
                    <span className="tdp-recording-circle-outer">
                      {isRecordingThis ? (
                        <span className="tdp-recording-stop-square" />
                      ) : (
                        <span className="tdp-recording-circle-inner" />
                      )}
                    </span>
                  </button>
                  <span className="tdp-recording-sa-btn-label">
                    {isRecordingThis ? 'Stop' : hasOriginalDraft ? 'Retake' : isPendingRetake ? 'Review' : hasRecording ? 'Redo' : 'Record'}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

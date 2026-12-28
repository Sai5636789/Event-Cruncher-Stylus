import { useState, useRef, useEffect, useCallback } from 'react';
import { convertBlobToMp3 } from '../services/mp3Converter';
import { getScriptId, recordingData } from '../services/recordingData';
import {
  saveRecording,
  replaceOriginal,
  loadRecordingsMeta,
  fetchRecordingAudioUrl,
  deleteRemoteRecording,
  selectSavedTake,
  getEcsUserId,
} from '../services/recordingApi';
import { takeVault, takeKey } from '../services/takeVault';
import { getRecordingContext } from '../services/recordingTab';
import { LOGIN_RESTORED_EVENT, getWorkspaceSession } from '../services/workspaceSession';

const plural = (n, one, many) => (n === 1 ? one : many);

function removeActEntry(entries, actId) {
  const next = { ...entries };
  delete next[actId];
  return next;
}

function chosenRecording(actId, selection, recordings, redos, archivedTakes) {
  if (selection === 'retake' && redos[actId]) return { version: 'redo', record: redos[actId] };
  if (selection && selection.indexOf('archive:') === 0) {
    const archived = (archivedTakes[actId] || []).find(
      (rec) => String(rec.remoteId) === selection.slice(8)
    );
    if (archived) return { version: selection, record: archived };
  }
  return { version: 'original', record: recordings[actId] };
}

/**
 * Shared Recording & Playback Controller
 *
 * One recorder serves Speech Acts and Recording Devices. Original and Retake
 * remain separate saved slots; stopped recordings are local previews until saved.
 * Playback, downloads, and the full script use the persisted selected slot.
 */
export default function useSharedRecordingController(initialSelectedActId = null) {
  const [selectedSpeechActId, setSelectedSpeechActId] = useState(initialSelectedActId);
  const [activeRecordingActId, setActiveRecordingActId] = useState(null);
  const [activeRecordingType, setActiveRecordingType] = useState('active'); // 'active' | 'redo'
  const [recordingStatus, setRecordingStatus] = useState('idle');
  // 'idle' | 'requesting' | 'recording' | 'paused' | 'stopped' | 'error'
  const [recordingDuration, setRecordingDuration] = useState(0);

  // Centralized Playback State
  const [activePlayingActId, setActivePlayingActId] = useState(null);
  const [activePlayingVersion, setActivePlayingVersion] = useState(null); // 'original' | 'redo' | 'preview-original' | 'preview-retake' | null
  const [playbackStatus, setPlaybackStatus] = useState('idle');
  // 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error'
  const [outputType, setOutputType] = useState('unknown');
  // 'headphones' | 'speakers' | 'unknown'

  // Original and saved Retake slots are kept separately for each Speech Act.
  const [recordings, setRecordings] = useState({});
  const [redos, setRedos] = useState({});
  const [archivedTakes, setArchivedTakes] = useState({});
  const [pendingOriginals, setPendingOriginals] = useState({});
  const [pendingRetakes, setPendingRetakes] = useState({});
  const [reviewSelections, setReviewSelections] = useState({});
  const [selectedTakes, setSelectedTakes] = useState({});
  const [selectionStatus, setSelectionStatus] = useState({});

  // Backend save status per speech act: 'idle' | 'saving' | 'saved' | 'error'
  const [saveStatus, setSaveStatus] = useState({});

  // Full-Script Sequential Playback State
  const [fullScriptStatus, setFullScriptStatus] = useState('idle'); // 'idle' | 'playing' | 'paused'
  const [fullScriptActId, setFullScriptActId] = useState(null);
  const [fullScriptProgress, setFullScriptProgress] = useState({ current: 0, total: 0 });

  const [micError, setMicError] = useState(null);
  const [warningMessage, setWarningMessage] = useState(null);
  const [isDownloadingMp3, setIsDownloadingMp3] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);

  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioChunksRef = useRef([]);
  const timerRef = useRef(null);
  const audioPlayerRef = useRef(null);
  const playbackRequestRef = useRef(0);
  const fullScriptRequestRef = useRef(0);
  const currentRecordingActIdRef = useRef(null);
  const originalSavesRef = useRef(new Set());
  const isRecordingRedoRef = useRef(false);
  const currentDurationRef = useRef(0);

  // Full script playback queue management
  const fullScriptListRef = useRef([]);
  const fullScriptIndexRef = useRef(0);

  // Always-current mirror of recordings and redos used in unmount cleanup
  const recordingsRef = useRef(recordings);
  const redosRef = useRef(redos);
  const archivedTakesRef = useRef(archivedTakes);
  const pendingOriginalsRef = useRef(pendingOriginals);
  const pendingRetakesRef = useRef(pendingRetakes);
  useEffect(() => {
    recordingsRef.current = recordings;
    redosRef.current = redos;
    archivedTakesRef.current = archivedTakes;
    pendingOriginalsRef.current = pendingOriginals;
    pendingRetakesRef.current = pendingRetakes;
  });

  // On mount: restore saved recordings & pending redos from ECS backend
  useEffect(() => {
    let cancelled = false;
    const scriptId = getScriptId();
    loadRecordingsMeta(scriptId)
      .then((items) => {
        if (cancelled || !items || !items.length) return;
        const loadedRecordings = {};
        const loadedRedos = {};
        const loadedArchives = {};
        const statusMap = {};
        const selectionMap = {};

        items.forEach((item) => {
          const recEntry = {
            audioUrl: null, // loaded lazily on demand
            blob: null,
            duration: item.durationMs ? Math.round(item.durationMs / 1000) : 0,
            mimeType: item.mimeType || 'audio/webm',
            remoteId: item.id,
            savedToBackend: true,
          };

          if (item.recordingType === 'redo') {
            loadedRedos[item.speechActId] = recEntry;
          } else if ((item.recordingType || '').indexOf('archive_') === 0) {
            if (!loadedArchives[item.speechActId]) loadedArchives[item.speechActId] = [];
            loadedArchives[item.speechActId].push(recEntry);
          } else {
            loadedRecordings[item.speechActId] = recEntry;
            statusMap[item.speechActId] = 'saved';
            selectionMap[item.speechActId] = item.selectedTake === 'retake' ? 'retake' : 'original';
          }
        });

        items.forEach((item) => {
          if (item.recordingType !== 'active' || !item.selectedRecordingId) return;
          const archive = (loadedArchives[item.speechActId] || []).find(
            (rec) => rec.remoteId === item.selectedRecordingId
          );
          if (archive) selectionMap[item.speechActId] = `archive:${archive.remoteId}`;
        });

        setRecordings((prev) => ({ ...loadedRecordings, ...prev }));
        setRedos((prev) => ({ ...loadedRedos, ...prev }));
        setArchivedTakes((prev) => ({ ...loadedArchives, ...prev }));
        setSaveStatus((prev) => ({ ...statusMap, ...prev }));
        setSelectedTakes((prev) => ({ ...selectionMap, ...prev }));
      })
      .catch((err) => {
        console.warn('[TDP] Could not restore saved recordings:', err.message);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Takes recorded but not yet saved to the server are kept on this computer (services/takeVault.js), so a reload,
  // an expired login or a dropped connection cannot lose them. The vault mirrors the pending takes below.
  const vaultedRef = useRef(new Map()); // key -> { blob, parts }
  const [vaultReady, setVaultReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const userId = getEcsUserId();
    const contextId = getRecordingContext();
    const scriptId = getScriptId();
    if (userId == null || !contextId) { setVaultReady(true); return undefined; }
    takeVault.list({ userId, contextId, scriptId })
      .then((rows) => {
        if (cancelled) return;
        const acts = new Set((recordingData.getState().speechActs || []).map((act) => act.id));
        const originals = {};
        const retakes = {};
        rows.forEach((row) => {
          if (!acts.has(row.actId)) return; // the line was removed from the script; the entry expires on its own
          const target = row.slot === 'retake' ? retakes : originals;
          if (target[row.actId]) return; // newest first
          target[row.actId] = {
            audioUrl: URL.createObjectURL(row.blob), blob: row.blob, duration: row.duration, mimeType: row.mimeType, restored: true,
            ...(row.replacesOriginalId ? { replacesOriginalId: row.replacesOriginalId, replacesRetakeId: row.replacesRetakeId || undefined } : {}),
          };
          const parts = { userId, contextId, scriptId, actId: row.actId, slot: row.slot };
          vaultedRef.current.set(takeKey(parts), { blob: row.blob, parts });
        });
        const count = Object.keys(originals).length + Object.keys(retakes).length;
        if (!count) return;
        // Anything recorded in this page already wins over an older copy.
        setPendingOriginals((prev) => ({ ...originals, ...prev }));
        setPendingRetakes((prev) => ({ ...retakes, ...prev }));
        setReviewSelections((prev) => {
          const next = { ...prev };
          Object.keys(originals).forEach((id) => { if (!next[id]) next[id] = 'original'; });
          Object.keys(retakes).forEach((id) => { if (!next[id]) next[id] = 'retake'; });
          return next;
        });
        setSaveStatus((prev) => {
          const next = { ...prev };
          Object.keys(originals).forEach((id) => { if (next[id] !== 'saving') next[id] = 'idle'; });
          return next;
        });
        setWarningMessage(`${count} ${plural(count, 'recording', 'recordings')} from earlier ${plural(count, 'was', 'were')} not saved yet and ${plural(count, 'has', 'have')} been kept. Listen, then press Save.`);
      })
      .catch((err) => console.warn('[TDP] Could not read unsaved takes:', err.message))
      .finally(() => { if (!cancelled) setVaultReady(true); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!vaultReady) return;
    const userId = getEcsUserId();
    const contextId = getRecordingContext();
    const scriptId = getScriptId();
    if (userId == null || !contextId) return;
    const wanted = new Map();
    const collect = (entries, slot) => Object.keys(entries).forEach((actId) => {
      const take = entries[actId];
      // A promoted saved Retake has no local audio: it is already on the server.
      if (!take || typeof Blob === 'undefined' || !(take.blob instanceof Blob)) return;
      const parts = { userId, contextId, scriptId, actId, slot };
      wanted.set(takeKey(parts), { parts, take });
    });
    collect(pendingOriginals, 'original');
    collect(pendingRetakes, 'retake');
    const known = vaultedRef.current;
    wanted.forEach(({ parts, take }, key) => {
      const previous = known.get(key);
      if (previous && previous.blob === take.blob && previous.replaces === take.replacesOriginalId) return;
      known.set(key, { blob: take.blob, parts, replaces: take.replacesOriginalId });
      takeVault.put({ ...parts, blob: take.blob, duration: take.duration, mimeType: take.mimeType,
        replacesOriginalId: take.replacesOriginalId, replacesRetakeId: take.replacesRetakeId })
        .catch((err) => console.warn('[TDP] Could not keep an unsaved take on this computer:', err.message));
    });
    Array.from(known.keys()).forEach((key) => {
      if (wanted.has(key)) return;
      const { parts } = known.get(key);
      known.delete(key);
      takeVault.remove(parts).catch(() => {});
    });
  }, [pendingOriginals, pendingRetakes, vaultReady]);

  // Detect output device type ('headphones' | 'speakers' | 'unknown')
  const detectOutputType = useCallback(async () => {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        return 'unknown';
      }
      const devices = await navigator.mediaDevices.enumerateDevices();
      const audioOutputs = devices.filter((d) => d.kind === 'audiooutput');

      if (audioOutputs.length === 0 || audioOutputs.every((d) => !d.label)) {
        return 'unknown';
      }

      const activeSinkId = audioPlayerRef.current && audioPlayerRef.current.sinkId;
      let targetDevice = null;
      if (
        activeSinkId &&
        typeof activeSinkId === 'string' &&
        activeSinkId !== 'default' &&
        activeSinkId !== ''
      ) {
        targetDevice = audioOutputs.find((d) => d.deviceId === activeSinkId);
      } else {
        targetDevice = audioOutputs.find((d) => d.deviceId === 'default');
      }

      if (targetDevice && targetDevice.label) {
        const label = targetDevice.label.toLowerCase();
        if (
          label.includes('headphone') ||
          label.includes('headset') ||
          label.includes('airpod') ||
          label.includes('earbud') ||
          label.includes('earphone') ||
          label.includes('buds')
        ) {
          return 'headphones';
        }
        if (
          label.includes('speaker') ||
          label.includes('lautsprecher') ||
          label.includes('internal') ||
          label.includes('built-in')
        ) {
          return 'speakers';
        }
      }
      return 'unknown';
    } catch (e) {
      return 'unknown';
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const update = async () => {
      const type = await detectOutputType();
      if (mounted) setOutputType(type);
    };

    update();

    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', update);
      return () => {
        mounted = false;
        navigator.mediaDevices.removeEventListener('devicechange', update);
      };
    }
    return () => {
      mounted = false;
    };
  }, [detectOutputType]);

  const formatDuration = (seconds) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const cleanupStream = useCallback(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // Cleanup all audio resources on actual component unmount ONLY
  useEffect(() => {
    return () => {
      stopTimer();
      cleanupStream();
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
      }
      Object.values(recordingsRef.current).forEach((rec) => {
        if (rec && rec.audioUrl) {
          try {
            URL.revokeObjectURL(rec.audioUrl);
          } catch (e) {}
        }
      });
      Object.values(redosRef.current).forEach((rec) => {
        if (rec && rec.audioUrl) {
          try {
            URL.revokeObjectURL(rec.audioUrl);
          } catch (e) {}
        }
      });
      Object.values(archivedTakesRef.current).forEach((takes) => {
        takes.forEach((rec) => {
          if (rec && rec.audioUrl) {
            try { URL.revokeObjectURL(rec.audioUrl); } catch (e) {}
          }
        });
      });
      Object.values(pendingOriginalsRef.current).forEach((rec) => {
        if (rec && rec.audioUrl) {
          try { URL.revokeObjectURL(rec.audioUrl); } catch (e) {}
        }
      });
      Object.values(pendingRetakesRef.current).forEach((rec) => {
        if (rec && rec.audioUrl) {
          try { URL.revokeObjectURL(rec.audioUrl); } catch (e) {}
        }
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanupStream, stopTimer]);

  const getSupportedMimeType = () => {
    const types = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
      'audio/mp4',
      'audio/aac',
    ];
    for (let i = 0; i < types.length; i++) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(types[i])) {
        return types[i];
      }
    }
    return '';
  };

  const selectSpeechAct = useCallback((actId) => {
    if (actId) {
      setSelectedSpeechActId(actId);
    }
  }, []);

  /**
   * Internal recording starter.
   * isRedo: if true, this session records a candidate redo without overwriting original.
   */
  const initiateRecording = useCallback(
    async (actId, isRedo = false) => {
      const targetActId = actId || selectedSpeechActId;
      if (!targetActId) {
        setWarningMessage('Please select a speaker before recording.');
        setTimeout(() => setWarningMessage(null), 3000);
        return;
      }
      if (originalSavesRef.current.has(targetActId) || recordingStatus === 'requesting') return;

      if ((pendingOriginals[targetActId] && !isRedo) ||
          (pendingRetakes[targetActId] && !isRedo)) {
        setWarningMessage('Review or cancel this take before recording again.');
        return;
      }

      if (activeRecordingActId && activeRecordingActId !== targetActId) {
        setWarningMessage(
          'A recording session is currently active. Please stop the current recording first.'
        );
        setTimeout(() => setWarningMessage(null), 3500);
        return;
      }

      // If already recording this act, clicking stops it
      if (activeRecordingActId === targetActId && recordingStatus === 'recording') {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
          mediaRecorderRef.current.stop();
        }
        return;
      }

      setSelectedSpeechActId(targetActId);

      // Stop any active playback
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
        setActivePlayingActId(null);
        setActivePlayingVersion(null);
        setPlaybackStatus('idle');
      }

      setMicError(null);
      setWarningMessage(null);
      setRecordingStatus('requesting');
      setActiveRecordingType(isRedo ? 'redo' : 'active');
      isRecordingRedoRef.current = isRedo;
      audioChunksRef.current = [];
      currentRecordingActIdRef.current = targetActId;
      currentDurationRef.current = 0;
      setRecordingDuration(0);

      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          setMicError('Audio recording is not supported in this browser.');
          setRecordingStatus('error');
          return;
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });

        mediaStreamRef.current = stream;

        const mimeType = getSupportedMimeType();
        const options = mimeType ? { mimeType } : undefined;
        const recorder = new MediaRecorder(stream, options);
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            audioChunksRef.current.push(event.data);
          }
        };

        recorder.onstop = () => {
          const mime = mimeType || 'audio/webm';
          const blob = new Blob(audioChunksRef.current, { type: mime });
          const url = URL.createObjectURL(blob);
          const finalActId = currentRecordingActIdRef.current;
          const finalDuration = currentDurationRef.current;
          const wasRedo = isRecordingRedoRef.current;

          if (finalActId) {
            if (wasRedo) {
              // A stopped retake is only a local preview. Saved takes are untouched.
              setPendingRetakes((prev) => {
                if (prev[finalActId] && prev[finalActId].audioUrl) {
                  try {
                    URL.revokeObjectURL(prev[finalActId].audioUrl);
                  } catch (e) {}
                }
                return {
                  ...prev,
                  [finalActId]: {
                    audioUrl: url,
                    blob,
                    duration: finalDuration,
                    mimeType: mime,
                  },
                };
              });
              setReviewSelections((prev) => ({
                ...prev,
                [finalActId]: 'retake',
              }));
            } else {
              // The first take is also reviewed before it becomes Original.
              setPendingOriginals((prev) => {
                if (prev[finalActId] && prev[finalActId].audioUrl) {
                  try {
                    URL.revokeObjectURL(prev[finalActId].audioUrl);
                  } catch (e) {}
                }
                return {
                  ...prev,
                  [finalActId]: {
                    audioUrl: url,
                    blob,
                    duration: finalDuration,
                    mimeType: mime,
                  },
                };
              });
              setSaveStatus((prev) => ({ ...prev, [finalActId]: 'idle' }));
              setReviewSelections((prev) => ({ ...prev, [finalActId]: 'original' }));
            }
          }

          cleanupStream();
          stopTimer();
          setRecordingStatus('stopped');
          setActiveRecordingActId(null);
          isRecordingRedoRef.current = false;
          currentRecordingActIdRef.current = null;
        };

        recorder.start(100);
        setActiveRecordingActId(targetActId);
        setRecordingStatus('recording');

        timerRef.current = setInterval(() => {
          currentDurationRef.current += 1;
          setRecordingDuration((prev) => prev + 1);
        }, 1000);
      } catch (err) {
        console.error('Microphone recording error:', err);
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
          setMicError('Microphone permission was denied. Please allow microphone access.');
        } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
          setMicError('No microphone found on this device.');
        } else {
          setMicError(`Recording failed: ${err.message || 'Unknown error'}`);
        }
        cleanupStream();
        setRecordingStatus('error');
        setActiveRecordingActId(null);
        isRecordingRedoRef.current = false;
        currentRecordingActIdRef.current = null;
      }
    },
    [activeRecordingActId, recordingStatus, selectedSpeechActId, pendingOriginals, pendingRetakes, cleanupStream, stopTimer]
  );

  /**
   * Start recording active original audio.
   */
  const startRecording = useCallback(
    (actId) => {
      return initiateRecording(actId, false);
    },
    [initiateRecording]
  );

  /**
   * Start recording a potential redo candidate without overwriting original.
   */
  const startRedo = useCallback(
    (actId) => {
      return initiateRecording(actId, true);
    },
    [initiateRecording]
  );

  const pauseRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      try {
        mediaRecorderRef.current.pause();
        stopTimer();
        setRecordingStatus('paused');
      } catch (err) {
        console.error('Error pausing recorder:', err);
      }
    }
  }, [stopTimer]);

  const resumeRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'paused') {
      try {
        mediaRecorderRef.current.resume();
        setRecordingStatus('recording');
        timerRef.current = setInterval(() => {
          currentDurationRef.current += 1;
          setRecordingDuration((prev) => prev + 1);
        }, 1000);
      } catch (err) {
        console.error('Error resuming recorder:', err);
      }
    }
  }, []);

  const stopRecording = useCallback(() => {
    if (
      mediaRecorderRef.current &&
      (mediaRecorderRef.current.state === 'recording' ||
        mediaRecorderRef.current.state === 'paused')
    ) {
      try {
        mediaRecorderRef.current.stop();
      } catch (err) {
        console.error('Error stopping recorder:', err);
        cleanupStream();
        stopTimer();
        setRecordingStatus('idle');
        setActiveRecordingActId(null);
        isRecordingRedoRef.current = false;
        currentRecordingActIdRef.current = null;
      }
    }
  }, [cleanupStream, stopTimer]);

  /**
   * Playback function: plays the selected saved take or a local preview.
   * Only one audio plays at any time.
   */
  const togglePlayPlayback = useCallback(
    async (actId, version = 'selected') => {
      const targetActId = actId || selectedSpeechActId;
      if (!targetActId) return;

      let resolvedVersion = version;
      let rec;
      if (version === 'review') {
        const choice = reviewSelections[targetActId] || 'original';
        if (choice === 'retake' && pendingRetakes[targetActId]) {
          resolvedVersion = 'preview-retake';
          rec = pendingRetakes[targetActId];
        } else if (choice === 'original' && pendingOriginals[targetActId]) {
          resolvedVersion = 'preview-original';
          rec = pendingOriginals[targetActId];
        } else {
          const chosen = chosenRecording(targetActId, choice, recordings, redos, archivedTakes);
          resolvedVersion = chosen.version;
          rec = chosen.record;
        }
      } else if (version === 'selected') {
        const chosen = chosenRecording(targetActId, selectedTakes[targetActId], recordings, redos, archivedTakes);
        resolvedVersion = chosen.version;
        rec = chosen.record;
      } else if (version.indexOf('archive:') === 0) {
        const chosen = chosenRecording(targetActId, version, recordings, redos, archivedTakes);
        resolvedVersion = chosen.version;
        rec = chosen.record;
      } else {
        const dataSource = version === 'preview-retake' ? pendingRetakes
          : version === 'preview-original' ? pendingOriginals
          : version === 'redo' ? redos : recordings;
        rec = dataSource[targetActId];
      }
      if (!rec) return;

      setSelectedSpeechActId(targetActId);

      // If currently playing target act AND same version, toggle pause
      if (
        activePlayingActId === targetActId &&
        activePlayingVersion === resolvedVersion &&
        playbackStatus === 'playing'
      ) {
        if (audioPlayerRef.current) {
          audioPlayerRef.current.pause();
        }
        setPlaybackStatus('paused');
        return;
      }

      // If paused on target act AND same version, resume
      if (
        activePlayingActId === targetActId &&
        activePlayingVersion === resolvedVersion &&
        playbackStatus === 'paused' &&
        audioPlayerRef.current
      ) {
        audioPlayerRef.current.play().catch((e) => console.warn(e));
        setPlaybackStatus('playing');
        return;
      }

      // Stop any previous audio player completely
      const requestId = ++playbackRequestRef.current;
      ++fullScriptRequestRef.current;
      setFullScriptStatus('idle');
      setFullScriptActId(null);
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
      }

      try {
        setPlaybackStatus('loading');

        // Lazy-load audio URL from backend if only remoteId is present
        let audioUrl = rec.audioUrl;
        if (!audioUrl && rec.remoteId) {
          try {
            audioUrl = await fetchRecordingAudioUrl(rec.remoteId, rec.mimeType);
            if (requestId !== playbackRequestRef.current) {
              URL.revokeObjectURL(audioUrl);
              return;
            }
            if (resolvedVersion === 'redo') {
              setRedos((prev) => {
                if (!prev[targetActId]) return prev;
                return { ...prev, [targetActId]: { ...prev[targetActId], audioUrl } };
              });
            } else if (resolvedVersion.indexOf('archive:') === 0) {
              setArchivedTakes((prev) => ({ ...prev, [targetActId]:
                (prev[targetActId] || []).map((take) => take.remoteId === rec.remoteId
                  ? { ...take, audioUrl } : take),
              }));
            } else if (resolvedVersion === 'preview-original') {
              setPendingOriginals((prev) => ({ ...prev, [targetActId]: { ...rec, audioUrl } }));
            } else if (resolvedVersion === 'original') {
              setRecordings((prev) => {
                if (!prev[targetActId]) return prev;
                return { ...prev, [targetActId]: { ...prev[targetActId], audioUrl } };
              });
            }
          } catch (fetchErr) {
            console.warn('[TDP] Could not fetch remote audio:', fetchErr.message);
            setPlaybackStatus('error');
            return;
          }
        }

        if (!audioUrl) {
          setPlaybackStatus('idle');
          return;
        }

        const type = await detectOutputType();
        if (requestId !== playbackRequestRef.current) return;
        setOutputType(type);

        const audio = new Audio(audioUrl);
        audioPlayerRef.current = audio;
        setActivePlayingActId(targetActId);
        setActivePlayingVersion(resolvedVersion);
        setPlaybackStatus('playing');

        audio.onended = () => {
          setActivePlayingActId(null);
          setActivePlayingVersion(null);
          setPlaybackStatus('ended');
          audioPlayerRef.current = null;
        };

        audio.onerror = () => {
          setActivePlayingActId(null);
          setActivePlayingVersion(null);
          setPlaybackStatus('error');
          audioPlayerRef.current = null;
        };

        audio.play().catch((err) => {
          console.warn('Playback error:', err);
          setActivePlayingActId(null);
          setActivePlayingVersion(null);
          setPlaybackStatus('error');
          audioPlayerRef.current = null;
        });
      } catch (err) {
        console.warn('Could not initialize audio element:', err);
        setActivePlayingActId(null);
        setActivePlayingVersion(null);
        setPlaybackStatus('error');
        audioPlayerRef.current = null;
      }
    },
    [selectedSpeechActId, recordings, redos, archivedTakes, pendingOriginals, pendingRetakes, reviewSelections, selectedTakes, activePlayingActId, activePlayingVersion, playbackStatus, detectOutputType]
  );

  const pausePlayback = useCallback(() => {
    if (audioPlayerRef.current && playbackStatus === 'playing') {
      audioPlayerRef.current.pause();
      setPlaybackStatus('paused');
    }
  }, [playbackStatus]);

  const stopPlaybackForTakeChange = useCallback(() => {
    ++playbackRequestRef.current;
    ++fullScriptRequestRef.current;
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      audioPlayerRef.current = null;
    }
    setActivePlayingActId(null);
    setActivePlayingVersion(null);
    setPlaybackStatus('idle');
    setFullScriptStatus('idle');
    setFullScriptActId(null);
  }, []);

  const selectReviewTake = useCallback((actId, take) => {
    if (take !== 'original' && (take !== 'retake' || !pendingRetakes[actId])) return;
    stopPlaybackForTakeChange();
    setReviewSelections((prev) => ({ ...prev, [actId]: take }));
  }, [pendingRetakes, stopPlaybackForTakeChange]);

  const cancelOriginal = useCallback((actId) => {
    if (originalSavesRef.current.has(actId)) return;
    stopPlaybackForTakeChange();
    const draft = pendingOriginals[actId];
    if (draft?.audioUrl) URL.revokeObjectURL(draft.audioUrl);
    setPendingOriginals((prev) => removeActEntry(prev, actId));
    setSaveStatus((prev) => ({ ...prev, [actId]: draft?.replacesOriginalId ? 'saved' : 'idle' }));
  }, [pendingOriginals, stopPlaybackForTakeChange]);

  const cancelRetake = useCallback((actId) => {
    if (originalSavesRef.current.has(actId)) return;
    stopPlaybackForTakeChange();
    const draft = pendingRetakes[actId];
    if (draft?.audioUrl) URL.revokeObjectURL(draft.audioUrl);
    setPendingRetakes((prev) => removeActEntry(prev, actId));
    setReviewSelections((prev) => ({ ...prev, [actId]: 'original' }));
  }, [pendingRetakes, stopPlaybackForTakeChange]);

  const saveOriginal = useCallback(async (actId) => {
    const draft = pendingOriginals[actId];
    if (!draft || pendingRetakes[actId] || currentRecordingActIdRef.current === actId ||
        originalSavesRef.current.has(actId)) return;

    originalSavesRef.current.add(actId);
    setSaveStatus((prev) => ({ ...prev, [actId]: 'saving' }));
    try {
      const acts = recordingData.getState().speechActs || [];
      const index = acts.findIndex((act) => act.id === actId);
      const act = acts[index] || {};
      const fields = {
        scriptId: getScriptId(), speechActId: actId, audioBlob: draft.blob,
        speaker: act.speaker, utteranceText: act.text,
        utteranceOrder: index < 0 ? 0 : index, durationMs: draft.duration * 1000,
      };
      const result = draft.replacesOriginalId
        ? await replaceOriginal({
          ...fields,
          originalId: draft.replacesOriginalId,
          retakeId: draft.replacesRetakeId,
        })
        : await saveRecording({ ...fields, createOnly: true });
      stopPlaybackForTakeChange();
      if (draft.replacesOriginalId) {
        [recordingsRef.current[actId], redosRef.current[actId]].forEach((take) => {
          if (take?.audioUrl) URL.revokeObjectURL(take.audioUrl);
        });
      }
      setRecordings((prev) => ({ ...prev, [actId]: {
        duration: draft.duration,
        mimeType: draft.mimeType,
        blob: draft.blob,
        audioUrl: pendingOriginalsRef.current[actId]?.audioUrl || draft.audioUrl,
        remoteId: result.id,
        savedToBackend: true,
      } }));
      setRedos((prev) => removeActEntry(prev, actId));
      setSelectedTakes((prev) => ({ ...prev, [actId]: 'original' }));
      setPendingOriginals((prev) => removeActEntry(prev, actId));
      setReviewSelections((prev) => removeActEntry(prev, actId));
      setSaveStatus((prev) => ({ ...prev, [actId]: 'saved' }));
    } catch (error) {
      console.warn('[TDP] Could not save Original:', error.message);
      setSaveStatus((prev) => ({ ...prev, [actId]: 'error' }));
      // The take stays pending (and on this computer) until a save succeeds.
      setWarningMessage(error.code === 'LOGIN_EXPIRED' || getWorkspaceSession().loginExpired
        ? 'Your login has expired. This recording is kept on this computer and is saved as soon as you sign in again.'
        : 'This recording is not saved yet. It is kept on this computer; press Save to try again.');
    } finally {
      originalSavesRef.current.delete(actId);
    }
  }, [pendingOriginals, pendingRetakes, stopPlaybackForTakeChange]);

  // After signing in again (or when the connection returns), takes whose save failed are sent again.
  const saveOriginalRef = useRef(saveOriginal);
  const saveStatusRef = useRef(saveStatus);
  saveOriginalRef.current = saveOriginal;
  saveStatusRef.current = saveStatus;
  useEffect(() => {
    const retry = () => {
      Object.keys(pendingOriginalsRef.current).forEach((actId) => {
        if (saveStatusRef.current[actId] === 'error') saveOriginalRef.current(actId);
      });
    };
    window.addEventListener(LOGIN_RESTORED_EVENT, retry);
    window.addEventListener('online', retry);
    return () => {
      window.removeEventListener(LOGIN_RESTORED_EVENT, retry);
      window.removeEventListener('online', retry);
    };
  }, []);

  const selectTake = useCallback(async (actId, take) => {
    const targetActId = actId || selectedSpeechActId;
    const isArchive = take && take.indexOf('archive:') === 0;
    const archived = isArchive && (archivedTakes[targetActId] || []).find(
      (rec) => `archive:${rec.remoteId}` === take
    );
    if (!targetActId || (!['original', 'retake'].includes(take) && !archived) ||
        (take === 'retake' && !redos[targetActId]) ||
        selectionStatus[targetActId] === 'saving') return;
    stopPlaybackForTakeChange();
    if ((selectedTakes[targetActId] || 'original') === take) return;
    setSelectionStatus((prev) => ({ ...prev, [targetActId]: 'saving' }));
    try {
      await selectSavedTake({ scriptId: getScriptId(), speechActId: targetActId,
        selectedTake: isArchive ? 'archive' : take,
        recordingId: archived ? archived.remoteId : null });
      setSelectedTakes((prev) => ({ ...prev, [targetActId]: take }));
      setSelectionStatus((prev) => ({ ...prev, [targetActId]: 'idle' }));
    } catch (error) {
      console.warn('[TDP] Could not select take:', error.message);
      setSelectionStatus((prev) => ({ ...prev, [targetActId]: 'error' }));
      setWarningMessage('Could not switch takes. Your previous selection is still in use.');
    }
  }, [selectedSpeechActId, redos, archivedTakes, selectionStatus, selectedTakes, stopPlaybackForTakeChange]);

  const promoteRetake = useCallback((actId) => {
    const originalDraft = pendingOriginals[actId];
    const retakeDraft = pendingRetakes[actId];
    const savedRetake = redos[actId];
    if (originalSavesRef.current.has(actId) || selectionStatus[actId] === 'saving' ||
        currentRecordingActIdRef.current === actId ||
        (!retakeDraft && (originalDraft || !savedRetake?.remoteId)) ||
        (!originalDraft && !recordings[actId]?.remoteId)) return;

    stopPlaybackForTakeChange();
    if (originalDraft?.audioUrl) URL.revokeObjectURL(originalDraft.audioUrl);
    const nextOriginal = retakeDraft || { ...savedRetake, audioUrl: null, blob: null };
    setPendingOriginals((prev) => ({ ...prev, [actId]: {
      ...nextOriginal,
      replacesOriginalId: originalDraft ? originalDraft.replacesOriginalId : recordings[actId].remoteId,
      replacesRetakeId: originalDraft ? originalDraft.replacesRetakeId : savedRetake?.remoteId,
    } }));
    setPendingRetakes((prev) => removeActEntry(prev, actId));
    setReviewSelections((prev) => ({ ...prev, [actId]: 'original' }));
    setSaveStatus((prev) => ({ ...prev, [actId]: 'idle' }));
  }, [pendingOriginals, pendingRetakes, recordings, redos, selectionStatus, stopPlaybackForTakeChange]);

  /**
   * Delete active recording for a Speech Act.
   */
  const deleteRecording = useCallback(
    (actId) => {
      const targetActId = actId || selectedSpeechActId;
      if (!targetActId || originalSavesRef.current.has(targetActId)) return;

      if (activePlayingActId === targetActId && audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
        setActivePlayingActId(null);
        setActivePlayingVersion(null);
        setPlaybackStatus('idle');
      }

      setRecordings((prev) => {
        const existing = prev[targetActId];
        if (existing) {
          if (existing.audioUrl) {
            try {
              URL.revokeObjectURL(existing.audioUrl);
            } catch (e) {}
          }
          if (existing.remoteId) {
            deleteRemoteRecording(existing.remoteId).catch((e) => {
              console.warn('[TDP] Could not delete remote recording:', e.message);
            });
          }
        }
        const updated = { ...prev };
        delete updated[targetActId];
        return updated;
      });

      const savedRetake = redos[targetActId];
      if (savedRetake) {
        if (savedRetake.audioUrl) URL.revokeObjectURL(savedRetake.audioUrl);
        if (savedRetake.remoteId) deleteRemoteRecording(savedRetake.remoteId).catch((e) => {
          console.warn('[TDP] Could not delete retake:', e.message);
        });
      }
      setRedos((prev) => {
        const next = { ...prev };
        delete next[targetActId];
        return next;
      });
      (archivedTakes[targetActId] || []).forEach((take) => {
        if (take.audioUrl) URL.revokeObjectURL(take.audioUrl);
        if (take.remoteId) deleteRemoteRecording(take.remoteId).catch((e) => {
          console.warn('[TDP] Could not delete earlier Original:', e.message);
        });
      });
      setArchivedTakes((prev) => {
        const next = { ...prev };
        delete next[targetActId];
        return next;
      });
      const pending = pendingRetakes[targetActId];
      if (pending && pending.audioUrl) URL.revokeObjectURL(pending.audioUrl);
      setPendingRetakes((prev) => {
        const next = { ...prev };
        delete next[targetActId];
        return next;
      });
      const pendingOriginal = pendingOriginals[targetActId];
      if (pendingOriginal && pendingOriginal.audioUrl) URL.revokeObjectURL(pendingOriginal.audioUrl);
      setPendingOriginals((prev) => {
        const next = { ...prev };
        delete next[targetActId];
        return next;
      });
      setSelectedTakes((prev) => {
        const next = { ...prev };
        delete next[targetActId];
        return next;
      });
      setReviewSelections((prev) => {
        const next = { ...prev };
        delete next[targetActId];
        return next;
      });

      setSaveStatus((prev) => {
        const next = { ...prev };
        delete next[targetActId];
        return next;
      });
    },
    [selectedSpeechActId, activePlayingActId, redos, archivedTakes, pendingOriginals, pendingRetakes]
  );

  /**
   * FULL SCRIPT SEQUENTIAL PLAYBACK
   * Plays ONLY the active recordings of each utterance in order.
   * Strictly ignores unselected redo candidates.
   */
  const stopFullScript = useCallback(() => {
    ++fullScriptRequestRef.current;
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      audioPlayerRef.current = null;
    }
    setFullScriptStatus('idle');
    setFullScriptActId(null);
    setActivePlayingActId(null);
    setActivePlayingVersion(null);
    setPlaybackStatus('idle');
  }, []);

  const playFullScriptItem = useCallback(
    async (index, list) => {
      const requestId = fullScriptRequestRef.current;
      if (!list || index >= list.length) {
        stopFullScript();
        return;
      }

      fullScriptIndexRef.current = index;
      const item = list[index];
      setFullScriptActId(item.id);
      setSelectedSpeechActId(item.id);
      setActivePlayingActId(item.id);
      setActivePlayingVersion(item.takeVersion);
      setFullScriptProgress({ current: index + 1, total: list.length });

      try {
        let audioUrl = item.audioUrl;
        if (!audioUrl && item.remoteId) {
          audioUrl = await fetchRecordingAudioUrl(item.remoteId, item.mimeType);
          if (requestId !== fullScriptRequestRef.current) {
            URL.revokeObjectURL(audioUrl);
            return;
          }
        }

        if (!audioUrl) {
          // If this audio URL couldn't be loaded, skip to next
          playFullScriptItem(index + 1, list);
          return;
        }

        const audio = new Audio(audioUrl);
        audioPlayerRef.current = audio;
        setPlaybackStatus('playing');

        audio.onended = () => {
          if (requestId === fullScriptRequestRef.current) playFullScriptItem(index + 1, list);
        };

        audio.onerror = () => {
          console.warn('[TDP FullScript] audio error on item:', item.id);
          if (requestId === fullScriptRequestRef.current) playFullScriptItem(index + 1, list);
        };

        await audio.play();
      } catch (err) {
        console.warn('[TDP FullScript] playback error:', err);
        playFullScriptItem(index + 1, list);
      }
    },
    [stopFullScript]
  );

  const playFullScript = useCallback(
    (speechActs = []) => {
      // Gather the selected saved take for each line in dialogue order.
      const playable = speechActs
        .map((act) => {
          const chosen = chosenRecording(act.id, selectedTakes[act.id], recordings, redos, archivedTakes);
          const rec = chosen.record;
          if (rec && (rec.audioUrl || rec.remoteId)) {
            return {
              id: act.id,
              takeVersion: chosen.version,
              speaker: act.speaker,
              text: act.text,
              audioUrl: rec.audioUrl,
              remoteId: rec.remoteId,
              mimeType: rec.mimeType,
            };
          }
          return null;
        })
        .filter(Boolean);

      if (playable.length === 0) {
        setWarningMessage('No active recordings found to play.');
        setTimeout(() => setWarningMessage(null), 3000);
        return;
      }

      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
      }

      fullScriptListRef.current = playable;
      ++playbackRequestRef.current;
      ++fullScriptRequestRef.current;
      setFullScriptStatus('playing');
      playFullScriptItem(0, playable);
    },
    [recordings, redos, archivedTakes, selectedTakes, playFullScriptItem]
  );

  const pauseFullScript = useCallback(() => {
    if (audioPlayerRef.current && fullScriptStatus === 'playing') {
      audioPlayerRef.current.pause();
      setFullScriptStatus('paused');
      setPlaybackStatus('paused');
    }
  }, [fullScriptStatus]);

  const resumeFullScript = useCallback(() => {
    if (audioPlayerRef.current && fullScriptStatus === 'paused') {
      audioPlayerRef.current.play().catch((e) => console.warn(e));
      setFullScriptStatus('playing');
      setPlaybackStatus('playing');
    }
  }, [fullScriptStatus]);

  /**
   * Download audio file as a genuine MPEG Layer III (MP3) file.
   */
  const downloadRecording = useCallback(
    async (actIdToDownload = null, customFilename = null, version = 'selected') => {
      const actId = actIdToDownload || selectedSpeechActId;
      if (!actId) return;

      const chosen = chosenRecording(actId,
        version === 'selected' ? selectedTakes[actId] : version === 'redo' ? 'retake' : version,
        recordings, redos, archivedTakes);
      const rec = chosen.record;
      if (!rec || (!rec.blob && !rec.audioUrl && !rec.remoteId)) {
        setWarningMessage('No recording available to download.');
        setTimeout(() => setWarningMessage(null), 3000);
        return;
      }

      if (isDownloadingMp3) return;

      setIsDownloadingMp3(true);
      setDownloadProgress(10);

      try {
        let blobToConvert = rec.blob;
        if (!blobToConvert && rec.audioUrl) {
          const resp = await fetch(rec.audioUrl, { credentials: 'include' });
          blobToConvert = await resp.blob();
        } else if (!blobToConvert && rec.remoteId) {
          const streamUrl = await fetchRecordingAudioUrl(rec.remoteId, rec.mimeType);
          const resp = await fetch(streamUrl, { credentials: 'include' });
          blobToConvert = await resp.blob();
        }

        const mp3Blob = await convertBlobToMp3(blobToConvert, (pct) => {
          setDownloadProgress(pct);
        });

        let filename = customFilename;
        if (!filename) {
          filename = `recording-${actId}.mp3`;
        }
        if (!filename.endsWith('.mp3')) {
          filename = filename.replace(/\.[^/.]+$/, '') + '.mp3';
        }

        const mp3Url = URL.createObjectURL(mp3Blob);
        const a = document.createElement('a');
        a.href = mp3Url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);

        setTimeout(() => {
          try {
            URL.revokeObjectURL(mp3Url);
          } catch (e) {}
        }, 15000);
      } catch (err) {
        console.error('MP3 conversion error:', err);
        setWarningMessage('Failed to convert recording to MP3. Original recording preserved.');
        setTimeout(() => setWarningMessage(null), 4000);
      } finally {
        setIsDownloadingMp3(false);
        setDownloadProgress(0);
      }
    },
    [recordings, redos, archivedTakes, selectedTakes, selectedSpeechActId, isDownloadingMp3]
  );

  return {
    selectedSpeechActId,
    activeRecordingActId,
    activeRecordingType,
    recordingStatus,
    recordingDuration,
    formattedDuration: formatDuration(recordingDuration),
    activePlayingActId,
    activePlayingVersion,
    playbackStatus,
    outputType,
    recordings,
    redos,
    archivedTakes,
    pendingOriginals,
    pendingRetakes,
    reviewSelections,
    selectedTakes,
    selectionStatus,
    saveStatus,
    fullScriptStatus,
    fullScriptActId,
    fullScriptProgress,
    micError,
    warningMessage,
    isDownloadingMp3,
    downloadProgress,
    selectSpeechAct,
    startRecording,
    startRedo,
    pauseRecording,
    resumeRecording,
    stopRecording,
    togglePlayPlayback,
    pausePlayback,
    cancelOriginal,
    cancelRetake,
    selectReviewTake,
    saveOriginal,
    selectTake,
    promoteRetake,
    deleteRecording,
    playFullScript,
    pauseFullScript,
    resumeFullScript,
    stopFullScript,
    downloadRecording,
  };
}

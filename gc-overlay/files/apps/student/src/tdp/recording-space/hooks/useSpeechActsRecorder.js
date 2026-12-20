import { useState, useRef, useEffect, useCallback } from 'react';

/**
 * Specialized audio recording and playback hook for Speech Acts.
 *
 * Provides:
 * - One-click recording directly from the circular button on each Speech Act.
 * - Automatic microphone permission request and immediate recording start.
 * - Single-active recording safeguard (only one Speech Act records at a time).
 * - Stop action, duration timer, and in-memory session audio storage.
 * - Real audio playback, pause, delete recording, and re-record.
 * - Stream track cleanup and URL revocation to prevent memory leaks.
 */
export default function useSpeechActsRecorder() {
  const [activeRecordingActId, setActiveRecordingActId] = useState(null);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [activePlayingActId, setActivePlayingActId] = useState(null);
  const [recordings, setRecordings] = useState({}); // { [actId]: { audioUrl, duration } }
  const [micError, setMicError] = useState(null);

  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioChunksRef = useRef([]);
  const timerRef = useRef(null);
  const audioPlayerRef = useRef(null);
  const currentRecordingActIdRef = useRef(null);
  const currentDurationRef = useRef(0);

  // Helper to format MM:SS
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

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopTimer();
      cleanupStream();
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
      }
      // Revoke all created session URLs
      Object.values(recordings).forEach((rec) => {
        if (rec && rec.audioUrl) {
          try {
            URL.revokeObjectURL(rec.audioUrl);
          } catch (e) {}
        }
      });
    };
  }, [cleanupStream, stopTimer, recordings]);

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

  /**
   * Start recording audio for a specific Speech Act
   */
  const startRecording = async (actId) => {
    if (!actId) return;

    // If already recording this act, clicking stops it
    if (activeRecordingActId === actId) {
      stopRecording();
      return;
    }

    // If another act is actively recording, stop it first
    if (activeRecordingActId && activeRecordingActId !== actId) {
      stopRecording();
    }

    // Stop any ongoing playback
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      setActivePlayingActId(null);
    }

    setMicError(null);
    audioChunksRef.current = [];
    currentRecordingActIdRef.current = actId;
    currentDurationRef.current = 0;
    setRecordingDuration(0);

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setMicError('Audio recording is not supported in this browser.');
        return;
      }

      // Request microphone access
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

        if (finalActId) {
          setRecordings((prev) => {
            // Revoke previous URL for this act if any
            if (prev[finalActId] && prev[finalActId].audioUrl) {
              try {
                URL.revokeObjectURL(prev[finalActId].audioUrl);
              } catch (e) {}
            }
            return {
              ...prev,
              [finalActId]: {
                audioUrl: url,
                duration: finalDuration,
              },
            };
          });
        }

        cleanupStream();
        stopTimer();
        setActiveRecordingActId(null);
        currentRecordingActIdRef.current = null;
      };

      recorder.start(100);
      setActiveRecordingActId(actId);

      // Start duration counter
      timerRef.current = setInterval(() => {
        currentDurationRef.current += 1;
        setRecordingDuration((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      console.error('Speech Acts recording error:', err);
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        setMicError('Microphone permission was denied. Please allow microphone access.');
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        setMicError('No microphone found on this device.');
      } else {
        setMicError(`Recording failed: ${err.message || 'Unknown error'}`);
      }
      cleanupStream();
      setActiveRecordingActId(null);
      currentRecordingActIdRef.current = null;
    }
  };

  /**
   * Stop currently active recording
   */
  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      try {
        mediaRecorderRef.current.stop();
      } catch (err) {
        console.error('Error stopping MediaRecorder:', err);
        cleanupStream();
        stopTimer();
        setActiveRecordingActId(null);
      }
    } else {
      cleanupStream();
      stopTimer();
      setActiveRecordingActId(null);
    }
  };

  /**
   * Delete recording associated with a Speech Act
   */
  const deleteRecording = (actId) => {
    if (!actId) return;

    if (activePlayingActId === actId && audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      setActivePlayingActId(null);
    }

    setRecordings((prev) => {
      if (prev[actId] && prev[actId].audioUrl) {
        try {
          URL.revokeObjectURL(prev[actId].audioUrl);
        } catch (e) {}
      }
      const updated = { ...prev };
      delete updated[actId];
      return updated;
    });
  };

  /**
   * Play or pause recorded audio for a Speech Act
   */
  const togglePlayRecording = (actId) => {
    const rec = recordings[actId];
    if (!rec || !rec.audioUrl) return;

    if (activePlayingActId === actId) {
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
      }
      setActivePlayingActId(null);
      return;
    }

    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
    }

    try {
      const audio = new Audio(rec.audioUrl);
      audioPlayerRef.current = audio;
      setActivePlayingActId(actId);

      audio.onended = () => {
        setActivePlayingActId(null);
        audioPlayerRef.current = null;
      };

      audio.onerror = () => {
        setActivePlayingActId(null);
        audioPlayerRef.current = null;
      };

      audio.play().catch((err) => {
        console.warn('Playback error:', err);
        setActivePlayingActId(null);
      });
    } catch (err) {
      console.warn('Could not initialize audio player:', err);
      setActivePlayingActId(null);
    }
  };

  return {
    activeRecordingActId,
    recordingDuration,
    formattedDuration: formatDuration(recordingDuration),
    activePlayingActId,
    recordings,
    micError,
    startRecording,
    stopRecording,
    deleteRecording,
    togglePlayRecording,
  };
}


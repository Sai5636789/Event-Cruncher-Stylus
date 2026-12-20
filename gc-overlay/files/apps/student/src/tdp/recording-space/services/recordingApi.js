/**
 * TDP Recording API Client
 *
 * Communicates with the ECS backend at http://localhost:4000 to persist,
 * retrieve, and stream audio recordings.  The GC student app has no backend
 * of its own, so all durable storage lives in the ECS MySQL database.
 *
 * ECS opens the signed-in account's workspace. The workspace id is kept on
 * this origin for the recording API's existing user_id contract.
 *
 * Compatible with React 16.8 (no ES2020+ syntax, no optional chaining polyfill needed).
 */

import { ECS_API_BASE, openWorkspace, getWorkspaceSession, workspaceFetch as fetch } from './workspaceSession';
export function getEcsUserId() { return getWorkspaceSession().userId; }
export function ensureEcsUserId() { return openWorkspace(); }

/**
 * Save (upsert) an audio recording for a speech act.
 *
 * @param {Object} params
 * @param {string} params.scriptId        — Stable script identifier (from recordingData or generated)
 * @param {string} params.speechActId     — Speech act id (e.g. 'act_1')
 * @param {Blob}   params.audioBlob       — Raw audio blob from MediaRecorder
 * @param {string} params.speaker         — Speaker name
 * @param {string} params.utteranceText   — The text of the utterance
 * @param {number} params.utteranceOrder  — Position in script (0-based)
 * @param {number} params.durationMs      — Duration in milliseconds
 * @param {string} [params.recordingType] — 'active' (default) or 'redo'
 * @param {boolean} [params.createOnly]   — Refuse to replace an existing Original
 * @returns {Promise<{id: number, speechActId: string}>}
 */
export async function saveRecording({ scriptId, speechActId, audioBlob, speaker, utteranceText, utteranceOrder, durationMs, recordingType = 'active', createOnly = false }) {
  const userId = await ensureEcsUserId();

  const form = new FormData();
  form.append('user_id', String(userId));
  form.append('script_id', scriptId);
  form.append('speech_act_id', speechActId);
  form.append('speaker', speaker || '');
  form.append('utterance_text', utteranceText || '');
  form.append('utterance_order', String(utteranceOrder || 0));
  form.append('duration_ms', String(durationMs || 0));
  form.append('recording_type', recordingType);
  if (createOnly) form.append('create_only', 'true');

  // Append the blob as a file; the MIME type carries through to mime_type column.
  const ext = (audioBlob.type || 'audio/webm').includes('ogg') ? 'ogg' : 'webm';
  form.append('audio', audioBlob, `recording-${speechActId}-${recordingType}.${ext}`);

  const response = await fetch(`${ECS_API_BASE}/api/tdp/recordings`, {
    method: 'POST',
    body: form,
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error('TDP save failed: ' + (err.error || response.statusText));
  }

  return response.json();
}

/** Replace the saved Original with a final draft or with the saved Retake. */
export async function replaceOriginal({ scriptId, speechActId, originalId, retakeId,
  audioBlob, speaker, utteranceText, utteranceOrder, durationMs }) {
  const userId = await ensureEcsUserId();
  const form = new FormData();
  form.append('user_id', String(userId));
  form.append('script_id', scriptId);
  form.append('speech_act_id', speechActId);
  form.append('original_id', String(originalId));
  if (retakeId) form.append('retake_id', String(retakeId));
  form.append('speaker', speaker || '');
  form.append('utterance_text', utteranceText || '');
  form.append('utterance_order', String(utteranceOrder || 0));
  form.append('duration_ms', String(durationMs || 0));
  if (audioBlob) form.append('audio', audioBlob, 'original.webm');

  const response = await fetch(`${ECS_API_BASE}/api/tdp/recordings/replace-original`, {
    method: 'POST',
    body: form,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || 'Could not save the new Original');
  }
  return response.json();
}

/** Store the first two reviewed takes and their chosen skit take in one request. */
export async function saveRecordingPair({ scriptId, speechActId, originalBlob, retakeBlob,
  speaker, utteranceText, utteranceOrder, originalDurationMs, retakeDurationMs, selectedTake }) {
  const userId = await ensureEcsUserId();
  const form = new FormData();
  form.append('user_id', String(userId));
  form.append('script_id', scriptId);
  form.append('speech_act_id', speechActId);
  form.append('speaker', speaker || '');
  form.append('utterance_text', utteranceText || '');
  form.append('utterance_order', String(utteranceOrder || 0));
  form.append('original_duration_ms', String(originalDurationMs || 0));
  form.append('retake_duration_ms', String(retakeDurationMs || 0));
  form.append('selected_take', selectedTake);
  form.append('original', originalBlob, `original-${speechActId}.webm`);
  form.append('retake', retakeBlob, `retake-${speechActId}.webm`);
  const response = await fetch(`${ECS_API_BASE}/api/tdp/recordings/pair`, {
    method: 'POST', body: form,
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(err.error || 'Could not save takes');
  }
  return response.json();
}

/** Replace the saved Retake slot; the student can choose which take the skit uses. */
export async function saveRetake({ scriptId, speechActId, audioBlob, speaker, utteranceText, utteranceOrder, durationMs, selectedTake, selectedRecordingId }) {
  const userId = await ensureEcsUserId();
  const form = new FormData();
  form.append('user_id', String(userId));
  form.append('script_id', scriptId);
  form.append('speech_act_id', speechActId);
  form.append('speaker', speaker || '');
  form.append('utterance_text', utteranceText || '');
  form.append('utterance_order', String(utteranceOrder || 0));
  form.append('duration_ms', String(durationMs || 0));
  if (selectedTake) form.append('selected_take', selectedTake);
  if (selectedRecordingId) form.append('selected_recording_id', String(selectedRecordingId));
  const ext = (audioBlob.type || 'audio/webm').includes('ogg') ? 'ogg' : 'webm';
  form.append('audio', audioBlob, `retake-${speechActId}.${ext}`);

  const response = await fetch(`${ECS_API_BASE}/api/tdp/recordings/retake`, {
    method: 'POST', body: form,
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(err.error || 'Could not save retake');
  }
  return response.json();
}

export async function selectSavedTake({ scriptId, speechActId, selectedTake, recordingId }) {
  const userId = await ensureEcsUserId();
  const response = await fetch(`${ECS_API_BASE}/api/tdp/recordings/selection`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user_id: userId, script_id: scriptId, speech_act_id: speechActId,
      selected_take: selectedTake, recording_id: recordingId || null,
    }),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(err.error || 'Could not select take');
  }
  return response.json();
}

/** Promote Retake to Original and retain the old Original in the take history. */
export async function promoteRetake({ scriptId, speechActId }) {
  const userId = await ensureEcsUserId();
  const response = await fetch(`${ECS_API_BASE}/api/tdp/recordings/promote-retake`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, script_id: scriptId, speech_act_id: speechActId }),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(err.error || 'Could not make Retake the new Original');
  }
  return response.json();
}

/**
 * Legacy promotion call. The server keeps the earlier Original available.
 *
 * @param {Object} params
 * @param {string} params.scriptId
 * @param {string} params.speechActId
 * @returns {Promise<{success: boolean, activeRecordingId: number}>}
 */
export async function acceptRedo({ scriptId, speechActId }) {
  const userId = await ensureEcsUserId();

  const response = await fetch(`${ECS_API_BASE}/api/tdp/recordings/accept-redo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user_id: userId,
      script_id: scriptId,
      speech_act_id: speechActId,
    }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error('TDP accept redo failed: ' + (err.error || response.statusText));
  }

  return response.json();
}

/**
 * Reject and delete a pending redo candidate for a speech act.
 *
 * @param {Object} params
 * @param {string} params.scriptId
 * @param {string} params.speechActId
 * @returns {Promise<{success: boolean}>}
 */
export async function rejectRedo({ scriptId, speechActId }) {
  const userId = await ensureEcsUserId();

  const response = await fetch(`${ECS_API_BASE}/api/tdp/recordings/reject-redo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user_id: userId,
      script_id: scriptId,
      speech_act_id: speechActId,
    }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error('TDP reject redo failed: ' + (err.error || response.statusText));
  }

  return response.json();
}

/**
 * Load all recording metadata (no audio blobs) for a user+script.
 *
 * @param {string} scriptId
 * @returns {Promise<Array<{id, speechActId, speaker, utteranceText, utteranceOrder, mimeType, durationMs}>>}
 */
export async function loadRecordingsMeta(scriptId) {
  const userId = await ensureEcsUserId();

  const url = `${ECS_API_BASE}/api/tdp/recordings?user_id=${userId}&script_id=${encodeURIComponent(scriptId)}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error('Could not load recordings');

  return response.json();
}

/**
 * Build an Object URL for a saved recording's audio stream.
 * Fetches the binary audio from the backend and creates a local blob URL.
 *
 * @param {number} recordingId — DB row id of the recording
 * @param {string} mimeType    — e.g. 'audio/webm;codecs=opus'
 * @returns {Promise<string>} Object URL (must be revoked by caller)
 */
export async function fetchRecordingAudioUrl(recordingId, mimeType) {
  const userId = await ensureEcsUserId();

  const url = `${ECS_API_BASE}/api/tdp/recordings/${recordingId}/audio?user_id=${userId}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error('Failed to fetch recording audio: ' + response.statusText);

  const blob = await response.blob();
  // Re-type the blob if the content-type header differs from stored mimeType
  const typedBlob = blob.type ? blob : new Blob([blob], { type: mimeType || 'audio/webm' });
  return URL.createObjectURL(typedBlob);
}

/**
 * Delete a saved recording by its database id.
 *
 * @param {number} recordingId
 * @returns {Promise<void>}
 */
export async function deleteRemoteRecording(recordingId) {
  const userId = await ensureEcsUserId();

  await fetch(`${ECS_API_BASE}/api/tdp/recordings/${recordingId}?user_id=${userId}`, {
    method: 'DELETE',
  });
}

/**
 * Fetch the full script+recordings structure for ECS WHAT-face integration.
 *
 * @param {string} scriptId
 * @returns {Promise<{scriptId, userId, utterances: Array}>}
 */
export async function fetchScriptForWhatFace(scriptId) {
  const userId = await ensureEcsUserId();

  const url = `${ECS_API_BASE}/api/tdp/scripts/${encodeURIComponent(scriptId)}?user_id=${userId}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error('TDP: fetchScript failed: ' + response.statusText);
  return response.json();
}


/** Publish only an explicitly saved script to the ECS What worksheet. */
export async function saveScriptDialogue(snapshot) {
  await ensureEcsUserId();
  const response = await fetch(`${ECS_API_BASE}/api/speech-acts/save`, {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not save the script. Please try again.');
  return data;
}

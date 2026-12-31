import { getScriptId } from './recordingData';

import { ECS_API_BASE as ECS_API_URL, workspaceFetch as fetch, flushWorkspace } from './workspaceSession';
import { ECS_APP_URL, getRecordingContext } from './recordingTab';

export function transferableSpeechActs(speechActs) {
  return speechActs.filter(line =>
    typeof line?.speaker === 'string' && line.speaker.trim() &&
    typeof line.text === 'string' && line.text.trim()
  );
}

// The ECS page that shows the What worksheet of one draft. The draft is named in the query (not the #fragment), so
// the link still works after the university login sends the browser through its sign-in page and back.
export function whatWorksheetUrl(draftId, base = ECS_APP_URL) {
  return `${base.replace(/\/$/, '')}/levels/cosmos?face=what&draft=${encodeURIComponent(draftId)}`;
}

// Copies the Speech Acts into THIS draft on the server (the one being recorded), then opens that draft's What
// worksheet in ECS. Nothing travels in the link except the draft id, so there is no code to expire or lose.
export async function copySpeechActsToEcs(speechActs, { assign = url => window.location.assign(url) } = {}) {
  const lines = transferableSpeechActs(speechActs).map((line) => ({
    id: line.id,
    speaker: line.speaker,
    text: line.text,
  }));

  if (!lines.length) {
    throw new Error('Add a Speech Act with a speaker and dialogue before copying to ECS.');
  }
  const draftId = getRecordingContext();
  if (!draftId) throw new Error('Your draft is still opening. Please try again.');

  const response = await fetch(`${ECS_API_URL}/api/speech-acts/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceScriptId: getScriptId(), lines }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.saved) {
    throw new Error(body.error || 'Could not copy Speech Acts to ECS.');
  }

  // Leave with the Recording Space's own work saved too (recordings are kept on this computer until saved).
  await Promise.race([flushWorkspace(), new Promise(resolve => setTimeout(resolve, 3000))]);
  assign(whatWorksheetUrl(draftId));
}

const LOCKED_REMOVAL = 'The What? worksheet is locked after the first Spin, so this line is still in ECS. Make your changes in your draft.';

// A Speech Act deleted here leaves the ECS copy too (the What? worksheet and the Spin). Only deletions are sent: an
// edit reaches ECS when the student copies again. A line ECS never had changes nothing there.
export async function removeSpeechActsFromEcs(ids) {
  if (!ids.length || !getRecordingContext()) return { removed: 0 };
  const response = await fetch(`${ECS_API_URL}/api/speech-acts/remove`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  const body = await response.json().catch(() => ({}));
  if (body.code === 'FACES_LOCKED') throw new Error(LOCKED_REMOVAL);
  if (!response.ok) throw new Error(body.error || 'Could not remove this line from ECS. Delete it again, or copy your Speech Acts to ECS.');
  return body;
}

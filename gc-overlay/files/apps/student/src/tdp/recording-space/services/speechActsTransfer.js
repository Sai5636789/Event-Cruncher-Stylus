import { getScriptId } from './recordingData';

import { ECS_API_BASE as ECS_API_URL, workspaceFetch as fetch } from './workspaceSession';
const ECS_APP_URL = process.env.REACT_APP_ECS_URL || `${window.location.protocol}//${window.location.hostname}:3000`;

export function transferableSpeechActs(speechActs) {
  return speechActs.filter(line =>
    typeof line?.speaker === 'string' && line.speaker.trim() &&
    typeof line.text === 'string' && line.text.trim()
  );
}

export async function copySpeechActsToEcs(speechActs) {
  const lines = transferableSpeechActs(speechActs).map((line) => ({
    id: line.id,
    speaker: line.speaker,
    text: line.text,
  }));

  if (!lines.length) {
    throw new Error('Add a Speech Act with a speaker and dialogue before copying to ECS.');
  }

  const response = await fetch(`${ECS_API_URL}/api/speech-acts/transfers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceScriptId: getScriptId(), lines }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || 'Could not copy Speech Acts to ECS.');
  }

  const base = ECS_APP_URL.replace(/\/$/, '');
  window.location.assign(`${base}/speech-acts/import#speech-acts=${body.token}`);
}

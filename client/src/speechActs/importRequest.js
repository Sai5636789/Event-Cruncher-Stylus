import { workspaceFetch as fetch } from '../project/workspaceFetch';
// StrictMode can mount effects twice. A one-use transfer must share one request.
const imports = new Map();
export function importSpeechActs(token) {
  if (!imports.has(token)) {
    const request = fetch('/api/speech-acts/import', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    }).then(async response => {
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.error || 'Could not import Speech Acts. Please copy them from Grammar Cruncher again.');
      }
      return body;
    }).catch(error => {
      imports.delete(token);
      throw error;
    });
    imports.set(token, request);
    if (imports.size > 20) imports.delete(imports.keys().next().value);
  }
  return imports.get(token);
}

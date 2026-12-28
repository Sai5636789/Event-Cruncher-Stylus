import React, { useCallback, useEffect, useState } from 'react';
import { workspaceFetch } from '../project/workspaceFetch';

async function call(path, data) {
  const response = await workspaceFetch(path, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(body.error || 'Something went wrong. Please try again.'); error.problems = body.problems; throw error; }
  return body;
}

/**
 * Script first: the script is built from the student's Speech Acts with a button (no AI, no Spin) and marked complete.
 * When the instructor holds the Spin until then, `onGate` receives the reason the Spin must wait (and '' once it may go ahead).
 */
export default function ScriptFirstPanel({ onGate, disabled }) {
  const [data, setData] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const apply = useCallback(body => { setData(body); onGate?.(body.hold && !body.complete ? 'Your instructor requires a complete script first: build it from your Speech Acts and mark it complete.' : ''); }, [onGate]);
  const refresh = useCallback(async () => { setBusy(true); setError(''); try { apply(await call('/api/script')); } catch (reason) { setError(reason.message); } finally { setBusy(false); } }, [apply]);
  useEffect(() => { refresh(); }, [refresh]);
  const act = (path, payload) => async () => { setBusy(true); setError(''); try { apply(await call(path, payload)); } catch (reason) { setError(reason.problems?.length > 1 ? reason.problems.join(' ') : reason.message); } finally { setBusy(false); } };

  if (!data) return error ? <p role="alert" className="cycle1-error">{error}</p> : null;
  const locked = busy || disabled;
  const status = data.complete ? 'Script complete' : data.built ? 'Script built, not marked complete' : data.stale ? 'Your Speech Acts changed after the script was built' : 'Script not built yet';
  return (
    <section className="script-first" aria-label="Script from your Speech Acts">
      <h3>Script</h3>
      <p className="cycle1-muted">Write your lines as Speech Acts in the Recording Space (each with your name as the speaker). Then build your script from them here.{data.hold && ' Your instructor holds the Spin until the script is complete.'}</p>
      <p role="status"><strong>{status}</strong>{data.speakers.length ? ` · ${data.lines.length} lines · ${data.speakers.join(', ')}` : ''}</p>
      {!!data.lines.length && <ol className="script-first-lines">{data.lines.map(line => <li key={line.id}><strong>{line.speaker || '?'}:</strong> {line.text}</li>)}</ol>}
      {!!data.problems.length && <ul className="script-first-problems">{data.problems.map(text => <li key={text}>{text}</li>)}</ul>}
      <div className="cycle1-actions">
        <button type="button" disabled={locked} onClick={refresh}>Refresh from Speech Acts</button>
        <button type="button" disabled={locked || !data.ready} onClick={act('/api/script/build', {})}>Build script from Speech Acts</button>
        {!data.complete
          ? <button type="button" className="cycle1-primary" disabled={locked || !data.built} onClick={act('/api/script/complete', { complete: true })}>Mark script complete</button>
          : <button type="button" disabled={locked} onClick={act('/api/script/complete', { complete: false })}>Reopen script</button>}
      </div>
      {error && <p role="alert" className="cycle1-error">{error}</p>}
    </section>
  );
}

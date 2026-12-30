import React, { useCallback, useEffect, useState } from 'react';
import { workspaceFetch } from '../project/workspaceFetch';
import { requestError, whenFree } from '../project/whenFree';

async function call(path, data) {
  const response = await workspaceFetch(path, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { const error = requestError(response.status, body, 'Something went wrong. Please try again.'); error.problems = body.problems; throw error; }
  return body;
}

/**
 * Script first: Generate Script (Engine 2 writes the lines from the six faces) or the student's own Speech Acts, built into
 * the script and marked complete. A complete script's words are kept by the skit Spin.
 * `place`: 'face' on the What? face (always shown for a skit course), 'workspace' in the Skit workspace (only when the
 * instructor holds the Spin until the script is complete; `onGate` then receives the reason the Spin must wait).
 */
// `beforeGenerate` saves the faces first (the server checks them), as the Spin does.
export default function ScriptFirstPanel({ onGate, disabled, place = 'workspace', beforeGenerate }) {
  const [data, setData] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [writing, setWriting] = useState('');
  const apply = useCallback(body => { setData(body); onGate?.(body.hold && !body.complete ? 'Your instructor requires a complete script first: build it from your Speech Acts and mark it complete.' : ''); }, [onGate]);
  const refresh = useCallback(async () => { setBusy(true); setError(''); try { apply(await call('/api/script')); } catch (reason) { setError(reason.message); } finally { setBusy(false); } }, [apply]);
  useEffect(() => { refresh(); }, [refresh]);
  const act = (path, payload) => async () => { setBusy(true); setError(''); try { apply(await call(path, payload)); } catch (reason) { setError(reason.problems?.length > 1 ? reason.problems.join(' ') : reason.message); } finally { setBusy(false); } };

  // Engine 2 writes the script. Many students at once: it waits its turn in the AI line (the server keeps the place).
  async function generate() {
    if (data.lines.length && !window.confirm(`Generate Script replaces your ${data.lines.length} Speech Act(s) with a new script written from your six faces. Continue?`)) return;
    setBusy(true); setError(''); setWriting('Writing your script from your six faces…');
    try {
      await beforeGenerate?.();
      const body = await whenFree(() => call('/api/script/generate', {}), { onWait: message => setWriting(message) });
      apply(body); setWriting(`Your script has ${body.generated} lines. Read them and change any line in the Recording Space (Speech Acts) if you want, then press Mark script complete: the Spin keeps its words.`);
    } catch (reason) { setWriting(''); setError(reason.message); }
    finally { setBusy(false); }
  }

  if (!data) return error ? <p role="alert" className="cycle1-error">{error}</p> : null;
  // A narrative course has no script. In the Skit workspace the script shows only while the instructor holds the Spin for it.
  if (data.narrative || (place === 'workspace' && !data.hold)) return null;
  const locked = busy || disabled;
  const status = data.complete ? 'Script complete' : data.built ? 'Script built, not marked complete' : data.stale ? 'Your Speech Acts changed after the script was built' : 'Script not built yet';
  return (
    <section className={`script-first${place === 'face' ? ' script-first-face' : ''}`} aria-label="Script from your Speech Acts">
      <h3>Script</h3>
      {data.locked
        ? <p className="cycle1-muted">Your script is locked with your faces after the first Spin.{data.complete ? ' The Spin keeps its words; reopen it to let the Spin write new lines.' : ''}</p>
        : <p className="cycle1-muted">Press Generate Script to have a German script written from your six faces (your own Speech Acts are kept), or write your lines as Speech Acts in the Recording Space and build the script from them. Mark it complete and the Spin keeps its words.{data.hold && ' Your instructor holds the Spin until the script is complete.'}</p>}
      <p role="status"><strong>{status}</strong>{data.speakers.length ? ` · ${data.lines.length} lines · ${data.speakers.join(', ')}` : ''}</p>
      {writing && <p className="cycle1-muted" role="status">{writing}</p>}
      {place === 'workspace' && !!data.lines.length && <ol className="script-first-lines">{data.lines.map(line => <li key={line.id}><strong>{line.speaker || '?'}:</strong> {line.text}</li>)}</ol>}
      {!data.locked && !!data.problems.length && <ul className="script-first-problems">{data.problems.map(text => <li key={text}>{text}</li>)}</ul>}
      <div className="cycle1-actions">
        {!data.locked && <button type="button" className={data.lines.length ? '' : 'cycle1-primary'} disabled={locked} onClick={generate}>{busy && writing ? 'Writing your script…' : 'Generate Script'}</button>}
        {!data.locked && <button type="button" disabled={locked} onClick={refresh}>Refresh from Speech Acts</button>}
        {!data.locked && <button type="button" disabled={locked || !data.ready} onClick={act('/api/script/build', {})}>Build script from Speech Acts</button>}
        {!data.complete
          ? <button type="button" className="cycle1-primary" disabled={locked || !data.built} onClick={act('/api/script/complete', { complete: true })}>Mark script complete</button>
          : <button type="button" disabled={locked} onClick={act('/api/script/complete', { complete: false })}>Reopen script</button>}
      </div>
      {error && <p role="alert" className="cycle1-error">{error}</p>}
    </section>
  );
}

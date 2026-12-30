import React, { useCallback, useEffect, useState } from 'react';
import { workspaceFetch } from '../project/workspaceFetch';
import { requestError } from '../project/whenFree';
import { when } from './changeLog';

// Finalize (item 9): the student agrees that the current version is final, the draft locks, and one ZIP holds everything
// they hand in (server/finalize.js). The server keeps the lock; this only shows it and offers Agree, Download and Unlock.
async function call(path, options) {
  const response = await workspaceFetch('/api/final' + path, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(requestError(response.status, body, 'Something went wrong. Please try again.'), { checklist: body.checklist });
  return body;
}
const post = (path, data = {}) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
const sizeOf = bytes => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export default function FinalizePanel({ version, refreshKey, disabled, onFinal }) {
  const [state, setState] = useState(null), [open, setOpen] = useState(false), [busy, setBusy] = useState(''), [error, setError] = useState('');
  const load = useCallback(async () => {
    try { const body = await call(''); setState(body); onFinal?.(body.final); }
    catch (reason) { setError(reason.message); }
  }, [onFinal]);
  useEffect(() => { load(); }, [load, version, refreshKey]);

  async function agree() {
    setBusy('Making your final package… This can take a minute while Engine 2 checks the final version.'); setError('');
    try { const body = await post('/agree', { version: state.version }); setState({ final: body.final }); onFinal?.(body.final); setOpen(false); }
    catch (reason) { setError(reason.message); if (reason.checklist) setState(current => ({ ...current, checklist: reason.checklist, ready: false })); }
    finally { setBusy(''); }
  }
  async function unlock() {
    if (!window.confirm('Unlock this draft? It is no longer final, and its final package is deleted. You can finalize again later.')) return;
    setBusy('Unlocking…'); setError('');
    try { await post('/unlock'); await load(); }
    catch (reason) { setError(reason.message); }
    finally { setBusy(''); }
  }
  async function download() {
    setBusy('Downloading…'); setError('');
    try {
      const response = await workspaceFetch('/api/final/download');
      if (!response.ok) throw requestError(response.status, await response.json().catch(() => ({})), 'Could not download the final package.');
      const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '')?.[1] || 'final.zip';
      const url = URL.createObjectURL(await response.blob()), link = document.createElement('a');
      link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) { setError(reason.message); }
    finally { setBusy(''); }
  }

  if (!state) return error ? <p role="alert" className="cycle1-error">{error}</p> : null;
  const final = state.final;
  return (
    <section className={`finalize${final ? ' finalize-done' : ''}`} aria-label="Finalize">
      {final ? <>
        <p role="status"><strong>Final: version {final.version}</strong>, agreed {when(final.agreedAt)}. This draft is read-only.{final.size ? ` Package: ${sizeOf(final.size)}, ${final.files.length} files.` : ''}</p>
        <div className="cycle1-actions">
          <button type="button" className="cycle1-primary" disabled={!!busy} onClick={download}>Download final package (ZIP)</button>
          <button type="button" disabled={!!busy} onClick={unlock}>Unlock</button>
        </div>
      </> : state.version > 0 && <>
        {!open && <div className="cycle1-actions"><button type="button" disabled={disabled || !!busy} onClick={() => { setOpen(true); setError(''); load(); }}>Finalize</button></div>}
        {open && <div className="finalize-check">
          <p>Finalize version {state.version}: the draft becomes read-only and you get one ZIP with everything you hand in.</p>
          <ul aria-label="Before you finalize">{state.checklist.map(item => <li key={item.key} className={item.ok ? 'finalize-ok' : 'finalize-todo'}>
            {item.ok ? '✓' : '✗'} {item.label}{item.ok ? '' : ` — ${item.todo}`}</li>)}</ul>
          <div className="cycle1-actions">
            <button type="button" className="cycle1-primary" disabled={disabled || !!busy || !state.ready} onClick={agree}>I agree: version {state.version} is final</button>
            <button type="button" disabled={!!busy} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>}
      </>}
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert" className="cycle1-error">{error}</p>}
    </section>
  );
}

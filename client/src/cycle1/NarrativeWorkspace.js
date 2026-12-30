import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { workspaceFetch, workspaceUrl } from '../project/workspaceFetch';
import { requestError, whenFree } from '../project/whenFree';
import ReviewPanel from '../review/ReviewPanel';
import DraftLog, { loadFullLog } from './DraftLog';
import FinalizePanel from './FinalizePanel';
import { who, when } from './changeLog';
import './cycle1.css';

// Simulation type 1, Narrative with Visualizations: Spin writes a German narrative from the six faces; the student reads
// it, edits it, approves it, then makes its Word and PDF files (the pictures are drawn first, one at a time).
// Opened from the Spin button like the Skit workspace, with the same ref API (spin, createPowerPoint).
const BUSY = /Another step is running/;
export const api = async (path, data, method) => {
  // While a picture is being drawn, the build step holds the narrative; other steps wait for it.
  const until = Date.now() + 4 * 60 * 1000;
  let response, result;
  for (;;) {
    response = await workspaceFetch('/api/narrative' + path, method ? { method } : data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    result = await response.json().catch(() => ({}));
    if (!(response.status === 409 && BUSY.test(result.error || '') && Date.now() < until)) break;
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  if (!response.ok) throw requestError(response.status, result, 'Could not complete this narrative step.');
  return result;
};
const editable = narrative => ({ title: narrative.title, sections: narrative.sections.map(s => ({ id: s.id, heading: s.heading, text: s.paragraphs.join('\n\n'), picture: s.picture })) });

const NarrativeWorkspace = forwardRef(function NarrativeWorkspace({ spinBlocked, beforeSpin, onSpinAnimation, onBusyChange, onDraftStateChange }, ref) {
  const [state, setState] = useState(null);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [status, setStatus] = useState(''), [error, setError] = useState('');
  const [editing, setEditing] = useState(null), [note, setNote] = useState('');
  // One Spin makes the narrative and its report: each saved Spin runs Engine 2 once (reportRan remembers it across reopening the window).
  const [logOpened, setLogOpened] = useState(0);
  const [view, setView] = useState('narrative'), [engineRuns, setEngineRuns] = useState(0), [engineBusy, setEngineBusy] = useState(false), reportRan = useRef(0);
  const [building, setBuilding] = useState(false), [versions, setVersions] = useState(null), [shot, setShot] = useState(0);
  const panel = useRef(null), lock = useRef(false), requestId = useRef(null), buildActive = useRef(false);
  useEffect(() => () => { buildActive.current = false; }, []);
  const narrative = state?.narrative, project = state?.project, build = state?.build;
  const reportOn = state?.outputs?.report !== false;
  // The narrative, its Engine 2 result (when the course has the report) or the draft's full log.
  const shownView = view === 'log' || (reportOn && view === 'check') ? view : 'narrative';
  const approved = !!narrative && project.approvedVersion === project.version;
  useEffect(() => {
    onDraftStateChange?.({ hasDraft: !!narrative, approved, running: !!project?.busy, pptx: false, narrative: true });
  }, [narrative, approved, project?.busy, onDraftStateChange]);
  useEffect(() => {
    let active = true;
    api('/current').then(data => { if (active) setState(data); }).catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, []);
  const loadVersions = useCallback(() => (project ? api(`/projects/${project.id}/versions`).then(setVersions).catch(() => setVersions(null)) : null), [project]);
  useEffect(() => { if (open) loadVersions(); }, [open, loadVersions, project?.version]);

  const begin = () => { if (lock.current) return false; lock.current = true; setBusy(true); onBusyChange?.(true); setError(''); return true; };
  const end = () => { lock.current = false; setBusy(false); onBusyChange?.(false); };
  async function spin() {
    if (spinBlocked || project?.busy || !begin()) return;
    setOpen(true); buildActive.current = false; setEditing(null);
    setStatus('Saving worksheet preparation…');
    try {
      await beforeSpin?.();
      onSpinAnimation?.();
      requestId.current ||= crypto.randomUUID();
      setStatus('Writing and checking your German narrative…');
      // A whole class spinning at once waits its turn (the server keeps the place).
      const data = await whenFree(() => api('/spin', { requestId: requestId.current }), { onWait: message => setStatus(`${message} Keep this worksheet open.`) });
      requestId.current = null; setState(data); setView('narrative');
      const report = data.outputs?.report !== false;
      if (report) setEngineRuns(n => n + 1);
      setStatus(`New draft saved${report ? ', and Engine 2 is writing its report' : ''}. Read it, edit it if you want, then approve it to make the Word and PDF files.`);
    } catch (reason) { setError(reason.message); setStatus(''); }
    end();
  }
  async function step(path, body, done, method) {
    if (!begin()) return null;
    try { const data = await api(path, body, method); setState(data); setStatus(done); return data; }
    catch (reason) { setError(reason.message); return null; }
    finally { end(); }
  }
  const approve = () => step(`/projects/${project.id}/approve`, { version: project.version }, 'Narrative approved. Press Make Word and PDF.');
  async function save() {
    const data = await step(`/projects/${project.id}/edit`, { version: project.version, ...editing, note }, '');
    if (!data) return;
    setStatus(data.project.version === project.version ? 'Nothing changed, so no new version was saved.' : `Saved as version ${data.project.version}.${data.build?.approved ? ' Make the Word and PDF files again to include your changes.' : ''}`);
    setEditing(null); setNote('');
  }
  async function makeFiles(retry = false) {
    if (buildActive.current || !approved) return;
    buildActive.current = true; setBuilding(true); setError('');
    let latest = state, again = retry;
    try {
      while (buildActive.current && latest.build && !latest.build.done) {
        const from = latest, body = { version: from.project.version, retry: again };
        setStatus(from.build.total && from.build.ready < from.build.total ? `Drawing picture ${Math.min(from.build.ready + from.build.failed + 1, from.build.total)} of ${from.build.total}…` : 'Making the Word and PDF files…');
        latest = await whenFree(() => api(`/projects/${from.project.id}/build`, body), { onWait: setStatus, keepGoing: () => buildActive.current });
        again = false; if (buildActive.current) { setState(latest); setShot(n => n + 1); }
      }
      if (latest.build?.done) setStatus(latest.build.failed ? `The files are ready. ${latest.build.failed} picture(s) could not be drawn; those sections have no picture. Press Try the pictures again to retry.` : 'The Word and PDF files are ready.');
    } catch (reason) { setError(/has changed/.test(reason.message) ? 'The narrative changed while the files were being made. Press Make Word and PDF again.' : reason.message); }
    finally { buildActive.current = false; setBuilding(false); }
  }
  async function goTo(v) {
    if (!window.confirm(`Go to version ${v.version}? The version you are using now (v${project.version}) stays saved, and you can come back to it.`)) return;
    const data = await step(`/projects/${project.id}/revert`, { version: project.version, to: v.version }, `You are now using version ${v.version}.${v.approved ? '' : ' It is a draft: approve it to make the Word and PDF files.'}`);
    if (data) setEditing(null);
  }
  async function clear() {
    if (!narrative) { setStatus('There is no narrative to clear.'); return; }
    if (!window.confirm('Delete this narrative and its saved versions, pictures and files? Your worksheet answers are kept. This cannot be undone.')) return;
    if (!begin()) return;
    try { await api('/projects', undefined, 'DELETE'); setState(current => ({ outputs: current?.outputs, project: null, narrative: null })); setEditing(null); setVersions(null); requestId.current = null; setStatus('This narrative was cleared.'); }
    catch (reason) { setError(reason.message); } finally { end(); }
  }
  const openFromSpin = () => { if (narrative || project?.busy || error) setOpen(true); else spin(); };
  useImperativeHandle(ref, () => ({ spin: openFromSpin, createPowerPoint: () => { setOpen(true); setError('Your course makes a narrative with pictures, so there is no PowerPoint. Use Make Word and PDF.'); } }));

  useEffect(() => {
    if (!open) return undefined;
    panel.current?.focus();
    const key = event => {
      if (event.key === 'Escape' && !lock.current) setOpen(false);
      if (event.key === 'Tab' && panel.current) {
        const nodes = [...panel.current.querySelectorAll('button:not(:disabled),textarea:not(:disabled),input:not(:disabled),a[href]')];
        if (!nodes.length) return;
        if (event.shiftKey && (document.activeElement === nodes[0] || document.activeElement === panel.current)) { event.preventDefault(); nodes[nodes.length - 1].focus(); }
        else if (!event.shiftKey && document.activeElement === nodes[nodes.length - 1]) { event.preventDefault(); nodes[0].focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [open]);

  const [final, setFinal] = useState(null);        // Finalize: a final draft is read-only (the server refuses changes too)
  const disabled = busy || building || !!project?.busy || !!final;
  const fileUrl = (id, preview) => workspaceUrl(`/api/narrative/projects/${project.id}/assets/${id}${preview ? '?preview=1' : ''}`);
  // The version and build step are part of the address, so a picture drawn again after an edit is not shown from the browser's memory.
  const pictureUrl = section => { const url = new URL(workspaceUrl(`/api/narrative/projects/${project.id}/pictures/${section.id}`), window.location.origin); url.searchParams.set('v', `${project.version}-${shot}`); return url.toString(); };
  const pictureOf = section => state.pictures?.find(p => p.sectionId === section.id);
  const setSection = (index, field, value) => setEditing(current => ({ ...current, sections: current.sections.map((s, i) => (i === index ? { ...s, [field]: value } : s)) }));
  if (!open) return null;
  return <div className="cycle1-overlay"><section ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="narrative-title" className="cycle1-review narrative-workspace">
    <div className="cycle1-bar"><h2 id="narrative-title">Narrative workspace</h2><span><button type="button" disabled={busy} onClick={() => setOpen(false)}>Return to worksheets</button> <button type="button" className="cycle1-x" aria-label="Close narrative workspace" title="Close" disabled={busy} onClick={() => setOpen(false)}>✕</button></span></div>
    <div className="cycle1-actions cycle1-workspace-actions">
      <button type="button" disabled={disabled || !!spinBlocked || !!editing} title={spinBlocked || undefined} onClick={spin}>{narrative ? 'Generate new draft' : 'Generate narrative'}</button>
      {narrative && !approved && !editing && <button type="button" className="cycle1-primary" disabled={disabled} onClick={approve}>Approve narrative</button>}
      {narrative && !editing && <button type="button" disabled={disabled} onClick={() => { setEditing(editable(narrative)); setNote(''); setView('narrative'); setStatus(''); }}>Edit narrative</button>}
      {approved && !editing && !build?.done && <button type="button" className="cycle1-primary" disabled={disabled} onClick={() => makeFiles()}>Make Word and PDF</button>}
      {approved && !editing && build?.done && build.failed > 0 && <button type="button" disabled={disabled} onClick={() => makeFiles(true)}>Try the pictures again</button>}
      {building && <button type="button" onClick={() => { buildActive.current = false; setStatus('Stopped. The pictures already drawn are kept; press Make Word and PDF to carry on.'); }}>Stop</button>}
      {(!narrative || approved) && !editing && <button type="button" disabled={disabled} onClick={clear}>Clear this narrative</button>}
    </div>
    <p role="status">{project?.busy && !building ? 'A saved narrative step is running. Wait a moment, then try again.' : status}</p>
    {error && <p role="alert" className="cycle1-error">{error}</p>}
    {narrative && !editing && <FinalizePanel version={project.version} refreshKey={`${project.approvedVersion}:${build?.docx || ''}:${build?.pdf || ''}`} disabled={busy || building || !!project?.busy} onFinal={setFinal} />}
    {approved && build?.done && <p className="narrative-files">Your files (version {project.version}): <a href={fileUrl(build.docx)}>Download Word</a> · <a href={fileUrl(build.pdf)}>Download PDF</a> · <a href={fileUrl(build.pdf, true)} target="_blank" rel="noreferrer">Open the PDF</a></p>}
    {narrative && !build?.images && approved && <p className="cycle1-muted">The picture service is not configured, so only your own worksheet pictures are used.</p>}
    {narrative && !editing && <div className="cycle1-views" role="group" aria-label="What to show">
      <button type="button" aria-pressed={shownView === 'narrative'} className={shownView === 'narrative' ? 'cycle1-view-on' : ''} onClick={() => setView('narrative')}>Narrative</button>
      {reportOn && <button type="button" aria-pressed={shownView === 'check'} className={shownView === 'check' ? 'cycle1-view-on' : ''} onClick={() => setView('check')}>Engine 2 result{engineBusy ? ' (checking…)' : ''}</button>}
      <button type="button" aria-pressed={shownView === 'log'} className={shownView === 'log' ? 'cycle1-view-on' : ''} onClick={() => { setView('log'); setLogOpened(n => n + 1); }}>Log</button>
    </div>}
    {narrative && !editing && shownView === 'log' && <DraftLog refreshKey={logOpened} />}
    {narrative && reportOn && <div hidden={view !== 'check' || !!editing}><ReviewPanel compact loadSkitLog={loadFullLog} beforeCheck={beforeSpin} autoCheckKey={null} runKey={engineRuns} ranKeyRef={reportRan} onBusy={setEngineBusy} disabled={disabled} /></div>}

    {editing && <form className="narrative-edit" onSubmit={event => { event.preventDefault(); save(); }}>
      <p className="cycle1-muted">Change anything you want. A blank line starts a new paragraph. Saving makes a new version; the old one stays saved.</p>
      <label>Title<input value={editing.title} maxLength={160} disabled={busy} onChange={event => setEditing(current => ({ ...current, title: event.target.value }))} /></label>
      {editing.sections.map((section, index) => <fieldset key={section.id}><legend>Section {index + 1}</legend>
        <label>Heading<input value={section.heading} maxLength={160} disabled={busy} onChange={event => setSection(index, 'heading', event.target.value)} /></label>
        <label>Text<textarea rows={8} value={section.text} disabled={busy} onChange={event => setSection(index, 'text', event.target.value)} /></label>
        {pictureOf(section)?.source !== 'student' && <label>Picture description (what the picture shows, in English)<input value={section.picture} maxLength={300} disabled={busy} onChange={event => setSection(index, 'picture', event.target.value)} /></label>}
      </fieldset>)}
      <label>Why did you make these changes? (optional)<input value={note} maxLength={500} disabled={busy} onChange={event => setNote(event.target.value)} /></label>
      <div className="cycle1-actions"><button type="submit" className="cycle1-primary" disabled={busy}>Save changes</button><button type="button" disabled={busy} onClick={() => { setEditing(null); setNote(''); }}>Cancel</button></div>
    </form>}

    {narrative && !editing && <article hidden={shownView !== 'narrative'} className="narrative-text" lang="de">
      {!approved && <p className="cycle1-muted cycle1-approve-note" lang="en">Read your narrative below. Edit it if you want to change anything, then approve it to make the Word and PDF files.</p>}
      <h3>{narrative.title} <span className="cycle1-muted" lang="en">· version {project.version} · {approved ? 'Approved' : 'Draft'} · {state.words} words</span></h3>
      {narrative.sections.map(section => { const pic = pictureOf(section); return <section key={section.id} className="narrative-section">
        <h4>{section.heading}</h4>
        {pic?.status === 'ready'
          ? <img className="narrative-picture" src={pictureUrl(section)} alt={section.picture || section.heading} />
          : pic?.source === 'drawn' && <p className="narrative-picture-note" lang="en">{pic.status === 'failed' ? 'This picture could not be drawn.' : approved ? 'Picture: drawn when you make the Word and PDF files.' : 'Picture: drawn after you approve the narrative.'} <em>{section.picture}</em></p>}
        {section.paragraphs.map((text, i) => <p key={i}>{text}</p>)}
      </section>; })}
    </article>}

    {narrative && versions && !editing && <details className="deck-versions"><summary>Versions</summary>
      <ul aria-label="Versions">{versions.versions.map(v => <li key={v.version}>
        <strong>v{v.version}</strong>{v.version === versions.current ? ' (current)' : ''} · {v.approved ? 'approved' : 'draft'} · {when(v.editedAt)} · {who(v, versions.you)} · {v.title}
        {v.docx && <> · <a href={fileUrl(v.docx)}>Word</a></>}{v.pdf && <> · <a href={fileUrl(v.pdf)}>PDF</a></>}
        {v.version !== versions.current && <> · <button type="button" disabled={disabled} onClick={() => goTo(v)}>Go to this version</button></>}
      </li>)}</ul>
    </details>}
  </section></div>;
});
export default NarrativeWorkspace;

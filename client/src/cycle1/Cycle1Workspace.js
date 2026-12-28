import appConfig from '../config/appConfig';
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { workspaceFetch, workspaceUrl } from '../project/workspaceFetch';
import { getRecordingContext } from '../project/recordingTab';
import ReviewPanel from '../review/ReviewPanel';
import ScriptFirstPanel from './ScriptFirstPanel';
import './cycle1.css';
const api = async (path, data, method) => {
  const response = await workspaceFetch('/api/cycle1' + path, method ? { method } : data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) { const error = new Error(result.error || 'Could not complete this Cycle 1 step.'); error.retryable = result.retryable; error.busyDelay = response.status === 429 && result.code === 'SERVICE_BUSY' ? Number(result.retryAfter) : 0; throw error; }
  return result;
};
const allLines = script => script?.scenes.flatMap(scene => scene.lines) || [];
const Cycle1Workspace = forwardRef(function Cycle1Workspace({ spinBlocked, beforeSpin, onSpinAnimation, onReopen, onBusyChange, onDraftStateChange }, ref) {
  const [state, setState] = useState(null), [projects, setProjects] = useState([]);
  const [busy, setBusy] = useState(false), [status, setStatus] = useState(''), [error, setError] = useState('');
  const [workspaceOpen, setWorkspaceOpen] = useState(false), [scriptGate, setScriptGate] = useState('');
  const [view, setView] = useState('skit');     // the workspace shows either the skit or its Engine 2 result, never both at once
  const [engineRuns, setEngineRuns] = useState(0), [engineBusy, setEngineBusy] = useState(false);   // one run of Engine 2 for each press of its button
  const [open, setOpen] = useState(false), [edits, setEdits] = useState({}), [history, setHistory] = useState([]), [showHistory, setShowHistory] = useState(false);
  const workspacePanel = useRef(null);
  const panel = useRef(null), returnFocus = useRef(null), lock = useRef(false), requestId = useRef(null);
  const spinActive = useRef(false);
  useEffect(() => () => { spinActive.current = false; }, []);
  const script = state?.script, project = state?.project;
  useEffect(() => {
    onDraftStateChange?.({ hasDraft: !!script, missingAudio: state?.audio?.filter(row => row.status !== 'ready').length || 0, running: !!project?.busy });
  }, [script, state?.audio, project?.busy, onDraftStateChange]);
  const list = useCallback(async () => { const data = await api('/projects'); setProjects(data.projects); }, []);
  useEffect(() => {
    let active = true;
    Promise.all([api('/current'), api('/projects')]).then(([current, saved]) => { if (active) { setState(current); setProjects(saved.projects); } }).catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!project?.busy) return;
    const timer = setInterval(() => { api('/projects/' + project.id).then(setState).catch(reason => setError(reason.message)); }, 3000);
    return () => clearInterval(timer);
  }, [project?.busy, project?.id]);
  const begin = () => { if (lock.current) return false; lock.current = true; setBusy(true); onBusyChange?.(true); setError(''); return true; };
  const end = () => { lock.current = false; setBusy(false); onBusyChange?.(false); };
  async function spin() {
    if (project?.busy) return;
    if (spinBlocked) return;
    if (scriptGate) { setWorkspaceOpen(true); setError(scriptGate); return; }       // the instructor holds the Spin until the script is complete
    if (!begin()) return;
    setWorkspaceOpen(true);
    spinActive.current = true;
    setStatus('Saving worksheet preparation…');
    try {
      await beforeSpin();
      onSpinAnimation();
      requestId.current ||= crypto.randomUUID();
      const deadline = Date.now() + 10 * 60 * 1000;
      let data;
      while (spinActive.current) {
        setStatus('Generating and validating your German draft…');
        try {
          data = await api('/spin', { requestId: requestId.current });
          break;
        } catch (reason) {
          const delay = (reason.busyDelay + Math.random() * 5) * 1000;
          if (!(reason.busyDelay > 0) || Date.now() + delay > deadline) throw reason;
          setStatus(`Spin is busy. Retrying in ${Math.ceil(delay / 1000)} seconds. Keep this worksheet open.`);
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
      if (!spinActive.current) return;
      requestId.current = null; setState(data); await list(); setStatus('Draft saved. Generate audio, export, or review your dialogue.');
    } catch (reason) { setError(reason.message); setStatus(''); }
    finally { end(); }
  }
  async function approve() {
    if (!begin()) return;
    try {
      const data = await api(`/projects/${project.id}/review`, { version: project.version, finish: true, lines: allLines(script).map(line => ({ id: line.id, text: line.text, comment: line.comment || '' })) });
      setState(data); setStatus('Skit approved. You can generate the audio, or press Run Engine 2 to check your worksheets and skit.');
    } catch (reason) { setError(reason.message); } finally { end(); }
  }
  async function clearDrafts() {
    if (!projects.length && !script) { setStatus('There are no saved drafts to clear.'); return; }
    if (!window.confirm('Delete this skit and its saved versions, audio and exports? Your worksheet answers are kept. This cannot be undone.')) return;
    if (!begin()) return;
    try {
      await api('/projects', undefined, 'DELETE');
      setState({ project: null }); setProjects([]); requestId.current = null; setStatus('This skit was cleared.');
    } catch (reason) { setError(reason.message); } finally { end(); }
  }
  function openFromSpin() {
    if (script || project?.busy || error) setWorkspaceOpen(true);
    else return spin();
  }
  useImperativeHandle(ref, () => ({ spin: openFromSpin, exportFile }));
  async function reopen(id) {
    if (!begin()) return;
    try {
      const data = await api('/projects/' + id + '/open', {}); setState(data); requestId.current = null; await onReopen(); setStatus('Saved draft reopened. No AI or voice requests were made.');
    } catch (reason) { setError(reason.message); } finally { end(); }
  }
  async function audio(lineId) {
    if (!begin()) return;
    try {
      let latest = state;
      const rows = lineId ? [state.audio.find(row => row.lineId === lineId)] : state.audio.filter(row => row.status !== 'ready');
      const failures = [];
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]; setStatus(`Generating draft audio ${i + 1} of ${rows.length}…`);
        try { latest = await api(`/projects/${project.id}/audio/${row.lineId}`, { version: project.version }); setState(latest); }
        catch (reason) { failures.push(reason.message); if (reason.retryable === false) break; }
      }
      setState(await api('/projects/' + project.id));
      setStatus(failures.length ? 'Audio generation stopped with an error. Your saved script is unchanged.' : 'Draft audio saved.');
      if (failures.length) setError(failures[0]);
    } catch (reason) { setError(reason.message); } finally { end(); }
  }
  async function exportFile(format) {
    if (!begin()) return;
    setWorkspaceOpen(true);
    if (!script) { setError('Use the atom button to generate a skit before exporting.'); end(); return; }
    if (format === 'mp4' && state.audio.some(row => row.status !== 'ready')) {
      setError('Generate audio for every current dialogue line before creating the MP4.'); end(); return;
    }
    setStatus(`Creating version ${project.version} ${format.toUpperCase()}…`);
    try { setState(await api(`/projects/${project.id}/exports`, { version: project.version, format })); setStatus('Export saved. Use its versioned download below.'); }
    catch (reason) { setError(reason.message); } finally { end(); }
  }
  function review() {
    returnFocus.current = document.activeElement;
    setEdits(Object.fromEntries(allLines(script).map(line => [line.id, { text: line.text, comment: line.comment || '' }])));
    setHistory([]); setShowHistory(false); setOpen(true);
  }
  const close = useCallback(() => { setOpen(false); returnFocus.current?.focus(); }, []);
  useEffect(() => {
    if (!open && !workspaceOpen) return;
    const activePanel = open ? panel.current : workspacePanel.current;
    activePanel?.focus();
    const key = event => {
      if (event.key === 'Escape' && !lock.current) { if (open) close(); else setWorkspaceOpen(false); }
      if (event.key === 'Tab') {
        const nodes = [...activePanel.querySelectorAll('button:not(:disabled),textarea:not(:disabled),a[href],audio[controls]')];
        if (!nodes.length) return;
        if (event.shiftKey && (document.activeElement === nodes[0] || document.activeElement === activePanel)) { event.preventDefault(); nodes[nodes.length - 1].focus(); }
        else if (!event.shiftKey && document.activeElement === nodes[nodes.length - 1]) { event.preventDefault(); nodes[0].focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [open, workspaceOpen, close]);
  async function saveReview(finish) {
    if (!begin()) return;
    try {
      const data = await api(`/projects/${project.id}/review`, { version: project.version, finish, lines: allLines(script).map(line => ({ id: line.id, ...edits[line.id] })) });
      setState(data); setStatus(finish ? `Cycle 1 review finished for version ${data.project.version}.` : 'Revisions saved. Changed dialogue needs fresh audio.');
      if (finish) close();
    } catch (reason) { setError(reason.message); } finally { end(); }
  }
  async function viewHistory() {
    try { const result = await api(`/projects/${project.id}/history`); setHistory(result.versions); setShowHistory(true); }
    catch (reason) { setError(reason.message); }
  }
  const assetUrl = id => workspaceUrl(`/api/cycle1/projects/${project.id}/assets/${id}`);
  const names = Object.fromEntries((script?.cast || []).map(speaker => [speaker.id, speaker.name]));
  const originals = Object.fromEntries(allLines(state?.original).map(line => [line.id, line.text]));
  const disabled = busy || !!project?.busy;
  const approved = !!script && project.reviewedVersion === project.version;
  const audioPlayer = line => { const clip = state?.audio?.find(row => row.lineId === line.id); return clip?.assetId ? <audio controls preload="none" aria-label={`Draft audio for ${names[line.speakerId]}`} src={assetUrl(clip.assetId)} /> : <span className="cycle1-muted">{clip?.status === 'failed' ? 'Audio failed — retry available' : 'Current wording needs audio'}</span>; };
  const recordingBase = process.env.REACT_APP_RECORDING_SPACE_URL || appConfig.GC_URL;
  return <section className="cycle1-workspace" aria-label="Cycle 1 skit workflow">
    {workspaceOpen && !open && <div className="cycle1-overlay"><section ref={workspacePanel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="cycle1-workspace-title" className="cycle1-review">
    <div className="cycle1-bar"><h2 id="cycle1-workspace-title">Skit workspace</h2><span><button type="button" disabled={busy} onClick={() => setWorkspaceOpen(false)}>Return to worksheets</button> <button type="button" className="cycle1-x" aria-label="Close skit workspace" title="Close" disabled={busy} onClick={() => setWorkspaceOpen(false)}>✕</button></span></div>
    <ScriptFirstPanel onGate={setScriptGate} disabled={disabled} />
    <div className="cycle1-actions cycle1-workspace-actions">
      <button type="button" disabled={disabled || !!spinBlocked || !!scriptGate} title={spinBlocked || scriptGate || undefined} onClick={spin}>{script ? 'Generate new draft' : 'Generate skit'}</button>
      {script && !approved && <button type="button" className="cycle1-primary" disabled={disabled} onClick={approve}>Approve skit</button>}
      {script && <button type="button" disabled={disabled} onClick={review}>{approved ? 'Review draft' : 'Edit skit'}</button>}
      {script && <button type="button" className="cycle1-primary" disabled={disabled || engineBusy} title="Check your worksheets and your skit as it is now, with your edits"
        onClick={() => { setView('check'); setEngineRuns(n => n + 1); }}>{engineBusy ? 'Engine 2 is running…' : 'Run Engine 2'}</button>}
      {(!script || approved) && <button type="button" disabled={disabled} onClick={clearDrafts}>Clear this skit</button>}
    </div>
    <p role="status">{project?.busy ? 'A saved draft operation is running. Checking its status…' : status}</p>
    {error && <p role="alert" className="cycle1-error">{error}</p>}
    {script && <div className="cycle1-views" role="group" aria-label="What to show">
      <button type="button" aria-pressed={view === 'skit'} className={view === 'skit' ? 'cycle1-view-on' : ''} onClick={() => setView('skit')}>Original skit</button>
      <button type="button" aria-pressed={view === 'check'} className={view === 'check' ? 'cycle1-view-on' : ''} onClick={() => setView('check')}>Engine 2 result</button>
    </div>}
    {script && <div hidden={view !== 'check'}><ReviewPanel compact beforeCheck={beforeSpin} autoCheckKey={null} runKey={engineRuns} onBusy={setEngineBusy} disabled={disabled} /></div>}
    <div hidden={!!script && view === 'check'}>
    {(!script || approved) && <details open={!script}><summary>Saved skit for this worksheet draft</summary><p className="cycle1-muted">Opening the skit restores the worksheet answers used to generate it.</p>
      <button type="button" disabled={disabled} onClick={() => list().catch(reason => setError(reason.message))}>Refresh saved drafts</button>
      {!projects.length && <p>No skit saved for this worksheet draft yet.</p>}
      <ul>{projects.map(row => <li key={row.id}><button type="button" disabled={disabled} onClick={() => reopen(row.id)}>{row.title} · v{row.version}</button></li>)}</ul>
    </details>}
    {script && !approved && <p className="cycle1-muted cycle1-approve-note">Read your skit below. Edit it if you want to change anything, then approve it to continue to audio and exports.</p>}
    {script && <details open className="cycle1-draft"><summary>{script.title} · version {project.version}{project.reviewedVersion === project.version ? ' · Reviewed' : ' · Draft'}</summary>
      {approved && <div className="cycle1-actions">
        <button type="button" disabled={disabled} onClick={() => audio()}>Generate draft audio</button>
        <a href={`${recordingBase}${recordingBase.includes('?') ? '&' : '?'}cycleProject=${project.id}&draft=${getRecordingContext()}`} target="_blank" rel="noopener noreferrer">Open in Recording Space</a>
      </div>}
      {approved && !state.tts?.configured && <p className="cycle1-muted">The speech service is not configured yet. Your script and PowerPoint can still be saved and reviewed.</p>}
      {script.scenes.map(scene => <section key={scene.id} className="cycle1-scene"><h3>{scene.order}. {scene.title}</h3><p>{scene.setting}</p>
        {scene.lines.map(line => <div key={line.id} className="cycle1-line"><p><strong>{names[line.speakerId]}:</strong> {line.text}</p>{line.stageDirection && <p className="cycle1-muted">[{line.stageDirection}]</p>}
          {approved && <div className="cycle1-actions">{audioPlayer(line)}<button type="button" disabled={disabled} onClick={() => audio(line.id)}>Generate / retry this line</button></div>}</div>)}
      </section>)}
      {approved && <><h3>Saved exports</h3><p className="cycle1-muted">Use the PPTX and MP4 buttons in the worksheet toolbar to export this saved version.</p><ul>{state.exports.map(file => <li key={file.id}>{file.kind.toUpperCase()} · v{file.version} · {file.status} {file.status === 'ready' && <a href={assetUrl(file.id)}>Download</a>}{file.status === 'failed' && <span> — retry from the worksheet toolbar</span>}{file.status === 'ready' && file.kind === 'mp4' && <video controls preload="none" src={assetUrl(file.id) + (assetUrl(file.id).includes('?') ? '&' : '?') + 'preview=1'} />}</li>)}</ul></>}
    </details>}
    </div>
    </section></div>}
    {open && <div className="cycle1-overlay"><section ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="cycle1-review-title" className="cycle1-review">
      <div className="cycle1-bar"><h2 id="cycle1-review-title">Review draft · v{project.version}</h2><button type="button" disabled={busy} onClick={close}>Close review</button></div>
      {error && <p role="alert" className="cycle1-error">{error}</p>}
      <p>Revise the dialogue, explain your changes, and compare it with the original. This remains Cycle 1.</p>
      <div className="cycle1-review-split"><div className="cycle1-review-lines">
      {script.scenes.map(scene => <section key={scene.id}><h3>{scene.title}</h3>{scene.lines.map(line => <div key={line.id} className="cycle1-line">
        <strong>{names[line.speakerId]}</strong><p className="cycle1-original">Original: {originals[line.id] || 'Added in a later generated draft'}</p>
        <label>Revised dialogue<textarea disabled={busy} maxLength={1000} rows={3} value={edits[line.id]?.text || ''} onChange={event => { const text = event.target.value; setEdits(current => ({ ...current, [line.id]: { ...current[line.id], text } })); }} /></label>
        <label>Comment or rationale<textarea disabled={busy} maxLength={1000} rows={2} value={edits[line.id]?.comment || ''} onChange={event => { const comment = event.target.value; setEdits(current => ({ ...current, [line.id]: { ...current[line.id], comment } })); }} /></label>{audioPlayer(line)}
      </div>)}</section>)}
      <div className="cycle1-actions"><button type="button" disabled={busy} onClick={() => saveReview(false)}>Save revisions</button><button type="button" disabled={busy} onClick={() => saveReview(true)}>Finish review</button><button type="button" disabled={busy} onClick={viewHistory}>Version history</button></div>
      {showHistory && history.map(item => <details key={item.version}><summary>Version {item.version} · editor {item.editorId} · {new Date(item.editedAt).toLocaleString()}</summary>{allLines(item.script).map(line => <div key={line.id}><p>{line.text}{line.comment && <em> — {line.comment}</em>}</p>{item.audio?.find(clip => clip.lineId === line.id)?.assetId && <audio controls preload="none" aria-label={`Version ${item.version} audio`} src={assetUrl(item.audio.find(clip => clip.lineId === line.id).assetId)} />}</div>)}</details>)}
      </div>
      <aside className="cycle1-review-findings" aria-label="Next step"><p className="cycle1-muted">When you have finished editing: choose <strong>Save revisions</strong>, close this window and press <strong>Run Engine 2</strong>. Engine 2 then checks your worksheets against your edited skit, exactly as you saved it here.</p></aside></div>
    </section></div>}
  </section>;
});
export default Cycle1Workspace;

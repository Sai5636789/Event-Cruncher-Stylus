import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { workspaceFetch, workspaceUrl } from '../project/workspaceFetch';
import ReviewPanel from '../review/ReviewPanel';
import DraftLog, { loadFullLog } from './DraftLog';
import ScriptFirstPanel from './ScriptFirstPanel';
import DeckEditor from './DeckEditor';
import VersionList from './VersionList';
import FinalizePanel from './FinalizePanel';
import RecordLines from './RecordLines';
import NarrativeWorkspace from './NarrativeWorkspace';
import './cycle1.css';
import { requestError, whenFree } from '../project/whenFree';
const BUSY = /Another step is running/;
const api = async (path, data, method, signal) => {
  // While the slides are being made, a build step holds the draft for up to a few minutes; other steps wait for it.
  const until = Date.now() + 4 * 60 * 1000;
  let response, result;
  for (;;) {
    response = await workspaceFetch('/api/cycle1' + path, { signal, ...(method ? { method } : data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) });
    result = await response.json().catch(() => ({}));   // a gateway page while the server restarts is not JSON
    if (!(response.status === 409 && BUSY.test(result.error || '') && Date.now() < until)) break;
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  if (!response.ok) throw requestError(response.status, result, 'Could not complete this Cycle 1 step.');
  return result;
};
const allLines = script => script?.scenes.flatMap(scene => scene.lines) || [];
const Cycle1Workspace = forwardRef(function Cycle1Workspace({ spinBlocked, beforeSpin, onSpinAnimation, onBusyChange, onDraftStateChange }, ref) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false), [status, setStatus] = useState(''), [error, setError] = useState('');
  const [workspaceOpen, setWorkspaceOpen] = useState(false), [scriptGate, setScriptGate] = useState('');
  const [view, setView] = useState('skit');     // the workspace shows either the skit or its Engine 2 result, never both at once
  // One Spin makes the draft and its report: each saved Spin runs Engine 2 once (reportRan remembers it across reopening the window).
  const [engineRuns, setEngineRuns] = useState(0), [engineBusy, setEngineBusy] = useState(false), reportRan = useRef(0);
  const [open, setOpen] = useState(false), [edits, setEdits] = useState({}), [history, setHistory] = useState([]), [showHistory, setShowHistory] = useState(false);
  const workspacePanel = useRef(null), deckPanel = useRef(null);
  const panel = useRef(null), returnFocus = useRef(null), lock = useRef(false), requestId = useRef(null);
  const spinActive = useRef(false);
  const [audioRunning, setAudioRunning] = useState(false), audioStop = useRef(null);   // Stop generating draft audio
  // The PowerPoint is made only after the skit is approved, a step at a time, in its own window, where its slides play as they become ready.
  const [building, setBuilding] = useState(false), [buildFailed, setBuildFailed] = useState(false), [deckOpen, setDeckOpen] = useState(false);
  const buildActive = useRef(false), buildStarted = useRef('');
  useEffect(() => () => { spinActive.current = false; buildActive.current = false; audioStop.current?.abort(); }, []);
  const script = state?.script, project = state?.project;
  // Student outputs (Under the Hood): what this course lets students make. Not sent (an older server): everything as before.
  const pptxOn = state?.outputs?.pptx !== false, reportOn = state?.outputs?.report !== false, recordingOn = state?.outputs?.recording !== false;
  const [recordOpen, setRecordOpen] = useState(false);   // "Record your lines", in its own window
  const [queueNote, setQueueNote] = useState('');   // the place in line while the PowerPoint waits for its turn
  const [recordFromDeck, setRecordFromDeck] = useState(false), [recordings, setRecordings] = useState(0);   // opened from the PowerPoint window's MP4 steps; times it was closed
  // The skit, its Engine 2 result (when the course has the report) or the draft's full log.
  const shownView = view === 'log' || (reportOn && view === 'check') ? view : 'skit';
  const [logOpened, setLogOpened] = useState(0);
  // Simulation type 1 (Under the Hood): the course makes a narrative with pictures instead of a skit; its own window does everything.
  const narrativeOn = state?.outputs?.type === 1, narrativeRef = useRef(null);
  const afterApproval = pptxOn ? ' to make the PowerPoint' : '';
  useEffect(() => {
    if (state?.outputs?.type === 1) return;   // the narrative window reports its own draft
    onDraftStateChange?.({ hasDraft: !!script, approved: !!script && project?.reviewedVersion === project?.version, running: !!project?.busy, pptx: pptxOn, noCourse: state?.course === false });
  }, [state?.outputs?.type, script, project?.reviewedVersion, project?.version, project?.busy, pptxOn, state?.course, onDraftStateChange]);
  useEffect(() => {
    let active = true;
    api('/current').then(current => { if (active) setState(current); }).catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!project?.busy) return;
    const timer = setInterval(() => { api('/projects/' + project.id).then(setState).catch(reason => setError(reason.message)); }, 3000);
    return () => clearInterval(timer);
  }, [project?.busy, project?.id]);
  async function runBuild(start, retry = false) {
    if (buildActive.current || !start?.project?.id || !start.script) return;
    buildActive.current = true; setBuilding(true); setBuildFailed(false); setError('');
    let latest = start, again = retry;
    try {
      while (buildActive.current && latest.build && !latest.build.done) {
        // Many PowerPoints being made at once: the step waits its turn (the server keeps the place) and carries on.
        try { const from = latest, body = { version: from.project.version, retry: again }; latest = await whenFree(() => api(`/projects/${from.project.id}/build`, body), { onWait: setQueueNote, keepGoing: () => buildActive.current }); again = false; setQueueNote(''); }
        catch (reason) {
          // A saved edit or a new Spin made a new version: its own build starts from the reopened draft.
          if (/has changed/.test(reason.message)) return;
          throw reason;
        }
        if (buildActive.current) setState(latest);
      }
      if (latest.build?.images.failed > 0) setBuildFailed(true);
    } catch (reason) { setError(reason.message); }
    finally { buildActive.current = false; setBuilding(false); setQueueNote(''); }
  }
  // Opening the PowerPoint window of an approved skit whose PowerPoint is not finished carries on making it.
  useEffect(() => {
    // The skit is part of the key: a walk-in change is saved into the same version and has to be built too.
    const key = project ? `${project.id}:${project.version}:${JSON.stringify(script)}` : '';
    // A build still running for an older version (a slide was just saved) finishes first; this then runs again.
    if (!deckOpen || !script || project.reviewedVersion !== project.version || !state?.build || state.build.done || project?.busy || buildActive.current || buildStarted.current === key) return;
    buildStarted.current = key; runBuild(state);
  });
  // The PowerPoint button, after Approve and in the ECS toolbar: only an approved skit gets one.
  function createPowerPoint() {
    if (!script) { setWorkspaceOpen(true); setError('Use the atom button to generate a skit first.'); return; }
    if (project.reviewedVersion !== project.version) { setWorkspaceOpen(true); setError('Approve the skit before making its PowerPoint.'); return; }
    if (!pptxOn) { setWorkspaceOpen(true); setError('Your instructor has turned off the PowerPoint for this course.'); return; }
    setError(''); setDeckOpen(true);
  }
  const begin = () => { if (lock.current) return false; lock.current = true; setBusy(true); onBusyChange?.(true); setError(''); return true; };
  const end = () => { lock.current = false; setBusy(false); onBusyChange?.(false); };
  async function spin() {
    if (project?.busy) return;
    if (spinBlocked) return;
    if (scriptGate) { setWorkspaceOpen(true); setError(scriptGate); return; }       // the instructor holds the Spin until the script is complete
    if (!begin()) return;
    setWorkspaceOpen(true);
    buildActive.current = false;
    spinActive.current = true;
    setStatus('Saving worksheet preparation…');
    try {
      await beforeSpin();
      onSpinAnimation();
      requestId.current ||= crypto.randomUUID();
      const deadline = Date.now() + 30 * 60 * 1000;   // a whole class spinning at once waits its turn
      let data;
      while (spinActive.current) {
        setStatus('Generating and validating your German draft…');
        try {
          data = await api('/spin', { requestId: requestId.current });
          break;
        } catch (reason) {
          const delay = (reason.busyDelay + Math.random() * 5) * 1000;
          if (!(reason.busyDelay > 0) || Date.now() + delay > deadline) throw reason;
          setStatus(reason.position ? `${reason.message} Keep this worksheet open.` : `Spin is busy. Retrying in ${Math.ceil(delay / 1000)} seconds. Keep this worksheet open.`);
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
      if (!spinActive.current) { end(); return; }
      requestId.current = null; setState(data);
      const report = data.outputs?.report !== false;
      if (report) setEngineRuns(n => n + 1);
      setStatus(`New draft saved${report ? ', and Engine 2 is writing its report' : ''}. Read it, edit it if you want, then approve it${data.outputs?.pptx === false ? '' : ' to make the PowerPoint'}.`);
    } catch (reason) { setError(reason.message); setStatus(''); }
    end();
  }
  async function approve() {
    if (!begin()) return;
    try {
      const data = await api(`/projects/${project.id}/review`, { version: project.version, finish: true, lines: allLines(script).map(line => ({ id: line.id, text: line.text, comment: line.comment || '' })) });
      setState(data); setStatus(data.outputs?.pptx === false ? 'Skit approved.' : 'Skit approved. Press Create PowerPoint to make its slides.');
    } catch (reason) { setError(reason.message); } finally { end(); }
  }
  async function clearDrafts() {
    if (!script) { setStatus('There is no skit to clear.'); return; }
    if (!window.confirm('Delete this skit and its saved versions, audio and exports? Your worksheet answers are kept. This cannot be undone.')) return;
    if (!begin()) return;
    try {
      await api('/projects', undefined, 'DELETE');
      setState(current => ({ project: null, outputs: current?.outputs })); requestId.current = null; setStatus('This skit was cleared.');
    } catch (reason) { setError(reason.message); } finally { end(); }
  }
  function openFromSpin() {
    if (script || project?.busy || error) setWorkspaceOpen(true);
    else return spin();
  }
  useImperativeHandle(ref, () => (narrativeOn
    ? { spin: () => narrativeRef.current?.spin(), createPowerPoint: () => narrativeRef.current?.createPowerPoint() }
    : { spin: openFromSpin, createPowerPoint }));
  function stopAudio() {
    audioStop.current?.abort();
    api(`/projects/${project.id}/audio-stop`, {}).catch(() => {});   // the server stops the line too, even behind a proxy
  }
  async function audio(lineId) {
    if (!begin()) return;
    // Stop cancels the line being made (the server stops its voice request) and makes no further lines; finished lines are kept.
    const stopper = new AbortController(); audioStop.current = stopper; setAudioRunning(true);
    try {
      let latest = state, made = 0;
      const rows = lineId ? [state.audio.find(row => row.lineId === lineId)] : state.audio.filter(row => row.status !== 'ready');
      const failures = [];
      for (let i = 0; i < rows.length && !stopper.signal.aborted; i++) {
        const row = rows[i]; setStatus(`Generating draft audio ${i + 1} of ${rows.length}…`);
        // The voice service is shared by everyone: while this line waits its turn, the place in line is shown.
        try { latest = await whenFree(() => api(`/projects/${project.id}/audio/${row.lineId}`, { version: project.version }, undefined, stopper.signal), { signal: stopper.signal, onWait: message => setStatus(`Draft audio ${i + 1} of ${rows.length}: ${message}`) }); setState(latest); made++; }
        catch (reason) { if (stopper.signal.aborted) break; failures.push(reason.message); if (reason.retryable === false) break; }
      }
      setState(await api('/projects/' + project.id));
      if (stopper.signal.aborted) setStatus(`Draft audio stopped. ${made} of ${rows.length} line(s) were made; generate the audio again to make the rest.`);
      else setStatus(failures.length ? 'Audio generation stopped with an error. Your saved script is unchanged.' : 'Draft audio saved.');
      if (failures.length && !stopper.signal.aborted) setError(failures[0]);
    } catch (reason) { setError(reason.message); } finally { audioStop.current = null; setAudioRunning(false); end(); }
  }
  function review() {
    returnFocus.current = document.activeElement;
    setEdits(Object.fromEntries(allLines(script).map(line => [line.id, { text: line.text, comment: line.comment || '' }])));
    setHistory([]); setShowHistory(false); setOpen(true);
  }
  const close = useCallback(() => { setOpen(false); returnFocus.current?.focus(); }, []);
  useEffect(() => {
    if ((!open && !workspaceOpen && !deckOpen) || recordOpen) return;   // "Record your lines" handles its own keys
    const activePanel = deckOpen ? deckPanel.current : open ? panel.current : workspacePanel.current;
    activePanel?.focus();
    const key = event => {
      if (event.key === 'Escape' && !lock.current) { if (deckOpen) setDeckOpen(false); else if (open) close(); else setWorkspaceOpen(false); }
      if (event.key === 'Tab') {
        const nodes = [...activePanel.querySelectorAll('button:not(:disabled),textarea:not(:disabled),input:not(:disabled),select:not(:disabled),a[href],audio[controls]')];
        if (!nodes.length) return;
        if (event.shiftKey && (document.activeElement === nodes[0] || document.activeElement === activePanel)) { event.preventDefault(); nodes[nodes.length - 1].focus(); }
        else if (!event.shiftKey && document.activeElement === nodes[nodes.length - 1]) { event.preventDefault(); nodes[0].focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [open, workspaceOpen, deckOpen, recordOpen, close]);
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
  // Students keep working while the slides are made; their steps wait for the current build step.
  const [final, setFinal] = useState(null);        // Finalize: a final draft is read-only (the server refuses changes too)
  const disabled = busy || (!!project?.busy && !building) || !!final;
  const approved = !!script && project.reviewedVersion === project.version;
  // Going to a version that is only a draft closes the PowerPoint window: a draft has no PowerPoint until it is approved.
  useEffect(() => {
    if (deckOpen && script && !approved) { setDeckOpen(false); setWorkspaceOpen(true); setStatus(`You are now using version ${project.version}. It is a draft: approve it${afterApproval}.`); }
    // The instructor turned the PowerPoint off while its window was open.
    else if (deckOpen && !pptxOn) { setDeckOpen(false); setWorkspaceOpen(true); setStatus('Your instructor has turned off the PowerPoint for this course.'); }
    // Recording is only for an approved skit, and only while the course allows it.
    if (recordOpen && (!script || !approved || !recordingOn)) { setRecordOpen(false); setRecordFromDeck(false); setWorkspaceOpen(true); if (script && !recordingOn) setStatus('Your instructor has turned off recording for this course.'); }
  }, [deckOpen, recordOpen, script, approved, project, pptxOn, recordingOn, afterApproval]);
  if (narrativeOn) return <section className="cycle1-workspace" aria-label="Narrative workflow">
    <NarrativeWorkspace ref={narrativeRef} spinBlocked={spinBlocked} beforeSpin={beforeSpin} onSpinAnimation={onSpinAnimation} onBusyChange={onBusyChange} onDraftStateChange={onDraftStateChange} />
  </section>;
  const audioPlayer = line => { const clip = state?.audio?.find(row => row.lineId === line.id); return clip?.assetId ? <audio controls preload="none" aria-label={`Draft audio for ${names[line.speakerId]}`} src={assetUrl(clip.assetId)} /> : <span className="cycle1-muted">{clip?.status === 'failed' ? 'Audio failed — retry available' : 'Current wording needs audio'}</span>; };
  return <section className="cycle1-workspace" aria-label="Cycle 1 skit workflow">
    {workspaceOpen && !open && !deckOpen && !recordOpen && <div className="cycle1-overlay"><section ref={workspacePanel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="cycle1-workspace-title" className="cycle1-review">
    <div className="cycle1-bar"><h2 id="cycle1-workspace-title">Skit workspace</h2><span><button type="button" disabled={busy} onClick={() => setWorkspaceOpen(false)}>Return to worksheets</button> <button type="button" className="cycle1-x" aria-label="Close skit workspace" title="Close" disabled={busy} onClick={() => setWorkspaceOpen(false)}>✕</button></span></div>
    <ScriptFirstPanel onGate={setScriptGate} disabled={disabled} />
    <div className="cycle1-actions cycle1-workspace-actions">
      <button type="button" disabled={disabled || !!spinBlocked || !!scriptGate} title={spinBlocked || scriptGate || undefined} onClick={spin}>{script ? 'Generate new draft' : 'Generate skit'}</button>
      {script && !approved && <button type="button" className="cycle1-primary" disabled={disabled} onClick={approve}>Approve skit</button>}
      {approved && pptxOn && <button type="button" className="cycle1-primary" disabled={disabled} onClick={createPowerPoint}>{state.build?.pptx ? 'Open PowerPoint' : 'Create PowerPoint'}</button>}
      {approved && recordingOn && <button type="button" className="cycle1-primary" disabled={disabled} onClick={() => { setError(''); setRecordOpen(true); }}>Record your lines</button>}
      {script && <button type="button" disabled={disabled} onClick={review}>{approved ? 'Review draft' : 'Edit skit'}</button>}
      {(!script || approved) && <button type="button" disabled={disabled} onClick={clearDrafts}>Clear this skit</button>}
    </div>
    <p role="status">{project?.busy ? 'A saved draft operation is running. Checking its status…' : status}</p>
    {error && <p role="alert" className="cycle1-error">{error}</p>}
    {script && <FinalizePanel version={project.version} refreshKey={`${project.reviewedVersion}:${state.build?.pptx || ''}:${(state.exports || []).length}`} disabled={busy || !!project?.busy} onFinal={setFinal} />}
    {script && <div className="cycle1-views" role="group" aria-label="What to show">
      <button type="button" aria-pressed={shownView === 'skit'} className={shownView === 'skit' ? 'cycle1-view-on' : ''} onClick={() => setView('skit')}>Original skit</button>
      {reportOn && <button type="button" aria-pressed={shownView === 'check'} className={shownView === 'check' ? 'cycle1-view-on' : ''} onClick={() => setView('check')}>Engine 2 result{engineBusy ? ' (checking…)' : ''}</button>}
      <button type="button" aria-pressed={shownView === 'log'} className={shownView === 'log' ? 'cycle1-view-on' : ''} onClick={() => { setView('log'); setLogOpened(n => n + 1); }}>Log</button>
    </div>}
    {script && shownView === 'log' && <DraftLog refreshKey={logOpened} />}
    {script && reportOn && <div hidden={view !== 'check'}><ReviewPanel compact loadSkitLog={loadFullLog} beforeCheck={beforeSpin} autoCheckKey={null} runKey={engineRuns} ranKeyRef={reportRan} onBusy={setEngineBusy} disabled={disabled} /></div>}
    <div hidden={!!script && shownView !== 'skit'}>
    {script && !approved && <p className="cycle1-muted cycle1-approve-note">Read your skit below. Edit it if you want to change anything, then approve it{afterApproval}.</p>}
    {script && <details open className="cycle1-draft"><summary>{script.title} · version {project.version}{project.reviewedVersion === project.version ? ' · Reviewed' : ' · Draft'}</summary>
      {approved && <div className="cycle1-actions">
        {audioRunning
          ? <button type="button" onClick={stopAudio}>Stop generating audio</button>
          : <button type="button" disabled={disabled} onClick={() => audio()}>Generate draft audio</button>}
      </div>}
      {approved && !state.tts?.configured && <p className="cycle1-muted">The speech service is not configured yet. Your script and PowerPoint can still be saved and reviewed.</p>}
      {script.scenes.map(scene => <section key={scene.id} className="cycle1-scene"><h3>{scene.order}. {scene.title}</h3><p>{scene.setting}</p>
        {scene.lines.map(line => <div key={line.id} className="cycle1-line"><p><strong>{names[line.speakerId]}:</strong> {line.text}</p>{line.stageDirection && <p className="cycle1-muted">[{line.stageDirection}]</p>}
          {approved && <div className="cycle1-actions">{audioPlayer(line)}<button type="button" disabled={disabled} onClick={() => audio(line.id)}>Generate / retry this line</button></div>}</div>)}
      </section>)}
    </details>}
    </div>
    {script && <VersionList project={project} api={api} assetUrl={assetUrl} onState={data => { setState(data); setStatus(''); }} disabled={disabled} />}
    </section></div>}
    {recordOpen && script && approved && <RecordLines project={project} script={script} build={state.build} audio={state.audio} api={api} assetUrl={assetUrl}
      onClose={() => { setRecordOpen(false); setRecordings(n => n + 1); if (recordFromDeck) setRecordFromDeck(false); else setWorkspaceOpen(true); }} />}
    {deckOpen && script && !recordOpen && <div className="cycle1-overlay"><section ref={deckPanel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="cycle1-deck-title" className="cycle1-review deck-dialog">
      <div className="cycle1-bar"><h2 id="cycle1-deck-title">PowerPoint · {script.title} · v{project.version}</h2><span><button type="button" className="cycle1-x" aria-label="Close PowerPoint" title="Close" onClick={() => setDeckOpen(false)}>✕</button></span></div>
      {error && <p role="alert" className="cycle1-error">{error}</p>}
      {queueNote && <p role="status" className="cycle1-muted">{queueNote}</p>}
      <DeckEditor key={project.id} state={state} api={api} assetUrl={assetUrl} onState={setState} building={building} failed={buildFailed} onContinue={retry => runBuild(state, retry)}
        onRecord={recordingOn ? () => { setError(''); setRecordFromDeck(true); setRecordOpen(true); } : undefined} recordKey={recordings} />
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
      <aside className="cycle1-review-findings" aria-label="Next step"><p className="cycle1-muted">When you have finished editing: choose <strong>Save revisions</strong>, close this window, open <strong>Engine 2 result</strong> and press <strong>Check again</strong>. Engine 2 then checks your worksheets against your edited skit, exactly as you saved it here.</p></aside></div>
    </section></div>}
  </section>;
});
export default Cycle1Workspace;

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { workspaceFetch, workspaceUrl } from '../project/workspaceFetch';
import { keepTake, dropTake, pendingTakes } from './takeStore';
import { requestError, whenFree } from '../project/whenFree';

// "Record your lines": the student records their own voice for each line of the approved skit, one line at a time.
// Every take is kept until the student deletes it; the chosen take of each line is the one the MP4 will use.
// Recordings go only to the student's own ECS account and are never sent to an AI service.
export const MAX_SECONDS = 60;
const COUNTDOWN = 3;
const STATUS = { recorded: '✓ recorded', missing: '○ not recorded', outdated: '⚠ record again' };
const clock = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const recorderType = () => {
  if (typeof MediaRecorder === 'undefined') return null;
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(type => MediaRecorder.isTypeSupported?.(type)) || '';
};
const newId = () => (window.crypto?.randomUUID ? window.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

export default function RecordLines({ project, script, build, audio, api, assetUrl, onClose }) {
  const [data, setData] = useState(null), [index, setIndex] = useState(0);
  const [message, setMessage] = useState(null);                 // { text, alert }
  const [phase, setPhase] = useState('idle');                    // idle · countdown · recording · saving
  const [count, setCount] = useState(0), [elapsed, setElapsed] = useState(0), [level, setLevel] = useState(0);
  const [devices, setDevices] = useState([]), [device, setDevice] = useState('');
  const [pending, setPending] = useState([]);
  const media = useRef({}), panel = useRef(null);
  const base = `/projects/${project.id}/takes`;
  const takeUrl = id => workspaceUrl(`/api/cycle1${base}/${id}/audio`);

  const load = useCallback(async () => setData(await api(base)), [api, base]);
  const refreshPending = useCallback(async () => setPending(await pendingTakes(project.id).catch(() => [])), [project.id]);
  useEffect(() => { load().catch(reason => setMessage({ text: reason.message, alert: true })); refreshPending(); }, [load, refreshPending, project.version]);
  useEffect(() => { panel.current?.focus(); }, []);
  // Stop the microphone when the window closes.
  useEffect(() => () => release(), []);   // eslint-disable-line react-hooks/exhaustive-deps

  async function upload(take, version = project.version) {
    const form = new FormData();
    form.append('version', String(version));
    form.append('audio', take.blob, `take.${(take.type || '').includes('mp4') ? 'm4a' : (take.type || '').includes('ogg') ? 'ogg' : 'webm'}`);
    const response = await workspaceFetch(`/api/cycle1${base}/line/${encodeURIComponent(take.lineId)}`, { method: 'POST', body: form });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw requestError(response.status, body, 'The take could not be saved.');
    return body;
  }
  // Many takes being saved at once: the take waits its turn (the server keeps the place) and is saved by itself.
  const uploadInTurn = take => whenFree(() => upload(take), { forMs: 10 * 60 * 1000, onWait: text => setMessage({ text }) });
  // A take is kept in this browser first, and removed once the server has it.
  async function save(take) {
    setPhase('saving'); setMessage({ text: 'Saving your take…' });
    await keepTake(take).catch(() => {});
    try {
      const body = await uploadInTurn(take);
      await dropTake(take.id).catch(() => {});
      setData(body); setMessage({ text: `Saved. Take ${body.lines.find(l => l.lineId === take.lineId)?.takes.length || 1} is now the one used for this line.` });
    } catch (reason) {
      setMessage({ text: reason.status && reason.status < 500 && reason.status !== 401 ? reason.message : `${reason.message} Your take is kept on this computer; press Save again when you are back online.`, alert: true });
      if (reason.status === 422) await dropTake(take.id).catch(() => {});
    } finally { setPhase('idle'); refreshPending(); }
  }
  async function retry(take) {
    setMessage({ text: 'Saving your take…' });
    try { setData(await uploadInTurn(take)); await dropTake(take.id); setMessage({ text: 'Saved.' }); }
    catch (reason) { setMessage({ text: reason.message, alert: true }); }
    finally { refreshPending(); }
  }
  async function discard(take) {
    if (!window.confirm('Delete this unsaved take?')) return;
    await dropTake(take.id).catch(() => {}); refreshPending();
  }

  function release() {
    const m = media.current;
    clearInterval(m.timer); clearInterval(m.counter); cancelAnimationFrame(m.frame);
    m.stream?.getTracks().forEach(track => track.stop());
    m.context?.close?.().catch(() => {});
    media.current = {};
  }
  async function start(line) {
    if (phase !== 'idle') return;
    const type = recorderType();
    if (type === null || !navigator.mediaDevices?.getUserMedia) { setMessage({ text: 'This browser cannot record audio. Try a current version of Chrome, Edge, Firefox or Safari.', alert: true }); return; }
    setMessage(null);
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: device ? { deviceId: { exact: device } } : true }); }
    catch (reason) { setMessage({ text: reason.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it for this site in your browser, then press Record again.' : 'No microphone was found. Connect one and press Record again.', alert: true }); return; }
    media.current = { stream, line };
    navigator.mediaDevices.enumerateDevices?.().then(list => setDevices(list.filter(d => d.kind === 'audioinput'))).catch(() => {});
    // The level meter, so the student can see the microphone is working.
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (Context) {
        const context = new Context(), analyser = context.createAnalyser(), samples = new Uint8Array(512);
        analyser.fftSize = 512; context.createMediaStreamSource(stream).connect(analyser);
        const tick = () => {
          analyser.getByteTimeDomainData(samples);
          let sum = 0; for (const v of samples) sum += ((v - 128) / 128) ** 2;
          setLevel(Math.min(1, Math.sqrt(sum / samples.length) * 4));
          media.current.frame = requestAnimationFrame(tick);
        };
        media.current.context = context; tick();
      }
    } catch (_) { /* no meter: recording still works */ }
    setPhase('countdown'); setCount(COUNTDOWN);
    let left = COUNTDOWN;
    media.current.counter = setInterval(() => {
      left -= 1; setCount(left);
      if (left > 0) return;
      clearInterval(media.current.counter);
      begin(type);
    }, 1000);
  }
  function begin(type) {
    const m = media.current;
    if (!m.stream) return;
    const recorder = new MediaRecorder(m.stream, type ? { mimeType: type } : undefined), chunks = [];
    recorder.ondataavailable = event => { if (event.data?.size) chunks.push(event.data); };
    recorder.onstop = () => {
      const line = m.line, blob = new Blob(chunks, { type: recorder.mimeType || type || 'audio/webm' }), took = Date.now() - m.started;
      release(); setLevel(0); setElapsed(0);
      if (m.cancelled) { setPhase('idle'); return; }
      if (took < 500 || !blob.size) { setPhase('idle'); setMessage({ text: 'That take was too short. Press Record and say the whole line.', alert: true }); return; }
      save({ id: newId(), projectId: project.id, lineId: line.lineId, version: project.version, blob, type: blob.type, at: Date.now() });
    };
    m.recorder = recorder; m.started = Date.now();
    recorder.start(250);
    setPhase('recording'); setElapsed(0);
    m.timer = setInterval(() => {
      const ms = Date.now() - m.started; setElapsed(ms);
      if (ms >= MAX_SECONDS * 1000) stop();
    }, 200);
  }
  function stop() {
    const m = media.current;
    if (m.recorder?.state === 'recording') m.recorder.stop();
  }
  function cancel() {
    const m = media.current;
    m.cancelled = true;
    if (m.recorder?.state === 'recording') m.recorder.stop(); else { release(); setPhase('idle'); setLevel(0); }
  }
  async function step(promise, done) {
    setMessage(null);
    try { setData(await promise); if (done) setMessage({ text: done }); }
    catch (reason) { setMessage({ text: reason.message, alert: true }); }
  }
  const choose = take => step(api(`${base}/${take.id}/choose`, {}), 'This take is now the one used for this line.');
  const remove = take => { if (window.confirm('Delete this take for good?')) step(api(`${base}/${take.id}`, undefined, 'DELETE'), 'The take was deleted.'); };

  const lines = data?.lines || [], line = lines[Math.min(index, Math.max(0, lines.length - 1))];
  const sceneOf = id => script.scenes.find(scene => scene.lines.some(l => l.id === id));
  const picture = line && build?.slides?.find(slide => slide.lineId === line.lineId)?.picture;
  const draft = line && audio?.find(row => row.lineId === line.lineId)?.assetId;
  const busy = phase !== 'idle';
  const position = line ? lines.indexOf(line) : 0;
  const unsaved = pending;
  const go = n => { if (!busy) { setIndex(n); setMessage(null); } };

  return <div className="cycle1-overlay"><section ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="record-title" className="cycle1-review record-dialog"
    onKeyDown={event => { if (event.key === 'Escape' && !busy) onClose(); }}>
    <div className="cycle1-bar"><h2 id="record-title">Record your lines · {script.title} · v{project.version}</h2>
      <span><span className="record-progress">{data ? `${data.recorded} of ${data.total} lines recorded` : 'Loading…'}</span>{' '}
        <button type="button" className="cycle1-x" aria-label="Close Record your lines" title="Close" disabled={busy} onClick={onClose}>✕</button></span></div>
    <p className="cycle1-muted">Your recordings are saved only in your ECS account and are never sent to an AI service. The take marked “Used” on each line is the one your video will use.</p>
    {message && <p role={message.alert ? 'alert' : 'status'} className={message.alert ? 'cycle1-error' : 'cycle1-muted'}>{message.text}</p>}
    {unsaved.length > 0 && <div className="record-pending" role="region" aria-label="Takes not saved yet">
      <strong>{unsaved.length} take{unsaved.length === 1 ? ' is' : 's are'} kept on this computer but not saved yet.</strong>
      <ul>{unsaved.map(take => <li key={take.id}>{lines.find(l => l.lineId === take.lineId)?.speaker || 'Line'}: “{lines.find(l => l.lineId === take.lineId)?.text || 'a line that is no longer in the skit'}”{' '}
        <button type="button" disabled={busy || !lines.some(l => l.lineId === take.lineId)} onClick={() => retry(take)}>Save</button>{' '}
        <button type="button" disabled={busy} onClick={() => discard(take)}>Delete</button></li>)}</ul>
    </div>}
    {data && !lines.length && <p>This skit has no lines to record.</p>}
    {line && <div className="record-layout">
      <ol className="record-lines" aria-label="Lines">{lines.map((row, n) => <li key={row.lineId}>
        <button type="button" aria-current={n === position ? 'true' : undefined} className={`record-line record-${row.status}`} disabled={busy} onClick={() => go(n)}>
          <span className="record-line-who">{row.speaker}</span> <span className="record-line-text">{row.text}</span>
          <span className="record-line-status">{STATUS[row.status]}</span>
        </button></li>)}</ol>
      <div className="record-line-panel" aria-label="This line">
        {picture && <img className="record-picture" src={assetUrl(picture)} alt={`Slide of line ${position + 1}`} />}
        <p className="cycle1-muted">{sceneOf(line.lineId)?.title} · Line {position + 1} of {lines.length} · {line.speaker}</p>
        <p className="record-text" lang="de">„{line.text}“</p>
        {line.status === 'outdated' && <p className="cycle1-error" role="note">This line was changed after you recorded it. Record it again so your voice matches the words.</p>}
        <div className="cycle1-actions record-controls">
          {phase === 'idle' && <button type="button" className="cycle1-primary record-button" onClick={() => start(line)}>● Record</button>}
          {phase === 'countdown' && <><span className="record-count" role="status" aria-live="assertive">Starting in {count}…</span> <button type="button" onClick={cancel}>Cancel</button></>}
          {phase === 'recording' && <><button type="button" className="cycle1-primary record-button record-on" onClick={stop}>■ Stop</button>
            <span className="record-time" role="timer" aria-live="off">{clock(elapsed)} / {clock(MAX_SECONDS * 1000)}</span> <button type="button" onClick={cancel}>Cancel</button></>}
          {phase === 'saving' && <span role="status">Saving…</span>}
          {draft && <span className="record-draft">Hear the draft voice: <audio controls preload="none" aria-label="Draft voice of this line" src={assetUrl(draft)} /></span>}
        </div>
        {(phase === 'countdown' || phase === 'recording') && <div className="record-meter" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}><span style={{ width: `${Math.round(level * 100)}%` }} /></div>}
        {devices.length > 1 && <label className="record-device">Microphone{' '}
          <select value={device} disabled={busy} onChange={event => setDevice(event.target.value)}>
            <option value="">Default microphone</option>
            {devices.map((d, n) => <option key={d.deviceId || n} value={d.deviceId}>{d.label || `Microphone ${n + 1}`}</option>)}
          </select></label>}
        <h3 className="record-takes-title">Takes</h3>
        {!line.takes.length ? <p className="cycle1-muted">No takes yet. Press Record, wait for the countdown, say the line, then press Stop.</p>
          : <ul className="record-takes" aria-label="Takes of this line">{line.takes.map((take, n) => <li key={take.id} className={take.chosen ? 'record-take-chosen' : ''}>
            <label><input type="radio" name={`take-${line.lineId}`} checked={take.chosen} disabled={busy} onChange={() => choose(take)} /> Take {line.takes.length - n}{take.chosen ? ' · Used' : ''}</label>
            {' '}<span className="cycle1-muted">{clock(take.durationMs)} · {new Date(take.createdAt).toLocaleString()}{take.source === 'recording-space' ? ' · from the Recording Space' : ''}{take.outdated ? ' · for the old words' : ''}</span>
            <audio controls preload="none" aria-label={`Take ${line.takes.length - n}`} src={takeUrl(take.id)} />
            <button type="button" disabled={busy} onClick={() => remove(take)}>Delete</button>
          </li>)}</ul>}
        <div className="cycle1-actions record-nav">
          <button type="button" disabled={busy || position === 0} onClick={() => go(position - 1)}>◀ Previous line</button>
          <button type="button" disabled={busy || position === lines.length - 1} onClick={() => go(position + 1)}>Next line ▶</button>
        </div>
      </div>
    </div>}
  </section></div>;
}

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { whenFree } from '../project/whenFree';

// The MP4 panel in the PowerPoint window, as three steps: the PowerPoint (finished slides), "Record your lines", then
// "Create MP4". The video is spoken with the student's own recordings (a line without an up-to-date one uses its draft
// voice, after a warning), or with the draft voices only, as a preview. The course can ask for every line to be recorded
// before the video with the recordings. The server makes it in short steps, reusing every slide it already made; this
// keeps asking until the video is ready. Recordings are joined by FFmpeg on the ECS server only, never by an AI service.
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export function progressText(p) {
  if (!p) return '';
  if (p.wait) return p.wait;
  if (p.voiceQueue) return `Waiting for the voice service: you are number ${p.voiceQueue} in line for the draft voices (${p.done} of ${p.slides} slides ready). It carries on by itself.`;
  if (p.voicesToMake) return `Making ${p.voicesToMake === 1 ? 'a draft voice' : `${p.voicesToMake} draft voices`} for lines without a recording… (${p.done} of ${p.slides} slides ready)`;
  return p.done < p.slides ? `Making the video: ${p.done} of ${p.slides} slides ready…` : 'Joining the slides into one video…';
}

export default function VideoMaker({ project, api, assetUrl, slidesDone, disabled = false, onMade, onRecord, recordKey }) {
  const [status, setStatus] = useState(null), [voices, setVoices] = useState('mine'), [making, setMaking] = useState(null);
  const [message, setMessage] = useState(null);
  const stop = useRef(null);
  const load = useCallback(async () => {
    const data = await api(`/projects/${project.id}/video`);
    setStatus(data); if (!data.recording) setVoices('draft');
  }, [api, project.id]);
  // Follows the version, the slides finishing, and every return from "Record your lines".
  useEffect(() => { load().catch(reason => setMessage({ text: reason.message, alert: true })); }, [load, project.version, slidesDone, recordKey]);
  useEffect(() => () => stop.current?.abort(), []);

  const rec = status?.recording ? status.recordings : null, left = rec ? rec.missing + rec.outdated : 0;
  const blocked = voices === 'mine' && !!status?.allRecorded && left > 0;
  async function create() {
    if (voices === 'mine' && left > 0 && !window.confirm(`${plural(left, 'line has', 'lines have')} no up-to-date recording and will use the draft voice. Make the video anyway?\n\nChoose Cancel to record ${left === 1 ? 'it' : 'them'} first.`)) return;
    const controller = new AbortController(); stop.current = controller;
    setMessage(null); setMaking(status?.[voices] || { done: 0, slides: 0 });
    try {
      for (;;) {
        // Many videos being made at once: the step waits its turn (the server keeps the place) and carries on.
        const step = await whenFree(() => api(`/projects/${project.id}/video`, { version: project.version, voices }, undefined, controller.signal),
          { signal: controller.signal, onWait: message => setMaking(current => ({ ...current, wait: message })) });
        setMaking(step);
        // The draft voices are waiting for the shared voice service: ask again in a moment (the place is kept).
        if (!step.video && step.voiceQueue) await new Promise(resolve => setTimeout(resolve, 2000));
        if (step.video) break;
      }
      await load(); onMade?.();
      setMessage({ text: 'Your video is ready.' });
    } catch (reason) {
      setMessage(controller.signal.aborted ? { text: 'Stopped. The slides made so far are kept; Create MP4 goes on from there.' } : { text: reason.message, alert: true });
      await load().catch(() => {});
    } finally { stop.current = null; setMaking(null); }
  }

  const chosen = status?.[voices];
  const ready = !!status && status.approved && status.slidesReady;
  const allDone = !!rec && left === 0;
  return <details className="deck-video" open><summary>MP4 video</summary>
    {!status ? <p className="cycle1-muted">{message?.alert ? '' : 'Loading…'}</p> : <>
      <ol className="deck-steps" aria-label="Steps to the video">
        <li className={ready ? 'done' : ''}>{ready ? '✓ ' : ''}PowerPoint{ready ? '' : ': the video can be made when the PowerPoint is finished'}</li>
        {rec && <li className={allDone ? 'done' : ''}>{allDone ? '✓ ' : ''}Record your lines: {rec.recorded} of {plural(rec.total, 'line')} recorded
          {onRecord && <> <button type="button" disabled={!!making || disabled} onClick={onRecord}>{rec.recorded || rec.outdated ? 'Record your lines' : 'Start recording'}</button></>}</li>}
        <li className={chosen?.video ? 'done' : ''}>{chosen?.video ? '✓ ' : ''}Create MP4</li>
      </ol>
      {rec?.outdated > 0 && <p className="cycle1-warning">{plural(rec.outdated, 'recording is', 'recordings are')} out of date: the words changed after recording. Record {rec.outdated === 1 ? 'it' : 'them'} again.</p>}
      <fieldset className="deck-video-voices" disabled={!!making || disabled}>
        <legend>Voices</legend>
        {status.recording && <label className="deck-inline"><input type="radio" name="video-voices" value="mine" checked={voices === 'mine'} onChange={() => setVoices('mine')} /> Your recordings
          {left > 0 && <span className="cycle1-muted"> ({plural(left, 'line')} will use the draft voice)</span>}</label>}
        <label className="deck-inline"><input type="radio" name="video-voices" value="draft" checked={voices === 'draft'} onChange={() => setVoices('draft')} /> Draft voices{status.recording ? ' (preview)' : ''}</label>
      </fieldset>
      {blocked && <p className="cycle1-muted">Your instructor asks for a recording of every line before the video: {plural(left, 'line')} still need{left === 1 ? 's' : ''} one. You can still make a preview with the draft voices.</p>}
      {chosen?.failed && !making && <p className="cycle1-muted">The last try to make this video did not finish. Create MP4 tries again and keeps the slides already made.</p>}
      <p>
        {making ? <button type="button" onClick={() => stop.current?.abort()}>Stop</button>
          : !chosen?.video && <button type="button" disabled={!ready || disabled || blocked} onClick={create}>Create MP4</button>}
        {chosen?.video && !making && <a href={assetUrl(chosen.video)} download>Download the MP4</a>}
      </p>
      {making && <p role="status" className="cycle1-muted">{progressText(making)}</p>}
      {message && <p role={message.alert ? 'alert' : 'status'} className={message.alert ? 'cycle1-error' : 'cycle1-muted'}>{message.text}</p>}
      {chosen?.video && !making && <video key={chosen.video} className="deck-video-player" controls preload="metadata" src={`${assetUrl(chosen.video)}${assetUrl(chosen.video).includes('?') ? '&' : '?'}preview=1`} aria-label="Your skit video" />}
    </>}
    {!status && message?.alert && <p role="alert" className="cycle1-error">{message.text}</p>}
  </details>;
}

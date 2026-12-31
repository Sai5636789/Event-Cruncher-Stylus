import React, { useCallback, useEffect, useMemo, useState } from 'react';
import SkitPlayer from './SkitPlayer';
import { describeEntry, who, when } from './changeLog';
import VersionList from './VersionList';
import VideoMaker from './VideoMaker';
import { downloadHtml, skitLogReport } from '../review/reportBuilders';

// The PowerPoint window of an approved skit (step 3, "Edit PPTX"): the slides play on the left, and the slide shown can
// be edited on the right. Every save is a new version that stays approved; the slides and the PowerPoint are then made
// again from it (only what changed). Below: the versions, with their PowerPoints, "go to" and "delete", and the running log.
export const ICONS = [['heart', 'Heart'], ['question', 'Question'], ['thumbsUp', 'Thumbs up'], ['exclamation', 'Exclamation'], ['laugh', 'Laugh'], ['sad', 'Sad'], ['idea', 'Idea'], ['sleepy', 'Sleepy']];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The slide a key names, as the server makes the slides: the title slide, a scene's narration slide, or a line's slide.
export function slideTarget(script, key) {
  if (key === 'title') return { kind: 'title' };
  for (const scene of script.scenes) {
    if (key === 'narr_' + scene.id && scene.narration) return { kind: 'narration', scene };
    const line = scene.lines.find(l => l.id === key);
    if (line) return { kind: 'line', scene, line };
  }
  return null;
}
// Every slide has its own walk-in, as the server keeps it: the scene's first slide (its narration, or its first line when
// it has none) on the scene, every other line's slide on the line.
export const walkHolder = ({ kind, scene, line }) => kind === 'narration' || (line && !scene.narration && scene.lines[0] === line) ? scene : line;
// The form's starting values for a slide. Reactions are kept by character, in cast order.
// A slide's background and pose are its own when it has them (scene.slideLooks, by slide key), otherwise the scene's.
function startValues(script, target, key) {
  if (target.kind === 'title') return { title: script.title };
  const { scene, line } = target, look = scene.slideLooks?.[key] || {};
  const values = { narration: scene.narration || '', background: look.background || scene.background || '', pose: look.pose || scene.pose || 'standing', onStage: scene.onStage || [], entering: walkHolder(target).entering || [] };
  if (line) Object.assign(values, { text: line.text, stageDirection: line.stageDirection || '', thoughtWords: line.thoughtWords || '', thoughtPicture: line.thoughtPicture || '',
    reactions: Object.fromEntries((line.reactions || []).map(r => [r.speakerId, r.icon])) });
  return values;
}
// Only the fields that differ are sent. On-stage lists keep cast order, so ticking boxes in any order compares equal.
export function changesOf(script, start, values) {
  const order = script.cast.map(s => s.id), sorted = list => order.filter(id => list.includes(id)), changes = {};
  for (const [field, value] of Object.entries(values)) {
    if (field === 'reactions') {
      const list = order.filter(id => value[id]).map(id => ({ speakerId: id, icon: value[id] }));
      const was = order.filter(id => start.reactions[id]).map(id => ({ speakerId: id, icon: start.reactions[id] }));
      if (!same(list, was)) changes.reactions = list;
    } else if (field === 'onStage' || field === 'entering') {
      if (!same(sorted(value), sorted(start[field]))) changes[field] = sorted(value);
    } else if ((typeof value === 'string' ? value.trim() : value) !== (typeof start[field] === 'string' ? start[field].trim() : start[field])) changes[field] = value;
  }
  return changes;
}

function SlideForm({ script, slideKey, slideNumber, busy, onSave, onDirty }) {
  const target = useMemo(() => slideTarget(script, slideKey), [script, slideKey]);
  const start = useMemo(() => (target ? startValues(script, target, slideKey) : null), [script, target, slideKey]);
  const [values, setValues] = useState(start), [note, setNote] = useState(''), [error, setError] = useState(''), [saving, setSaving] = useState(false);
  const [applyToAll, setApplyToAll] = useState(false);
  const changes = useMemo(() => {
    const found = start && values ? changesOf(script, start, values) : {};
    // Ticked with the look unchanged: this slide's background and pose go on every slide.
    if (applyToAll && !('background' in found) && !('pose' in found)) Object.assign(found, { background: values.background, pose: values.pose });
    return found;
  }, [script, start, values, applyToAll]);
  const dirty = Object.keys(changes).length > 0;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  if (!target || !values) return <p className="cycle1-muted">This slide cannot be edited.</p>;
  const names = Object.fromEntries(script.cast.map(s => [s.id, s.name]));
  const set = (field, value) => { setError(''); setValues(current => ({ ...current, [field]: value })); };
  const toggle = (field, id) => set(field, values[field].includes(id) ? values[field].filter(x => x !== id) : [...values[field], id]);
  const { scene, line } = target;
  // Who has to stay on stage: everyone who speaks in the scene, and everyone who reacts (this slide's reactions as edited).
  const required = scene ? new Set([...scene.lines.map(l => l.speakerId), ...scene.lines.filter(l => l !== line).flatMap(l => (l.reactions || []).map(r => r.speakerId)), ...Object.keys(values.reactions || {}).filter(id => values.reactions[id])]) : new Set();
  async function save(event) {
    event.preventDefault();
    if (!dirty) return;
    setSaving(true); setError('');
    try { await onSave(changes, note.trim(), applyToAll && ('background' in changes || 'pose' in changes)); setNote(''); setApplyToAll(false); }
    catch (reason) { setError(reason.message); }
    finally { setSaving(false); }
  }
  const field = (name, label, { rows, max, hint } = {}) => <label>{label}{hint && <span className="cycle1-muted deck-hint"> {hint}</span>}
    {rows ? <textarea rows={rows} maxLength={max} disabled={busy || saving} value={values[name]} onChange={e => set(name, e.target.value)} />
      : <input type="text" maxLength={max} disabled={busy || saving} value={values[name]} onChange={e => set(name, e.target.value)} />}</label>;
  return <form className="deck-form" onSubmit={save} aria-label={`Edit slide ${slideNumber}`}>
    <h3>Slide {slideNumber}{line ? ` · ${names[line.speakerId]}` : target.kind === 'narration' ? ' · narration' : ' · title'}</h3>
    {target.kind === 'title' && field('title', 'Title', { max: 160 })}
    {line && <fieldset><legend>This line</legend>
      {field('text', 'Spoken text', { rows: 3, max: 1000 })}
      {field('stageDirection', 'Stage direction', { max: 300, hint: 'a few words, e.g. lächelt' })}
      {field('thoughtWords', 'Thought-cloud words', { max: 60 })}
      {field('thoughtPicture', 'Thought-cloud picture', { max: 200, hint: 'describe it in English; the picture is drawn again' })}
      <div className="deck-group" role="group" aria-label="Reactions"><span className="deck-group-label">Reactions <span className="cycle1-muted">(at most three)</span></span>
        {script.cast.filter(c => values.onStage.includes(c.id) && c.id !== line.speakerId).map(({ id }) => <label key={id} className="deck-inline">{names[id]}
          <select disabled={busy || saving} value={values.reactions[id] || ''} onChange={e => set('reactions', { ...values.reactions, [id]: e.target.value })}>
            <option value="">No reaction</option>{ICONS.map(([icon, label]) => <option key={icon} value={icon}>{label}</option>)}
          </select></label>)}
        {values.onStage.length < 2 && <span className="cycle1-muted"> Nobody else is on stage.</span>}
      </div>
    </fieldset>}
    {scene && <fieldset><legend>Walks in on this slide</legend>
      <div className="deck-group" role="group" aria-label="Walks in"><span className="deck-group-label">Tick who walks in when this slide starts</span>
        {script.cast.filter(c => values.onStage.includes(c.id)).map(({ id }) => <label key={id} className="deck-inline"><input type="checkbox" disabled={busy || saving} checked={values.entering.includes(id)} onChange={() => toggle('entering', id)} /> {names[id]}</label>)}
      </div>
      <p className="cycle1-muted deck-hint">Saved into this version; they walk in on the slide here and in the PowerPoint's Slide Show.</p>
    </fieldset>}
    {scene && <fieldset><legend>This slide's look</legend>
      {field('background', 'Background', { max: 300, hint: 'describe the place in English; the picture is drawn again' })}
      <label>Sitting or standing<select disabled={busy || saving} value={values.pose} onChange={e => set('pose', e.target.value)}><option value="standing">Standing</option><option value="sitting">Sitting</option></select></label>
      <label className="deck-inline"><input type="checkbox" disabled={busy || saving} checked={applyToAll} onChange={e => { setError(''); setApplyToAll(e.target.checked); }} /> Apply to all slides</label>
      <p className="cycle1-muted deck-hint">{applyToAll ? 'The background and sitting or standing go on every slide of the skit.' : 'Only this slide changes. Tick “Apply to all slides” to change every slide.'}</p>
    </fieldset>}
    {scene && <fieldset><legend>The scene “{scene.title}” <span className="cycle1-muted">(every slide of this scene)</span></legend>
      {field('narration', 'Narration', { rows: 2, max: 600, hint: 'empty: no narration slide' })}
      <div className="deck-group" role="group" aria-label="On stage"><span className="deck-group-label">On stage <span className="cycle1-muted">(at most six)</span></span>
        {script.cast.map(s => <label key={s.id} className="deck-inline" title={required.has(s.id) ? `${s.name} speaks or reacts in this scene` : undefined}>
          <input type="checkbox" disabled={busy || saving || (required.has(s.id) && values.onStage.includes(s.id))} checked={values.onStage.includes(s.id)} onChange={() => toggle('onStage', s.id)} /> {s.name}</label>)}
      </div>
    </fieldset>}
    <label>Why did you change it? <span className="cycle1-muted">(optional, goes in the log)</span><input type="text" maxLength={500} disabled={busy || saving} value={note} onChange={e => setNote(e.target.value)} /></label>
    {error && <p role="alert" className="cycle1-error">{error}</p>}
    <div className="cycle1-actions">
      <button type="submit" className="cycle1-primary" disabled={!dirty || busy || saving}>{saving ? 'Saving…' : 'Save changes'}</button>
      <button type="button" disabled={!dirty || saving} onClick={() => { setValues(start); setNote(''); setError(''); setApplyToAll(false); }}>Undo changes</button>
    </div>
  </form>;
}

export default function DeckEditor({ state, api, assetUrl, onState, building, failed, onContinue, onRecord, recordKey }) {
  const { project, script, build } = state;
  const [shown, setShown] = useState(0), [dirty, setDirty] = useState(false), [error, setError] = useState('');
  const [log, setLog] = useState(null), [saves, setSaves] = useState(0);
  const refresh = useCallback(async () => setLog(await api(`/projects/${project.id}/log`)), [api, project.id]);
  // The log follows every new version, whoever made it.
  useEffect(() => { refresh().catch(reason => setError(reason.message)); }, [refresh, project.version]);
  const slide = build?.slides?.[Math.min(shown, (build?.slides?.length || 1) - 1)];
  const onDirty = useCallback(value => setDirty(value), []);
  async function saveSlide(changes, note, applyToAll) {
    const data = await api(`/projects/${project.id}/slides/${slide.key}`, { version: project.version, changes, note, ...(applyToAll ? { applyToAll: true } : {}) });
    onState(data);
    // A walk-in change stays on the same version, so the lists do not follow by themselves.
    if (data.project.version === project.version) { setSaves(n => n + 1); await refresh().catch(() => {}); }
  }
  return <div className="deck-editor">
    {error && <p role="alert" className="cycle1-error">{error}</p>}
    <div className="deck-split">
      <SkitPlayer build={build} assetUrl={assetUrl} building={building} failed={failed} onContinue={onContinue} onShow={setShown} locked={dirty ? 'save or undo the changes on this slide first' : ''} />
      {slide && <SlideForm key={`${slide.key}:${project.version}`} script={script} slideKey={slide.key} slideNumber={shown + 1} busy={false} onSave={saveSlide} onDirty={onDirty} />}
    </div>
    {state.outputs?.mp4 && <VideoMaker project={project} api={api} assetUrl={assetUrl} slidesDone={!!build?.done} disabled={dirty} onMade={() => setSaves(n => n + 1)}
      onRecord={onRecord} recordKey={recordKey} />}
    <VersionList project={project} api={api} assetUrl={assetUrl} onState={onState} onChanged={() => refresh().catch(() => {})} disabled={dirty} refreshKey={saves}
      waitReason={dirty ? 'Save or undo the changes on this slide before going to another version.' : ''} />
    <details className="deck-log" open><summary>Change log</summary>
      {!log ? <p className="cycle1-muted">Loading the log…</p> : !log.entries.length ? <p className="cycle1-muted">No changes yet.</p> : <>
        <button type="button" onClick={() => downloadHtml('skit-change-log.html', skitLogReport(log))}>Download the change log</button>
        <ol reversed aria-label="Change log">{log.entries.map(entry => <li key={entry.id}><span className="cycle1-muted">{when(entry.at)} · {who(entry, log.you)} · v{entry.version}</span><br />{describeEntry(entry)}{entry.note && <em> — {entry.note}</em>}</li>)}</ol>
      </>}
    </details>
  </div>;
}

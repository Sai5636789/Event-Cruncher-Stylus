import React, { useCallback, useEffect, useState } from 'react';
import HoodCard from './HoodCard';

const DEFAULTS = { spinFactor: 1, tipAngle: 45, knockSize: 0.08, showMeter: true, speed: 2, partialAsMass: 0.5, bothSidesMass: 0, oneSidedMass: 0, level: 1, weights: 'off', massCount: 'equal' };
// Rule ON question levels and mass weights (see server/ecsRule/questions.js and weights.js). Uncalibrated options, not decisions.
const LEVELS = [[1, 'Level 1: cube (32 questions: 14 contradiction, 18 complementarity)'], [2, 'Level 2: + dodecahedron (52 questions: 26 + 26)'], [3, 'Level 3: + icosahedron (64 questions: 38 + 26)']];
const WEIGHTS = [['off', 'Off: every contradiction counts 1'], ['golden', 'Golden ratio: dodecahedron questions φ² = 2.618, icosahedron φ = 1.618'],
  ['shared', 'Golden ratio, shared out: same proportions, scaled so the total pull equals the number of contradiction questions (Option A)']];
// Spin factor that gives a student who answers everything the level-1 balance (R 2.31) with golden weights: Option B of the tuning test.
const OPTION_B = { 2: 1.25, 3: 1.49 };
const FACES = ['who', 'what', 'when', 'where', 'why', 'how'];
const KINDS = [['text', 'Text'], ['sources', 'Sources (links)'], ['images', 'Images'], ['video', 'Video']];
const noRequirements = () => Object.fromEntries(FACES.map(face => [face, Object.fromEntries(KINDS.map(([kind]) => [kind, 0]))]));
const blank = () => ({ id: null, name: '', rule: 'off', settings: { ...DEFAULTS }, requirements: noRequirements() });

async function request(path, method, data) {
  const response = await fetch(path, { method, headers: data ? { 'Content-Type': 'application/json' } : undefined, body: data ? JSON.stringify(data) : undefined });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Could not reach the server.');
  return body;
}

// Manager space: the assignments, each with its own rule switch (ON for historical simulations, OFF for the German skits)
// and spin settings. A student's draft is tied to one of them.
export default function AssignmentsAdmin({ disabled, onChange }) {
  const [list, setList] = useState(null), [form, setForm] = useState(null);
  const [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(() => request('/api/admin/assignments', 'GET').then(body => { setList(body.assignments); onChange?.(body.assignments); }).catch(reason => setMessage(reason.message)), [onChange]);
  useEffect(() => { load(); }, [load]);
  const setSetting = (name, value) => setForm(current => ({ ...current, settings: { ...current.settings, [name]: value } }));
  const locked = busy || disabled;

  async function save(event) {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      const payload = { name: form.name, rule: form.rule, settings: form.settings, requirements: form.requirements };
      const body = await (form.id ? request(`/api/admin/assignments/${form.id}`, 'PUT', payload) : request('/api/admin/assignments', 'POST', payload));
      setForm(null); await load(); setMessage(body.newVersion ? `Saved as version ${body.assignment.version}. Students who already started keep the version they started with.` : 'Saved.');
    } catch (reason) { setMessage(reason.message); } finally { setBusy(false); }
  }
  async function newVersion(row) {
    if (!window.confirm(`Start a new version of “${row.name}”? New drafts will use the current corpus map and settings. Students who already started keep version ${row.version}.`)) return;
    setBusy(true); setMessage('');
    try { const body = await request(`/api/admin/assignments/${row.id}/new-version`, 'POST'); await load(); setMessage(`Version ${body.assignment.version} started.`); }
    catch (reason) { setMessage(reason.message); } finally { setBusy(false); }
  }
  const setRequirement = (face, kind, value) => setForm(current => ({ ...current, requirements: { ...current.requirements, [face]: { ...current.requirements[face], [kind]: value } } }));
  async function remove(row) {
    if (!window.confirm(`Remove “${row.name}”? Student drafts using it go back to the defaults. Their work is not deleted.`)) return;
    setBusy(true); setMessage('');
    try { await request(`/api/admin/assignments/${row.id}`, 'DELETE'); await load(); setMessage('Removed.'); }
    catch (reason) { setMessage(reason.message); } finally { setBusy(false); }
  }
  const slider = (name, label, min, max, step, show = v => v) => (
    <label>{label}: {show(form.settings[name])}
      <input type="range" min={min} max={max} step={step} value={form.settings[name]} onChange={event => setSetting(name, Number(event.target.value))} />
    </label>);

  return (<>
    <HoodCard title="Assignments and the rule switch" aria-labelledby="hood-assignments">
      <h2 id="hood-assignments">Assignments and the rule switch</h2>
      <p className="hood-note">An assignment locks when the first student is scored under it (a skit spin or a check). A locked version keeps its rule, scoring settings, requirements and corpus map; changes make a new version.</p>
      <p>Each assignment sets whether the ECS Rule is <strong>ON</strong> (historical simulations: questions by the room-address rule, checked against the corpus map) or <strong>OFF</strong> (German skits: your own questions, checked by Engine 2 with a simple count), plus the spin settings. Each student chooses their course once, the first time they open ECS; after that they only see that course. To change it they send a request, which you accept or reject under Course change requests.</p>
      {list === null ? <p>Loading…</p> : !list.length ? <p>No assignments yet. Drafts without one run with the defaults (Rule OFF).</p> : <ul>
        {list.map(row => <li key={row.id}>
          <strong>{row.name}</strong> · Rule {row.rule.toUpperCase()}{row.rule === 'on' ? ` · level ${row.settings.level || 1}${(row.settings.weights || 'off') !== 'off' ? ` · weights ${row.settings.weights}` : ''}` : ''} · spin factor {row.settings.spinFactor} · tip {row.settings.tipAngle}° · meter {row.settings.showMeter ? 'shown' : 'hidden'} · version {row.version}{row.locked ? ` (locked: ${row.drafts} draft${row.drafts === 1 ? '' : 's'} started)` : ' (open to changes)'}{' '}
          {row.locked && <><button type="button" disabled={locked} onClick={() => newVersion(row)}>Start new version</button>{' '}</>}
          <button type="button" disabled={locked} onClick={() => { setForm({ ...row, settings: { ...DEFAULTS, ...row.settings }, requirements: { ...noRequirements(), ...row.requirements } }); setMessage(''); }}>Edit</button>{' '}
          <button type="button" disabled={locked} onClick={() => remove(row)}>Remove</button>
        </li>)}
      </ul>}
      {!form && <button type="button" disabled={locked} onClick={() => { setForm(blank()); setMessage(''); }}>New assignment</button>}
      {form && <form onSubmit={save} className="hood-assignment-form">
        <label>Name <input type="text" value={form.name} maxLength={80} required onChange={event => setForm({ ...form, name: event.target.value })} /></label>
        <fieldset><legend>Rule</legend>
          <label><input type="radio" name="hood-rule" checked={form.rule === 'off'} onChange={() => setForm({ ...form, rule: 'off' })} /> OFF: German skits</label>{' '}
          <label><input type="radio" name="hood-rule" checked={form.rule === 'on'} onChange={() => setForm({ ...form, rule: 'on' })} /> ON: historical simulations</label>
        </fieldset>
        {slider('spinFactor', 'Spin factor', 0.5, 2, 0.1, v => v.toFixed(1))}
        {slider('tipAngle', 'Tip angle (degrees)', 30, 60, 1)}
        {slider('knockSize', 'Knock size', 0.02, 0.2, 0.01, v => v.toFixed(2))}
        {slider('speed', 'Speed of the spinning top (display only; the physics is the same)', 0.5, 4, 0.5, v => `${v.toFixed(1)}×`)}
        {slider('partialAsMass', 'Strictness: how much “partly done” counts against the student', 0, 1, 0.1, v => v.toFixed(1))}
        {form.rule === 'on' && <>
          {slider('bothSidesMass', 'Rule ON: mass when both sides of a contested question are shown (0 = neutral, 1 = the old Hastings count)', 0, 1, 0.1, v => v.toFixed(1))}
          {slider('oneSidedMass', 'Rule ON: mass when only one side is shown (it is always a gap in the log)', 0, 1, 0.1, v => v.toFixed(1))}
          <label>Question level <select value={form.settings.level} onChange={event => setSetting('level', Number(event.target.value))}>
            {LEVELS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
          <label>Mass weights <select value={form.settings.weights} disabled={form.settings.level === 1} onChange={event => setSetting('weights', event.target.value)}>
            {WEIGHTS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
          <label>Counting contradictions <select value={form.settings.massCount || 'equal'} onChange={event => setSetting('massCount', event.target.value)}>
            <option value="equal">Equal: every room counts the same</option>
            <option value="position">Position: by distance from the Who/What axis</option></select></label>
          <p className="hood-note">Position: Who? is on top and What? at the bottom, so a contradiction on those faces leans on the axis and counts 0; on a side face it counts 1, at a corner 0.82. Both ways are kept until they can be compared.</p>
          <p className="hood-note">{form.settings.level === 1
            ? 'Weights only apply from level 2: level 1 has no dodecahedron or icosahedron questions.'
            : <>Higher levels add contradiction questions, so a complete student’s top is heavier (balance 2.31 at level 1; at level {form.settings.level} {form.settings.level === 2 ? '2.60 with weights off, 1.49 golden' : '1.78 with weights off, 1.04 golden'}). With golden weights, a spin factor of about {OPTION_B[form.settings.level]} restores the level-1 balance (Option B). The corpus map must answer the extra questions. All of these are untested working values.</>}</p>
        </>}
        <label><input type="checkbox" checked={form.settings.showMeter} onChange={event => setSetting('showMeter', event.target.checked)} /> Show students the spinning top and numbers</label>
        <fieldset className="hood-requirements"><legend>Worksheet requirements per face (0 = none)</legend>
          <table><thead><tr><th scope="col">Face</th>{KINDS.map(([kind, label]) => <th key={kind} scope="col">{label}</th>)}</tr></thead>
            <tbody>{FACES.map(face => <tr key={face}><th scope="row">{face[0].toUpperCase() + face.slice(1)}</th>
              {KINDS.map(([kind, label]) => <td key={kind}><input type="number" min="0" max="20" step="1" aria-label={`${face} ${label}`} value={form.requirements[face][kind]}
                onChange={event => setRequirement(face, kind, Math.max(0, Math.min(20, Math.round(Number(event.target.value) || 0))))} /></td>)}</tr>)}</tbody></table>
          <p className="hood-note">Counted automatically: text = paragraphs, sources = distinct web links, images and video = attachments.</p>
        </fieldset>
        {form.locked && <p className="hood-note" role="note">This version is locked because a student has already been scored under it. Changing the rule, scoring settings or requirements saves a new version; students who started keep version {form.version}. The name, whether the top is shown and its speed can still change.</p>}
        <p className="hood-note">Working defaults, not tested values. Under Rule ON students tag their own entries, Engine 2 proposes its own tags, and they settle any difference.</p>
        <div className="hood-actions"><button type="submit" className="hood-primary" disabled={locked}>{busy ? 'Saving…' : 'Save assignment'}</button>{' '}
          <button type="button" disabled={locked} onClick={() => setForm(null)}>Cancel</button></div>
      </form>}
      <span role="status">{message}</span>
    </HoodCard>
    <CourseRequests disabled={disabled} />
  </>);
}

// Students who chose the wrong course ask to move; the instructor accepts (they move, their drafts are kept) or rejects.
export function CourseRequests({ disabled }) {
  const [requests, setRequests] = useState(null), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(() => request('/api/admin/course-requests', 'GET').then(body => setRequests(body.requests || [])).catch(reason => setMessage(reason.message)), []);
  useEffect(() => { load(); }, [load]);
  async function decide(row, decision) {
    setBusy(true); setMessage('');
    try {
      await request(`/api/admin/course-requests/${row.id}`, 'POST', { decision });
      setMessage(decision === 'accept' ? `${row.login} moved to ${row.toName}.` : `Rejected: ${row.login} stays in ${row.fromName}.`);
      await load();
    } catch (reason) { setMessage(reason.message); } finally { setBusy(false); }
  }
  const title = `Course change requests${requests?.length ? ` (${requests.length} waiting)` : ''}`;
  return (
    <HoodCard title={title} aria-labelledby="hood-course-requests">
      <h2 id="hood-course-requests">{title}</h2>
      {requests === null ? <p>Loading…</p> : !requests.length ? <p>No requests waiting.</p> : <ul>
        {requests.map(row => <li key={row.id}>
          <strong>{row.login}</strong>: {row.fromName || 'removed course'} → {row.toName || 'removed course'}
          {row.reason && <> · “{row.reason}”</>} · {new Date(row.createdAt).toLocaleString()}{' '}
          <button type="button" disabled={busy || disabled} onClick={() => decide(row, 'accept')}>Accept</button>{' '}
          <button type="button" disabled={busy || disabled} onClick={() => decide(row, 'reject')}>Reject</button>
        </li>)}
      </ul>}
      <p className="hood-note">Accepting moves the student into the new course: their new drafts start there and their earlier drafts are kept. They see your decision the next time they open ECS.</p>
      <button type="button" disabled={busy} onClick={load}>Refresh</button>{' '}
      <span role="status">{message}</span>
    </HoodCard>
  );
}

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { workspaceFetch } from '../project/workspaceFetch';
import { requestError, whenFree } from '../project/whenFree';
import SpinTop from '../spin/SpinTop';
import EntriesPanel from './EntriesPanel';
import RequirementsChecklist from './RequirementsChecklist';
import { worksheetReport, downloadHtml, EFFECT } from './reportBuilders';
import './reviewPanel.css';

const FACE_LABEL = { who: 'Who', what: 'What', when: 'When', where: 'Where', why: 'Why', how: 'How' };
const VERDICT = { done: 'Done', partial: 'Partly', missing: 'Missing', wrong: 'Wrong' };
const FACE_NAME = FACE_LABEL;
const ATTENTION = ['missing', 'wrong', 'partial'];
// Rule OFF: the room of an item among the 36 (Will Hasty's rule): pure, a pair with a neighbouring face, or inverse.
const roomOf = row => (!row.place || row.place === 'pure' ? `${FACE_LABEL[row.face]} (pure)` : row.place === 'inverse' ? `${FACE_LABEL[row.face]} inverse` : `${FACE_LABEL[row.face]} + ${FACE_LABEL[row.place]}`);
const faceList = names => names.map(name => name + '?').join(', ');

// What the 36-room rule says, as far as the instructor's Report Part 1 lets the student see it (the server has already filtered it).
function TopReport({ top, items = [] }) {
  const report = top.report;
  // The questions still unanswered in each face without a filled room, so the student knows what to add.
  const asks = (top.faces_without_entry || []).map(name => ({ name, list: items.filter(row => row.face === name.toLowerCase() && row.verdict === 'missing').map(row => row.text) })).filter(face => face.list.length);
  return <section className="review-top-report" aria-label="The top">
    {!top.ready_to_generate && <div className="review-error" role="status"><p>Still no filled room in: {faceList(top.faces_without_entry)}. Every face needs one room whose questions are all at least partly answered before you generate the script or Spin.</p>
      {asks.length > 0 && <ul aria-label="Questions to answer">{asks.map(face => <li key={face.name}>{face.name}? {face.list.map(text => `“${text}”`).join(' ')}</li>)}</ul>}</div>}
    {report && <ul>
      {!!report.heavier_toward?.length && <li>The work is heavier toward {faceList(report.heavier_toward)}: the other side needs more.</li>}
      {!!report.places_still_empty?.length && <li>Rooms still empty: {report.places_still_empty.join(' · ')}</li>}
      {!!report.places_with_wrong_facts?.length && <li>Wrong facts ({report.wrong_facts}) in: {report.places_with_wrong_facts.join(' · ')}</li>}
    </ul>}
  </section>;
}

async function call(path, options) {
  const response = await workspaceFetch(path, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw requestError(response.status, body, 'Something went wrong. Please try again.');
  return body;
}
const put = (path, data) => call(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
const post = (path, data) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data ?? {}) });

/**
 * Step III of the workflow for the German skits (Rule OFF): the findings for each worksheet item and the top they set spinning.
 * The student has the final word: this is advice, and changing the worksheets and checking again updates it.
 */
// `checkLocked` is a reason (text) while the check must wait, for example until the skit has been reviewed and approved.
// `runKey` runs one check each time it goes up (each Spin of the skit or narrative workspace). `ranKeyRef` (optional) is the
// parent's record of the last key that ran, so opening the window again never runs the same check twice. `compact` shows
// only the result, without the assignment chooser or the requirements checklist.
// `loadSkitLog` (optional) returns the skit's running log, which the downloaded report then includes.
export default function ReviewPanel({ beforeCheck, autoCheckKey, disabled, checkLocked = '', runKey = 0, ranKeyRef, compact = false, onBusy, loadSkitLog }) {
  const [assignments, setAssignments] = useState([]);
  const [assignment, setAssignment] = useState(null);
  const [mine, setMine] = useState(null);         // the student's own course: once chosen, it cannot be switched here
  const [pending, setPending] = useState({});     // decisions being written: { itemId: { verdict, note } }, saved only with a reason
  const [data, setData] = useState({ result: null, stale: false });
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [waiting, setWaiting] = useState('');
  const [problems, setProblems] = useState([]);
  const autoChecked = useRef(null);

  const load = useCallback(async () => {
    const [list, current, last] = await Promise.all([call('/api/assignments'), call('/api/workspace/assignment'), call('/api/engine2/result')]);
    setAssignments(list.assignments); setMine(list.course || null); setAssignment(current.assignment); setData(last);
    return current.assignment;
  }, []);
  useEffect(() => { let alive = true; load().catch(reason => { if (alive) setError(reason.message); }); return () => { alive = false; }; }, [load]);

  const loadProblems = useCallback(() => call('/api/review/checks').then(body => setProblems(body.problems)).catch(() => setProblems([])), []);
  useEffect(() => { onBusy?.(busy); }, [busy, onBusy]);
  const check = useCallback(async () => {
    setBusy(true); setError('');
    try {
      await beforeCheck?.();                       // make sure the latest worksheet answers are saved
      // Many students checking at once: wait in line (the server keeps the place) instead of failing.
      setData(await whenFree(() => post('/api/engine2/check'), { onWait: message => setWaiting(message) }));
      setWaiting('');
      loadProblems();
    } catch (reason) { setError(reason.message); }
    finally { setBusy(false); setWaiting(''); }
  }, [beforeCheck, loadProblems]);
  const ownRan = useRef(runKey), ranFor = ranKeyRef || ownRan;
  // Rule ON courses have no worksheet check (they tag entries); the key is still marked as run.
  useEffect(() => {
    if (!assignment || runKey === ranFor.current || runKey <= 0) return;
    ranFor.current = runKey;
    if (assignment.rule !== 'on') check();
  }, [runKey, check, assignment, ranFor]);
  useEffect(() => { loadProblems(); }, [loadProblems, autoCheckKey]);

  // The student's own decision on one finding (null goes back to Engine 2's verdict).
  async function decide(row, verdict, note) {
    setBusy(true); setError('');
    try { const body = await put('/api/engine2/override', { itemId: row.id, verdict, note }); setData(current => ({ ...current, result: body.result })); }
    catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  }

  async function choose(event) {
    const id = event.target.value || null;
    setBusy(true); setError('');
    try {
      const response = await call('/api/workspace/assignment', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assignmentId: id }) });
      setAssignment(response.assignment);
      setData(await call('/api/engine2/result'));
    } catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  }

  // A new skit means new worksheets were spun: check them once per skit, when the assignment uses Rule OFF.
  useEffect(() => {
    if (checkLocked || !autoCheckKey || !assignment || assignment.rule !== 'off' || busy || autoChecked.current === autoCheckKey) return;
    if (data.result && !data.stale) { autoChecked.current = autoCheckKey; return; }
    autoChecked.current = autoCheckKey;
    check();
  }, [autoCheckKey, assignment, data, busy, check, checkLocked]);

  const result = data.result, counts = result?.counts;
  const attention = result ? result.items.filter(row => ATTENTION.includes(row.verdict)) : [];
  const byFace = result ? Object.keys(FACE_LABEL).map(face => [face, result.items.filter(item => item.face === face)]).filter(([, rows]) => rows.length) : [];
  return (
    <section className="review-panel" aria-labelledby="review-panel-title">
      <h3 id="review-panel-title">{compact ? 'Engine 2 result' : 'Worksheet check'}</h3>
      {compact && busy && <p className="review-busy" role="status">Engine 2 is reading your worksheets and your skit…</p>}
      {compact && !busy && !result && !error && assignment?.rule !== 'on' && <p className="review-note">Your report appears here after the Spin. Press <strong>Check again</strong> to make it now.</p>}
      {!compact && mine && assignment && <p className="review-assignment">Course: <strong>{assignment.name}</strong> — Rule {assignment.rule.toUpperCase()}</p>}
      {!compact && !mine && <label className="review-assignment">Assignment{' '}
        <select value={assignment?.id || ''} onChange={choose} disabled={busy || disabled || !assignment}>
          <option value="">No assignment (default, Rule OFF)</option>
          {assignments.map(row => <option key={row.id} value={row.id}>{row.name} — Rule {row.rule.toUpperCase()}</option>)}
        </select>
      </label>}
      {!compact && assignment && <RequirementsChecklist refreshKey={`${assignment.id}:${assignment.version}:${data.result?.checkedAt || ''}`} />}
      {assignment?.rule === 'on' && <EntriesPanel disabled={disabled || busy} />}
      {!compact && assignment?.rule !== 'on' && <p className="review-note">The check reads your worksheets against the instructor's questions and material. It is advice: you decide what to change, then check again.</p>}
      {assignment?.rule !== 'on' && <div className="review-actions">
        {!compact && <button type="button" onClick={check} disabled={busy || disabled || !assignment || !!checkLocked} title={checkLocked || undefined}>{busy ? 'Checking…' : result ? 'Check again' : 'Check my worksheets'}</button>}
        {compact && <button type="button" onClick={check} disabled={busy || disabled || !assignment} title="Check your worksheets and your draft as it is now, with your edits">{busy ? 'Checking…' : 'Check again'}</button>}
        {checkLocked && <span className="review-stale" role="status">{checkLocked}</span>}
        {data.stale && result && <span className="review-stale" role="status">Your worksheets or settings changed since this check.</span>}
      </div>}
      {error && <p role="alert" className="review-error">{error}</p>}
      {waiting && <p role="status" className="review-waiting">{waiting}</p>}
      {assignment?.rule !== 'on' && result && counts && <>
        {result.skit && <p className="review-stamp" role="status">{data.reused ? 'Same result as before' : 'New check made'}: Engine 2 read your skit <strong>version {result.skit.version}</strong> ({result.skit.lines} lines) and your worksheets · {new Date(result.checkedAt).toLocaleTimeString()}</p>}
        {!result.skit && <p className="review-stamp" role="status">Engine 2 read your worksheets only (no skit saved) · {new Date(result.checkedAt).toLocaleTimeString()}</p>}
        {data.decisionsCleared > 0 && <p className="review-note" role="status">Your {data.decisionsCleared} earlier decision{data.decisionsCleared === 1 ? ' was' : 's were'} about the previous check, so {data.decisionsCleared === 1 ? 'it was' : 'they were'} cleared. These are Engine 2’s new verdicts; overrule any of them again with a reason.</p>}
        {data.reused && <p className="review-note" role="status">Nothing changed since your last check (worksheets, skit and instructor material), so this is the same result. Edit your draft, then press <strong>Check again</strong> for a new one.</p>}
        <p className="review-counts" role="status">{counts.done} done · {counts.partial} partly · {counts.missing} missing · {counts.wrong} wrong</p>
        {result.assignment.settings.showMeter
          ? (result.top ? <SpinTop rule={result.top} settings={result.assignment.settings} label="Your worksheet check" />
            : <SpinTop mass={counts.mass} links={counts.links} knocks={counts.knocks} settings={result.assignment.settings} label="Your worksheet check" />)
          : <p className="review-note">Your instructor has hidden the spinning top for this assignment. The findings below still apply.</p>}
        {result.top && <TopReport top={result.top} items={result.items} />}
        {result.detail === 'hints' && <p className="review-note">Your instructor shows hints: which points to look at again, without Engine 2’s explanation.</p>}
        {result.detail === 'off' && <p className="review-note">Your instructor has turned off the findings for this course. The top still shows how your worksheets did.</p>}
        <div className="review-findings">
          {!!attention.length && <section className="review-attention" aria-label="Needs attention"><h4>Needs attention ({attention.length})</h4>
            <ul>{attention.map(row => <li key={row.id}><span className={`review-badge review-${row.verdict}`}>{VERDICT[row.verdict]}</span> {FACE_NAME[row.face]}: <span className="review-item">{row.text}</span></li>)}</ul></section>}
          {byFace.map(([face, rows]) => <section key={face}><h4>{FACE_LABEL[face]}</h4><ul>
            {rows.map(row => <li key={row.id} className={ATTENTION.includes(row.verdict) ? 'review-flag' : undefined}>
              <span className={`review-badge review-${row.verdict}`}>{VERDICT[row.verdict]}</span> <span className="review-item">{row.text}</span>
              <p className="review-finding">{row.finding ?? (ATTENTION.includes(row.verdict) ? 'Look at this point again.' : '')} <small>({result.top ? `room ${roomOf(row)}` : EFFECT[row.effect]})</small></p>
              <div className="review-decide">
                {(() => {
                  const draft = pending[row.id], shown = draft ? draft.verdict : (row.overridden ? row.verdict : ''), reason = draft ? draft.note : (row.note || '');
                  const engine = row.engineVerdict || row.verdict, clear = () => setPending(current => { const { [row.id]: dropped, ...rest } = current; return rest; });
                  const ready = !draft || (draft.verdict !== engine && draft.note.trim().length >= 5);
                  return <>
                    <label>Your decision{' '}
                      <select value={shown} disabled={busy || disabled} onChange={event => {
                        const value = event.target.value;
                        if (!value || value === engine) { clear(); if (row.overridden) decide(row, null, ''); }
                        else setPending(current => ({ ...current, [row.id]: { verdict: value, note: reason } }));
                      }}>
                        <option value="">Engine 2’s verdict ({VERDICT[engine]})</option>
                        {Object.entries(VERDICT).filter(([key]) => key !== engine).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                      </select>
                    </label>
                    {shown && <label>Reason (required){' '}<input type="text" maxLength={300} value={reason} disabled={busy || disabled} placeholder="Why do you disagree with Engine 2?"
                      onChange={event => setPending(current => ({ ...current, [row.id]: { verdict: shown, note: event.target.value } }))} /></label>}
                    {draft && <><button type="button" disabled={busy || disabled || !ready} title={ready ? undefined : 'Write at least 5 characters explaining your decision.'}
                      onClick={async () => { await decide(row, draft.verdict, draft.note.trim()); clear(); }}>Save decision</button>{' '}
                      <button type="button" disabled={busy || disabled} onClick={clear}>Cancel</button></>}
                  </>;
                })()}
              </div>
            </li>)}
          </ul></section>)}
        </div>
      </>}
      {assignment?.rule !== 'on' && !!problems.length && <section className="review-attention" aria-label="Links and images"><h4>Links and images ({problems.length})</h4>
        <p className="review-note">Checked on this device and the server only; links are not opened.</p>
        <ul>{problems.map((row, index) => <li key={index}><span className="review-badge review-missing">{row.kind}</span> {FACE_LABEL[row.face]}: <span className="review-item">{row.subject}</span>. {row.problem}</li>)}</ul></section>}
      {assignment?.rule !== 'on' && result && <div className="review-actions"><button type="button" disabled={busy} onClick={async () => downloadHtml('worksheet-check-report.html', worksheetReport(result, problems, undefined, await loadSkitLog?.().catch(() => null)))}>Download report</button></div>}
    </section>
  );
}

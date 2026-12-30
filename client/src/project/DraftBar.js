import React, { useEffect, useState } from 'react';
import { workspaceFetch } from './workspaceFetch';
import { createDraft, openDraft } from './recordingTab';
import { typeName } from './SimulationTypeMenu';

async function json(path, options) {
  const response = await workspaceFetch(path, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Something went wrong. Please try again.');
  return body;
}

// A student belongs to one course. Until they choose it the bar asks for it (once); afterwards it only shows that course,
// lists the drafts in it, and starts new drafts in it.
export default function DraftBar({ drafts, current }) {
  const [courses, setCourses] = useState([]);
  const [mine, setMine] = useState(undefined);          // the student's course id; null = not chosen yet; undefined = loading
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [others, setOthers] = useState([]);              // courses the student can ask to move to
  const [request, setRequest] = useState(null);          // their waiting request, or an unread decision
  const [asking, setAsking] = useState(false), [target, setTarget] = useState(''), [reason, setReason] = useState('');
  const draft = drafts.find(item => item.id === current);
  useEffect(() => {
    json('/api/assignments').then(data => { setCourses(data.assignments || []); setMine(data.course || null); setOthers(data.otherCourses || []); }).catch(() => setMine(null));
    json('/api/workspace/course-request').then(data => setRequest(data.request)).catch(() => {});
  }, []);

  // The open draft must be in the student's course: one with no course joins it; one from another course is swapped
  // for the latest draft in the student's course (or a new one).
  useEffect(() => {
    if (!mine || busy) return;
    if (!draft?.course) { setBusy(true); choose(mine, false); return; }
    if (draft.course.id !== mine) {
      const other = drafts.find(item => item.course?.id === mine);
      if (other) openDraft(other.id); else { setBusy(true); start(); }
    }
  }, [mine]); // eslint-disable-line react-hooks/exhaustive-deps

  async function choose(id, ask = true) {
    const name = courses.find(item => item.id === id)?.name || 'this course';
    if (ask && !window.confirm(`Your course is ${name}?\n\nYou choose your course only once. All your drafts will be in ${name}.`)) return;
    setBusy(true); setError('');
    try {
      await json('/api/workspace/assignment', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assignmentId: id }) });
      // The criteria and checks follow the course, so reload to show the right ones.
      window.location.reload();
    } catch (reason) { setError(reason.message); setBusy(false); }
  }
  async function start() {
    setBusy(true); setError('');
    try { const created = await createDraft(''); openDraft(created.id); }
    catch (reason) { setError(reason.message); setBusy(false); }
  }
  // Asking to change course: the instructor accepts or rejects it in Under the Hood.
  async function sendRequest(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      await json('/api/workspace/course-request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assignmentId: target, reason }) });
      setRequest({ status: 'pending', toName: others.find(item => item.id === target)?.name });
      setAsking(false); setTarget(''); setReason('');
    } catch (reason) { setError(reason.message); } finally { setBusy(false); }
  }
  async function clearRequest() {
    setBusy(true); setError('');
    try { await json('/api/workspace/course-request', { method: 'DELETE' }); setRequest(null); }
    catch (reason) { setError(reason.message); } finally { setBusy(false); }
  }
  const course = courses.find(item => item.id === mine);
  const inCourse = mine ? drafts.filter(item => item.course?.id === mine || item.id === current) : drafts;
  return (
    <section className="ecs-draftbar" aria-label="Your drafts and course">
      {mine === null && courses.length > 0
        ? <label>Your course{' '}
            <select value="" disabled={busy} onChange={event => event.target.value && choose(event.target.value)}>
              <option value="">Choose your course…</option>
              {courses.map(item => <option key={item.id} value={item.id}>{item.name}{item.type ? ` · ${typeName(item.type)}` : ""}</option>)}
            </select>
          </label>
        : (course || mine === null) && <>
            <label>Draft{' '}
              <select value={current} onChange={event => openDraft(event.target.value)}>
                {inCourse.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
              </select>
            </label>
            {course && <strong className="ecs-draftbar-course" title="All your drafts are in your course">Course: {course.name}{course.type ? ` · ${typeName(course.type)}` : ''}</strong>}
            <button type="button" disabled={busy} onClick={start}>New draft</button>
            {course && others.length > 0 && !request && !asking && <button type="button" disabled={busy} onClick={() => setAsking(true)}>Change course</button>}
          </>}
      {asking && <form className="ecs-draftbar-request" onSubmit={sendRequest}>
        <label>Move to{' '}
          <select value={target} required onChange={event => setTarget(event.target.value)}>
            <option value="">Choose a course…</option>
            {others.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <input type="text" value={reason} maxLength={300} placeholder="Why? (optional)" aria-label="Why you want to change course" onChange={event => setReason(event.target.value)} />
        <button type="submit" disabled={busy || !target}>Ask my instructor</button>
        <button type="button" disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
      </form>}
      {request?.status === 'pending' && <span className="ecs-draftbar-note" role="status">Waiting for your instructor to approve the move to {request.toName}.{' '}
        <button type="button" disabled={busy} onClick={clearRequest}>Withdraw</button></span>}
      {request && request.status !== 'pending' && <span className="ecs-draftbar-note" role="status">
        {request.status === 'accepted' ? `Your instructor moved you to ${request.toName}.` : `Your instructor declined the move to ${request.toName}. You stay in ${request.fromName}.`}{' '}
        <button type="button" disabled={busy} onClick={clearRequest}>OK</button></span>}
      {error && <span role="alert" className="ecs-draftbar-error">{error}</span>}
    </section>
  );
}

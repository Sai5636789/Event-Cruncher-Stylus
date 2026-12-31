import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { workspaceFetch } from './workspaceFetch';
import { createDraft, openDraft, renameDraft } from './recordingTab';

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
  const [titles, setTitles] = useState({});             // names changed here, by draft id, until the next load
  const [naming, setNaming] = useState(null);            // the new name being typed, or null when not renaming
  // The page's top bar, when it has one: the course name goes beside the logo and "Change course" into its menu.
  const [topbar, setTopbar] = useState(null);
  useEffect(() => {
    const find = () => { const bar = document.querySelector('header.topbar'); if (bar?.querySelector('.topbar-right .menu-dropdown')) { setTopbar(bar); return true; } return false; };
    if (find()) return undefined;
    const watch = new MutationObserver(() => { if (find()) watch.disconnect(); });
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  const [listOpen, setListOpen] = useState(false);       // the ▾ list of drafts
  const names = useRef(null);
  const nameStep = useRef('');                           // 'saving' or 'cancelled', so a blur after Enter or Esc does nothing more
  // The list closes on a click elsewhere or Esc.
  useEffect(() => {
    if (!listOpen) return undefined;
    const away = event => { if (!names.current?.contains(event.target)) setListOpen(false); };
    const key = event => { if (event.key === 'Escape') setListOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key); };
  }, [listOpen]);
  const draft = drafts.find(item => item.id === current);
  const titleOf = item => titles[item.id] || item.title;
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
  // Renaming the open draft: the name shown in the list (1–80 characters).
  async function rename(event) {
    event?.preventDefault();
    if (naming === null || nameStep.current) return;
    const title = naming.trim();
    if (!title) { setError('Give the draft a name.'); return; }
    if (title === titleOf(draft)) { setNaming(null); return; }
    nameStep.current = 'saving'; setBusy(true); setError('');
    try { await renameDraft(current, title); setTitles(list => ({ ...list, [current]: title })); setNaming(null); }
    catch (reason) { setError(reason.message); } finally { setBusy(false); nameStep.current = ''; }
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
  const canMove = course && others.length > 0 && !request && !asking;
  const inCourse = mine ? drafts.filter(item => item.course?.id === mine || item.id === current) : drafts;
  return (
    <section className="ecs-draftbar" aria-label="Your drafts and course">
      {mine === null && courses.length > 0
        ? <label>Your course{' '}
            <select value="" disabled={busy} onChange={event => event.target.value && choose(event.target.value)}>
              <option value="">Choose your course…</option>
              {courses.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
        : (course || mine === null) && <>
            <span className="ecs-draftbar-drafts" ref={names}>
              {naming === null
                ? <span className="ecs-draft-name" role="button" tabIndex={0} title="Double-click to rename this draft" aria-label={`Draft: ${draft ? titleOf(draft) : ''}. Press Enter to rename.`}
                    onDoubleClick={() => { if (!busy && draft) { nameStep.current = ''; setError(''); setNaming(titleOf(draft)); } }}
                    onKeyDown={event => { if (event.key === 'Enter' && !busy && draft) { event.preventDefault(); nameStep.current = ''; setError(''); setNaming(titleOf(draft)); } }}>{draft ? titleOf(draft) : ''}</span>
                : <form className="ecs-draftbar-rename" onSubmit={rename}>
                    <input type="text" aria-label="Draft name" value={naming} maxLength={80} autoFocus disabled={busy} onChange={event => setNaming(event.target.value)}
                      onBlur={() => rename()} onKeyDown={event => { if (event.key === 'Escape') { nameStep.current = 'cancelled'; setNaming(null); setError(''); } }} />
                  </form>}
              <button type="button" className="ecs-draft-icon" aria-label="Switch draft" aria-haspopup="menu" aria-expanded={listOpen} title="Your drafts" disabled={busy} onClick={() => setListOpen(open => !open)}>▾</button>
              <button type="button" className="ecs-draft-icon" aria-label="New draft" title="New draft" disabled={busy} onClick={start}>＋</button>
              {listOpen && <ul className="ecs-draft-list" role="menu" aria-label="Your drafts">
                {inCourse.map(item => <li key={item.id} role="none"><button type="button" role="menuitem" aria-current={item.id === current ? 'true' : undefined}
                  onClick={() => { setListOpen(false); if (item.id !== current) openDraft(item.id); }}>{titleOf(item)}</button></li>)}
              </ul>}
            </span>
            {course && (topbar ? createPortal(<span className="ecs-topbar-course" title="Your course">{course.name}</span>, topbar)
              : <strong className="ecs-draftbar-course" title="Your course">{course.name}</strong>)}
            {canMove && !topbar && <button type="button" disabled={busy} onClick={() => setAsking(true)}>Change course</button>}
            {canMove && topbar && createPortal(<button type="button" className="menu-item ecs-menu-button" role="menuitem" disabled={busy} onClick={() => setAsking(true)}>Change course</button>,
              topbar.querySelector('.topbar-right .menu-dropdown'))}
          </>}
      {(asking || request || error) && <div className="ecs-draftbar-panel">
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
      </div>}
    </section>
  );
}

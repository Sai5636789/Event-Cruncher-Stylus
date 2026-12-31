import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import logo from '../ECS_logo6.png';
import CorpusFiles from './CorpusFiles';
import HoodCard from './HoodCard';
import AssignmentsAdmin from './AssignmentsAdmin';
import SimulationTypeMenu from './SimulationTypeMenu';
import CorpusMapAdmin from './CorpusMapAdmin';
import { fetchGuidance, GuidanceList } from './WorksheetGuidance';
import { courseHeaders, getCourse, setCourse } from './courseScope';

const faces = ['who', 'what', 'where', 'when', 'how', 'why'];
const faceLabel = face => face[0].toUpperCase() + face.slice(1);
// Rule OFF, 36 rooms (Will Hasty's rule, server/ecsRule/scube36): each criterion sits in a room of its face. Pure is the face alone,
// a neighbour pairs it with another face (never itself or its opposite), inverse is the face turned around.
const OPPOSITE = { who: 'what', what: 'who', where: 'when', when: 'where', how: 'why', why: 'how' };
const roomsOf = face => ['pure', ...['who', 'what', 'when', 'where', 'why', 'how'].filter(other => other !== face && other !== OPPOSITE[face]), 'inverse'];
const roomLabel = (face, place) => (place === 'pure' ? `${faceLabel(face)} (pure)` : place === 'inverse' ? `${faceLabel(face)} inverse` : `${faceLabel(face)} + ${faceLabel(place)}`);

async function requestSettings({ data, signal } = {}) {
  const response = await fetch('/api/admin/project-settings', {
    method: data ? 'PUT' : 'GET',
    headers: courseHeaders(data ? { 'Content-Type': 'application/json' } : {}),
    signal,
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Could not access project settings.');
  return result;
}

async function restoreDefaultSet() {
  const response = await fetch('/api/admin/project-settings', { method: 'DELETE', headers: courseHeaders() });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Could not switch this course back to the default set.');
  return result;
}

async function clearAllStudents() {
  const typed = window.prompt('This permanently deletes EVERY student\'s worksheet answers, Spin drafts, recordings, and all generated audio, PPTX and MP4 files. Student accounts and your settings are kept.\n\nType CLEAR ALL STUDENTS to continue.');
  if (typed === null) return 'Cancelled.';
  if (typed.trim() !== 'CLEAR ALL STUDENTS') return 'Not cleared: the confirmation text did not match.';
  const response = await fetch('/api/admin/reset-all-students', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: 'CLEAR ALL STUDENTS' }) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) return result.error || 'Could not clear the students\' data.';
  return `Cleared. Removed ${result.files} generated file${result.files === 1 ? '' : 's'} and ${Object.values(result.removed || {}).reduce((sum, n) => sum + n, 0)} saved records.`;
}

export default function UnderTheHood() {
  const [wipeStatus, setWipeStatus] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [project, setProject] = useState(null);
  const [settings, setSettings] = useState(null);
  const [revision, setRevision] = useState(0);
  const [face, setFace] = useState('who');
  const [busy, setBusy] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [generating, setGenerating] = useState(false);
  const [generationError, setGenerationError] = useState('');
  const [fileIds, setFileIds] = useState([]);
  const [suggestions, setSuggestions] = useState(null);
  // Regenerate one criterion: the one being rewritten, and the replacements waiting for Keep or Discard (by criterion id).
  const [regenerating, setRegenerating] = useState(null);
  const [replacements, setReplacements] = useState({});
  const [regenNotes, setRegenNotes] = useState({});   // a Regenerate message, shown under its own criterion
  const [notices, setNotices] = useState([]);
  const [course, setCourseState] = useState(getCourse);
  const [courses, setCourses] = useState([]);
  const [coursesSaved, setCoursesSaved] = useState(0);   // a course saved outside the Assignments card: it reloads its list
  const [inherited, setInherited] = useState(false);
  const [ownCopies, setOwnCopies] = useState([]);
  const locked = busy || generating || !!regenerating;
  // Rooms belong to Rule OFF (the default set, with no course chosen, is Rule OFF too). Rule ON places entries through the corpus map.
  const ruleOff = (courses.find(item => item.id === course)?.rule || 'off') === 'off';

  const gotCourses = useCallback(list => {
    setCourses(list || []);
    // A remembered course that was removed falls back to the default set.
    if (getCourse() && !(list || []).some(item => item.id === getCourse())) { setCourse(''); setCourseState(''); }
  }, []);

  function chooseCourse(id) {
    if (dirty && !window.confirm('You have unsaved changes for this course. Switch anyway and discard them?')) return;
    setCourse(id);
    setCourseState(id);
    setDirty(false);
    setPreview(null);
    setSuggestions(null);
    setReplacements({});
    setRegenNotes({});
    setFileIds([]);
    setMessage('');
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setError('');
    requestSettings({ signal }).then(result => {
      if (signal.aborted) return;
      setProject(result.project);
      setSettings({ criteriaInstructions: '', generation: { questions: 2, descriptions: 1 }, ...result.settings });
      setRevision(result.revision);
      setInherited(!!result.inherited);
      setOwnCopies(result.ownCopies || []);
    }).catch(reason => {
      if (!signal.aborted) setError(reason.message);
    }).finally(() => {
      if (!signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [attempt, course]);

  async function submit(event) {
    event.preventDefault();
    if (!settings || !dirty || locked) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const cleanedSettings = {
        ...settings,
        criteria: Object.fromEntries(faces.map(name => [
          name,
          settings.criteria[name].filter(entry => entry.text.trim()),
        ])),
        vocabulary: settings.vocabulary.filter(entry => entry.term.trim()).map(entry => ({ ...entry, notes: '' })),
      };
      const result = await requestSettings({ data: { settings: cleanedSettings, revision } });
      setProject(result.project);
      setSettings({ criteriaInstructions: '', generation: { questions: 2, descriptions: 1 }, ...result.settings });
      setRevision(result.revision);
      setInherited(false);
      setDirty(false);
      setPreview(null);
      setMessage('Settings saved.');
    } catch (reason) {
      setError(reason.message);
    } finally {
      setBusy(false);
    }
  }

  function change(update) {
    setSettings(current => ({ ...current, ...update(current) }));
    setDirty(true);
    setMessage('');
  }

  function changeCriteria(edit) {
    change(current => ({
      criteria: { ...current.criteria, [face]: edit(current.criteria[face]) },
    }));
  }

  async function previewSaved() {
    setError('');
    try {
      setPreview(await fetchGuidance(undefined, getCourse()));
    } catch (reason) {
      setError(reason.message);
    }
  }

  async function generate() {
    if (locked) return;
    setGenerationError('');
    if (!validCounts) {
      setGenerationError('Choose a total of 1–12 questions and descriptive sentences per worksheet.');
      return;
    }
    if (!settings.sourceMaterial.trim() && !fileIds.length) {
      setGenerationError('Add corpus text or tick the checkbox beside an uploaded file. For images, also describe the intended topic or scene in the corpus text so relevance can be checked.');
      return;
    }
    if (!emptyFaces.length) {
      setGenerationError('All six worksheets have criteria. Use Regenerate on one criterion, or clear a worksheet to generate it again.');
      return;
    }
    setGenerating(true);
    setError('');
    setMessage('');
    setNotices([]);
    try {
      const response = await fetch('/api/admin/project-settings/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: generationSettings(), fileIds }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 422) setSuggestions(null);
        throw new Error(data.error || 'Could not generate criteria.');
      }
      setSuggestions(data.criteria);
      setNotices(data.notices || []);
      setFace((data.faces || emptyFaces)[0] || 'who');
      setMessage('Suggestions are ready. Keep or discard them, edit your criteria, then save to update the worksheets.');
      document.getElementById('hood-criteria')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    } catch (reason) { setGenerationError(reason instanceof SyntaxError ? 'Could not read the server response. Please try again.' : reason.message); }
    finally { setGenerating(false); }
  }

  // What Generate and Regenerate send: the criteria and vocabulary as they are on the page, blanks left out.
  function generationSettings() {
    return {
      ...settings,
      criteria: Object.fromEntries(faces.map(name => [name, settings.criteria[name].filter(entry => entry.text.trim())])),
      vocabulary: settings.vocabulary.filter(entry => entry.term.trim()).map(entry => ({ ...entry, notes: '' })),
    };
  }

  // One criterion at a time: Engine 1 suggests one replacement of the same kind; nothing changes until Keep.
  const noteFor = (id, text) => setRegenNotes(current => { const next = { ...current }; if (text) next[id] = text; else delete next[id]; return next; });
  async function regenerate(entry) {
    if (locked) return;
    if (!settings.sourceMaterial.trim() && !fileIds.length) {
      noteFor(entry.id, 'Add corpus text, or tick the checkbox beside an uploaded file in the Corpus Space, then regenerate.');
      return;
    }
    setRegenerating(entry.id);
    noteFor(entry.id, '');
    try {
      const response = await fetch('/api/admin/project-settings/regenerate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: generationSettings(), fileIds, face, criterionId: entry.id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not regenerate this criterion.');
      setReplacements(current => ({ ...current, [entry.id]: data.suggestion }));
    } catch (reason) {
      noteFor(entry.id, reason instanceof SyntaxError ? 'Could not read the server response. Please try again.' : reason.message);
    } finally { setRegenerating(null); }
  }

  function keepReplacement(entry) {
    const replacement = replacements[entry.id];
    changeCriteria(rows => rows.map(row => (row.id === entry.id ? { ...row, text: replacement.text } : row)));
    discardReplacement(entry.id);
  }
  const discardReplacement = id => setReplacements(current => { const next = { ...current }; delete next[id]; return next; });

  function keepSuggestions(rows) {
    const existing = settings.criteria[face];
    const free = 12 - existing.length;
    if (rows.length > free) { setError(`There is room for ${free} more criteria in ${faceLabel(face)}. Remove an entry or keep suggestions individually.`); return; }
    changeCriteria(current => [...current, ...rows.map(({ id, text }) => ({ id, text, visible: true }))]);
    setSuggestions(current => ({ ...current, [face]: current[face].filter(row => !rows.some(item => item.id === row.id)) }));
    setError('');
  }

  const emptyFaces = settings ? faces.filter(name => !settings.criteria[name].some(entry => entry.text.trim())) : [];
  const narrativeCourse = courses.find(item => item.id === course)?.settings?.simulationType === 1;
  const entries = settings?.criteria[face] || [];
  const pending = suggestions?.[face] || [];
  const counts = settings?.generation || { questions: 2, descriptions: 1 };
  const validCounts = Number.isInteger(counts.questions) && Number.isInteger(counts.descriptions) && counts.questions >= 0 && counts.descriptions >= 0 && counts.questions + counts.descriptions >= 1 && counts.questions + counts.descriptions <= 12;

  return (
    <div className="hood-page">
      <header className="hood-header">
        <Link to="/landing-page" aria-label="ECS landing page"><img src={logo} alt="" /></Link>
        <Link to="/levels/cosmos">Open ECS</Link>
      </header>
      <main className="hood-main">
        <h1>Under the Hood</h1>
        <p className="hood-project">Project · {project?.name || 'ECS Workspace'}</p>
        <section className="hood-course" aria-label="Course you are editing">
          <label htmlFor="hood-course">Course you are editing</label>
          <select id="hood-course" value={course} onChange={event => chooseCourse(event.target.value)} disabled={locked}>
            <option value="">Default set (new courses start from this)</option>
            {courses.map(item => <option key={item.id} value={item.id}>{item.name} · Rule {item.rule.toUpperCase()}</option>)}
          </select>
          {!courses.length && <p className="hood-course-banner">No courses yet. Scroll down to <strong>Assignments and the rule switch</strong> and add one (for example “German Online Skit” with Rule OFF, or “MEM 3510” with Rule ON). It will then appear in this list.</p>}
          <p className="hood-course-banner" role="status">
            {course
              ? <>Editing <strong>{courses.find(item => item.id === course)?.name || 'this course'}</strong>. Criteria, reference material, spin options and the corpus map below apply to this course only.{inherited ? ' It has not been saved yet, so it shows the default set; saving makes it its own.' : ''}</>
              : <>Editing the <strong>default set</strong>. Courses that have not saved their own content use it, and it is the starting point for every new course.</>}
          </p>
          {!course && courses.some(item => ownCopies.includes(item.id)) && (
            <p className="hood-course-warning" role="note">
              Changes here do <strong>not</strong> reach {courses.filter(item => ownCopies.includes(item.id)).map(item => item.name).join(', ')}: {ownCopies.length === 1 ? 'that course has' : 'those courses have'} their own saved criteria. Choose the course above to change its worksheets, or open it and press <strong>Use the default set again</strong>.
            </p>
          )}
          {course && !inherited && (
            <p className="hood-course-banner">
              This course keeps its own criteria, so changes to the default set do not reach it.{' '}
              <button type="button" disabled={locked || busy} onClick={async () => {
                if (!window.confirm('Delete this course\'s own criteria, source text and worksheet options, and use the default set again? Reference files, spin options and the corpus map are kept.')) return;
                try { await restoreDefaultSet(); setMessage('This course now uses the default set.'); setAttempt(value => value + 1); }
                catch (reason) { setError(reason.message); }
              }}>Use the default set again</button>
            </p>
          )}
        </section>
        <SimulationTypeMenu key={course || "default"} course={courses.find(item => item.id === course) || null} disabled={locked}
          onSaved={saved => { setCourses(list => list.map(item => (item.id === saved.id ? { ...item, ...saved } : item))); setCoursesSaved(n => n + 1); }} />
        <p className="hood-intro">Build worksheet criteria from your corpus. Review and edit every suggestion before sharing it with students.</p>
        <form onSubmit={submit}>
          {error && <p className="hood-error" role="alert">{error}</p>}
          {!settings ? (
            <section className="hood-card hood-access" aria-label="Project settings">
              {busy ? <p role="status">Loading settings…</p> : (
                <button type="button" onClick={() => setAttempt(value => value + 1)}>Try again</button>
              )}
            </section>
          ) : (
            <>
              <fieldset className="hood-fields" disabled={locked}>
                <HoodCard title="Corpus Space">
                  <div className="hood-section-label">01 · Reference material</div>
                  <h2><label htmlFor="hood-source">Corpus Space</label></h2>
                  <p>Add the texts, dialogue, scene descriptions, or assignment context that the 5W1H criteria should draw on.</p>
                  <textarea id="hood-source" rows={7} maxLength={12000} value={settings.sourceMaterial}
                    onChange={event => {
                      const sourceMaterial = event.target.value;
                      change(() => ({ sourceMaterial }));
                    }} />
                  <CorpusFiles key={course} courseName={course ? courses.find(item => item.id === course)?.name || 'this course' : ''} disabled={locked} selected={fileIds} onSelect={setFileIds} onError={setError} />
                  <details className="hood-corpus-files"><summary id="hood-vocabulary">Vocabulary</summary>
                  <p className="hood-help">Optional words and phrases to guide criteria and skit generation.</p>
                  {!settings.vocabulary.length && <p>No vocabulary entries yet.</p>}
                  {settings.vocabulary.map((entry, index) => (
                    <div className="hood-entry hood-vocabulary-row" key={entry.id}>
                      <label>
                        <input maxLength={100} placeholder="Vocabulary" aria-label={`Vocabulary word ${index + 1}`} value={entry.term} onChange={event => {
                          const term = event.target.value;
                          change(current => ({ vocabulary: current.vocabulary.map(row => row.id === entry.id ? { ...row, term } : row) }));
                        }} />
                      </label>
                      <button type="button" aria-label={`Remove vocabulary entry ${index + 1}`}
                        onClick={() => change(current => ({ vocabulary: current.vocabulary.filter(row => row.id !== entry.id) }))}>Remove</button>
                    </div>
                  ))}
                  <button type="button" disabled={settings.vocabulary.length >= 30} onClick={() => {
                    const id = crypto.randomUUID();
                    change(current => ({ vocabulary: [...current.vocabulary, { id, term: '', notes: '' }] }));
                  }}>Add vocabulary</button>
                  </details>
                </HoodCard>
                <HoodCard title="Prompt window" className="hood-prompts" aria-labelledby="hood-prompts">
                  <div className="hood-section-label">02 · Prompts</div>
                  <h2 id="hood-prompts">Prompt window</h2>
                  <p className="hood-help">Instructor-only prompts that go with the Corpus Space. Students never see them. Save settings to keep them.</p>
                  <label htmlFor="hood-criteria-instructions">For the criteria</label>
                  <p id="hood-mini-prompt-help" className="hood-help">What the 5W1H criteria should focus on, the language level, or the question style. Used by Generate and Regenerate, for all six worksheets.</p>
                  <textarea id="hood-criteria-instructions" rows={3} maxLength={4000}
                    aria-describedby="hood-mini-prompt-help" value={settings.criteriaInstructions}
                    placeholder="For example: Use A2 German. Focus on the travelers and their journey to Berlin. Keep each question in its correct 5W1H category."
                    onChange={event => { const criteriaInstructions = event.target.value; change(() => ({ criteriaInstructions })); }} />
                  <label htmlFor="hood-instructions">{narrativeCourse ? 'For the narrative' : 'For the script and draft'}</label>
                  <p id="hood-instructions-help" className="hood-help">{narrativeCourse ? 'The language level, tone and grammar for the narrative the Spin writes.' : 'The language level, tone and grammar for Generate Script and the skit the Spin writes.'}</p>
                  <textarea id="hood-instructions" rows={5} maxLength={4000} aria-describedby="hood-instructions-help" value={settings.adminInstructions}
                    onChange={event => {
                      const adminInstructions = event.target.value;
                      change(() => ({ adminInstructions }));
                    }} />
                </HoodCard>
                <HoodCard title="Generate 5W1H criteria" className="hood-generation" aria-labelledby="hood-generation">
                  <div><h2 id="hood-generation">Generate 5W1H criteria</h2>
                  <p className="hood-help">Create suggestions from the Corpus Space, the selected files and the prompt for the criteria. Only worksheets with no criteria yet are filled; to change one criterion, use its Regenerate button.</p>
                  <p className="hood-help" id="hood-generation-fills">{emptyFaces.length ? `Fills: ${emptyFaces.map(faceLabel).join(', ')}` : 'All six worksheets have criteria. Use Regenerate on one criterion, or clear a worksheet to generate it again.'}</p></div>
                  <div className="hood-generation-controls">
                    <label>Questions per worksheet
                      <input type="number" min={0} max={12} value={counts.questions} onChange={event => {
                        const questions = Number(event.target.value);
                        change(current => ({ generation: { ...current.generation, questions } }));
                      }} />
                    </label>
                    <label>Descriptive sentences per worksheet
                      <input type="number" min={0} max={12} value={counts.descriptions} onChange={event => {
                        const descriptions = Number(event.target.value);
                        change(current => ({ generation: { ...current.generation, descriptions } }));
                      }} />
                    </label>
                    <button type="button" className="hood-primary" disabled={locked || !emptyFaces.length} aria-describedby="hood-generation-fills hood-generation-feedback" onClick={generate}>
                      {generating ? 'Generating suggestions…' : 'Generate 5W1H criteria'}
                    </button>
                  </div>
                  <p className="hood-help">Choose a total of 1–12 suggestions per worksheet. Each suggestion is checked for its worksheet category. Generation creates drafts; only saved criteria marked “Show to students” appear on the worksheets.</p>
                  <div id="hood-generation-feedback" aria-live="polite">
                    {generating && <p role="status" className="hood-help">Reviewing the corpus, generating suggestions, and checking each worksheet’s category…</p>}
                    {generationError && <p role="alert" className="hood-generation-error">{generationError}</p>}
                    {!generating && !generationError && emptyFaces.length > 0 && !settings.sourceMaterial.trim() && !fileIds.length &&
                      <p className="hood-help">Start with corpus text, or select an uploaded file using its checkbox. Images also need a topic or scene description.</p>}
                  </div>
                  {!validCounts && <p role="alert" className="hood-inline-error">Choose between 1 and 12 questions and descriptive sentences combined.</p>}
                  {notices.length > 0 && <div className="hood-generation-notices" role="status" aria-label="Generation notes">
                    <button type="button" className="hood-notices-close" aria-label="Dismiss these notes" title="Dismiss" onClick={() => setNotices([])}>×</button>
                    <ul>{notices.map(note => <li key={note}>{note}</li>)}</ul>
                  </div>}
                </HoodCard>

                <HoodCard title="5W1H Criteria" className="hood-criteria" aria-labelledby="hood-criteria">
                  <div className="hood-card-head">
                    <div><div className="hood-section-label">03 · Review &amp; edit</div><h2 id="hood-criteria">5W1H Criteria</h2></div>
                    <span className="hood-help">Shared with the six worksheets after saving</span>
                  </div>
                  <div className="hood-face-nav" aria-label="Criteria categories">
                    {faces.map(name => (
                      <button key={name} type="button" className={name === face ? 'hood-face-active' : ''}
                        aria-pressed={name === face} onClick={() => setFace(name)}>
                        {faceLabel(name)} <span>{settings.criteria[name].filter(entry => entry.text.trim()).length}</span>
                        {!!suggestions?.[name]?.length && <small className="hood-pending-count" title="Suggestions awaiting review">+{suggestions[name].length}</small>}
                      </button>
                    ))}
                  </div>
                  <p className="hood-help">Choose a worksheet, add its criteria, then choose the next worksheet. All categories save together.</p>
                  {pending.length > 0 && <div className="hood-suggestions">
                    <div className="hood-card-head"><h3>Suggested for {faceLabel(face)}</h3>
                      <button type="button" onClick={() => keepSuggestions(pending)}>Keep all for {faceLabel(face)}</button></div>
                    <p className="hood-help">Awaiting review: {pending.filter(row => row.kind === 'question').length} question(s) · {pending.filter(row => row.kind === 'description').length} descriptive sentence(s)</p>
                    {pending.map(row => <div className="hood-suggestion" key={row.id}>
                      <span className="hood-suggestion-kind">{row.kind === 'question' ? 'Question' : 'Description'}</span>
                      <p>{row.text}</p><div className="hood-actions">
                        <button type="button" onClick={() => keepSuggestions([row])}>Keep suggestion</button>
                        <button type="button" onClick={() => setSuggestions(current => ({ ...current, [face]: current[face].filter(item => item.id !== row.id) }))}>Discard</button>
                      </div>
                    </div>)}
                  </div>}
                  {suggestions && <p className="hood-help">{faces.reduce((total, name) => total + (suggestions[name]?.length || 0), 0)} suggestions awaiting review across all worksheets. Select a worksheet tab to review its suggestions.</p>}
                  {!entries.length && <p>No criteria for {faceLabel(face)} yet.</p>}
                  {ruleOff && !!entries.length && <p className="hood-help">Room: where each criterion sits among the six rooms of {faceLabel(face)} on the top (pure, a pair with a neighbouring face, or inverse). A room with no criterion counts as filled, so only the rooms you ask about can leave the top empty.</p>}
                  {entries.map((entry, index) => (
                    <div className="hood-entry" key={entry.id}>
                      <label htmlFor={'criterion-' + entry.id}>{faceLabel(face)} criterion {index + 1}</label>
                      <textarea id={'criterion-' + entry.id} value={entry.text} maxLength={500} rows={2}
                        onChange={event => {
                          const text = event.target.value;
                          changeCriteria(rows => rows.map(row => row.id === entry.id ? { ...row, text } : row));
                        }} />
                      <div className="hood-actions">
                        <label className="hood-toggle">
                          <input type="checkbox" checked={entry.visible} onChange={event => {
                            const visible = event.target.checked;
                            changeCriteria(rows => rows.map(row => row.id === entry.id ? { ...row, visible } : row));
                          }} />
                          Show to students
                        </label>
                        <span className="hood-visibility">{entry.visible ? 'Visible to students' : 'AI only'}</span>
                        {ruleOff && <label className="hood-room">Room{' '}
                          <select value={entry.place || 'pure'} aria-label={`Room of ${face} criterion ${index + 1}`} onChange={event => {
                            const place = event.target.value;
                            changeCriteria(rows => rows.map(row => {
                              if (row.id !== entry.id) return row;
                              const { place: _old, ...rest } = row;
                              return place === 'pure' ? rest : { ...rest, place };
                            }));
                          }}>
                            {roomsOf(face).map(place => <option key={place} value={place}>{roomLabel(face, place)}</option>)}
                          </select></label>}
                        <button type="button" disabled={locked || !entry.text.trim()} onClick={() => regenerate(entry)}
                          aria-label={`Regenerate ${face} criterion ${index + 1}`}>{regenerating === entry.id ? 'Regenerating…' : 'Regenerate'}</button>
                        <button type="button" onClick={() => { discardReplacement(entry.id); changeCriteria(rows => rows.filter(row => row.id !== entry.id)); }}
                          aria-label={`Remove ${face} criterion ${index + 1}`}>Remove</button>
                      </div>
                      {regenNotes[entry.id] && <p role="alert" className="hood-inline-error">{regenNotes[entry.id]}</p>}
                      {replacements[entry.id] && <div className="hood-suggestion hood-replacement" role="group" aria-label={`Replacement for ${face} criterion ${index + 1}`}>
                        <span className="hood-suggestion-kind">New {replacements[entry.id].kind === 'question' ? 'question' : 'description'}{ruleOff ? ` for ${roomLabel(face, entry.place || 'pure')}` : ''}</span>
                        <p>{replacements[entry.id].text}</p>
                        <p className="hood-help">Keep puts it in place of the {replacements[entry.id].kind === 'question' ? 'question' : 'description'} above; nothing changes until you do.</p><div className="hood-actions">
                          <button type="button" onClick={() => keepReplacement(entry)}>Keep</button>
                          <button type="button" onClick={() => discardReplacement(entry.id)}>Discard</button>
                        </div>
                      </div>}
                    </div>
                  ))}
                  <div className="hood-criteria-actions">
                  <button type="button" disabled={entries.length >= 12} onClick={() => {
                    const id = crypto.randomUUID();
                    changeCriteria(rows => [...rows, { id, text: '', visible: true }]);
                  }}>Add criterion to {faceLabel(face)}</button>
                  <button type="button" disabled={!entries.length} onClick={() => changeCriteria(() => [])}>Clear {faceLabel(face)} criteria</button>
                  <button type="button" disabled={!faces.some(name => settings.criteria[name].length)} onClick={() => {
                    if (!window.confirm('Clear the criteria of ALL six worksheets for this course? Nothing is deleted until you press Save settings.')) return;
                    change(() => ({ criteria: Object.fromEntries(faces.map(name => [name, []])) }));
                    setSuggestions(null);
                  }}>Clear all worksheets</button>
                  <button type="button" onClick={() => setFace(faces[(faces.indexOf(face) + 1) % faces.length])}>
                    Next worksheet
                  </button>
                  </div>
                </HoodCard>
                <HoodCard title="Language and skit settings">
                  <div className="hood-section-label">04 · Skit</div>
                  <h2>Language and skit settings</h2>
                  <p className="hood-help">The course language, how many scenes the Spin writes, and the script-first switches. The prompt for the script and draft is in the Prompt window.</p>
                  <label htmlFor="hood-cycle1-language">Language students write in</label>
                  <select id="hood-cycle1-language" aria-describedby="hood-cycle1-language-help" value={settings.cycle1?.language || 'German'}
                    onChange={event => { const language = event.target.value; change(current => ({ cycle1: { sceneCount: 2, ...current.cycle1, language } })); }}>
                    <option value="German">German</option>
                    <option value="English">English</option>
                  </select>
                  <p id="hood-cycle1-language-help" className="hood-help">The Spin, Generate Script and the answer check work in this language. Only a German course refuses worksheets and scripts that are not in German. The skit voices are German.</p>
                  <label htmlFor="hood-cycle1-scenes">Scenes per Cycle 1 skit</label>
                  <input id="hood-cycle1-scenes" type="number" min={1} max={6} value={settings.cycle1?.sceneCount || 2}
                    onChange={event => { const sceneCount = Number(event.target.value); change(current => ({ cycle1: { language: 'German', ...current.cycle1, sceneCount } })); }} />
                  <fieldset><legend>Script first</legend>
                    <p className="hood-help">Students build their script from their Speech Acts with a button (no spin) and mark it complete. Turn this on to keep the skit Spin locked until they have.</p>
                    <label><input type="checkbox" checked={!!settings.cycle1?.holdSpinUntilScript}
                      onChange={event => { const holdSpinUntilScript = event.target.checked; change(current => ({ cycle1: { language: 'German', sceneCount: 2, ...current.cycle1, holdSpinUntilScript } })); }} /> Hold the Spin until the script is complete</label>
                    <label htmlFor="hood-cycle1-min-lines">Fewest Speech Acts a complete script needs</label>
                    <input id="hood-cycle1-min-lines" type="number" min={0} max={60} value={settings.cycle1?.minScriptLines ?? 2}
                      onChange={event => { const minScriptLines = Math.max(0, Math.min(60, Math.round(Number(event.target.value) || 0))); change(current => ({ cycle1: { language: 'German', sceneCount: 2, ...current.cycle1, minScriptLines } })); }} />
                  </fieldset>
                </HoodCard>
              </fieldset>
              <div className="hood-actions hood-save">
                <button type="submit" className="hood-primary" disabled={locked || !dirty || !validCounts}>{busy ? 'Saving…' : 'Save settings'}</button>
                <button type="button" disabled={locked} onClick={previewSaved}>Preview saved criteria</button>
                <span role="status">{message || (dirty ? 'Unsaved changes' : '')}</span>
              </div>
              {preview && (
                <HoodCard startOpen title="Saved worksheet preview" aria-labelledby="hood-preview">
                  <h2 id="hood-preview">Saved worksheet preview</h2>
                  <div className="hood-preview-list">
                    {faces.map(name => (
                      <section key={name} aria-label={`${faceLabel(name)} worksheet`}>
                        <h3>{faceLabel(name)}</h3>
                        {preview[name]?.length
                          ? <GuidanceList entries={preview[name]} showHeading={false} />
                          : <p>No visible criteria.</p>}
                      </section>
                    ))}
                  </div>
                </HoodCard>
              )}
            </>
          )}
        </form>
        <AssignmentsAdmin disabled={locked} onChange={gotCourses} reloadKey={coursesSaved} />
        {course && courses.find(item => item.id === course)?.rule === 'off'
          ? <HoodCard title="Corpus map" aria-label="Corpus map"><h2>Corpus map</h2><p>Not used: this course runs with <strong>Rule OFF</strong>, where Engine 2 checks the worksheet answers against your criteria instead. Switch the course to Rule ON in the Assignments card to use a corpus map.</p></HoodCard>
          : (() => { const settings = courses.find(item => item.id === course)?.settings || {};
              return <CorpusMapAdmin key={`${course}:${settings.level || 1}:${settings.weights || 'off'}`} fileIds={fileIds} disabled={locked} />; })()}
        <HoodCard title="Clear all students" className="hood-danger" aria-labelledby="hood-danger">
          <h2 id="hood-danger">Clear all students</h2>
          <p>Deletes every student's worksheet answers, Spin drafts, recordings, and generated audio, PPTX and MP4 files. Student accounts and these instructor settings are kept. This cannot be undone.</p>
          <button type="button" className="hood-danger-button" disabled={locked} onClick={async () => { setWipeStatus('Clearing…'); try { setWipeStatus(await clearAllStudents()); } catch { setWipeStatus('Could not reach the server.'); } }}>Clear all students' data</button>
          <span role="status"> {wipeStatus}</span>
        </HoodCard>
      </main>
    </div>
  );
}

import React, { useCallback, useEffect, useState } from 'react';
import { workspaceFetch } from '../project/workspaceFetch';
import SpinTop from '../spin/SpinTop';
import { entriesReport, downloadHtml, ENTRY_EFFECT } from './reportBuilders';

async function call(path, options) {
  const response = await workspaceFetch(path, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Something went wrong. Please try again.');
  return body;
}
const send = (path, method, data) => call(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data ?? {}) });
const cap = face => face[0].toUpperCase() + face.slice(1);
// A directed pair (levels 2 and 3) leads with one face: "How → Who".
const short = q => `${q.kind === 'contradiction' ? 'Contested' : 'Fits together'}: ${q.faces.map(cap).join(q.lead ? ' → ' : ' + ')}${q.level > 1 ? ` (level ${q.level})` : ''}`;
const blank = () => ({ key: Math.random().toString(36).slice(2), id: null, text: '', q: '', verdict: 'U' });
const fromServer = rows => rows.map(row => ({ key: row.id, id: row.id, text: row.text, q: row.q || '', verdict: row.verdict }));

/**
 * Rule ON: the student writes entries and tags each with the question it answers and how it stands against the sources.
 * Engine 2 makes its own proposal at the check; where it differs the log shows it and the student settles it. The spin uses the
 * student's tags, so the student has the final word.
 */
export default function EntriesPanel({ disabled }) {
  const [data, setData] = useState(null), [rows, setRows] = useState([]), [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');

  const apply = useCallback((body, keepRows) => { setData(body); if (!keepRows) { setRows(fromServer(body.entries)); setDirty(false); } }, []);
  useEffect(() => { let alive = true; call('/api/entries').then(body => { if (alive) apply(body); }).catch(reason => { if (alive) setError(reason.message); }); return () => { alive = false; }; }, [apply]);

  const questions = data?.questions || [], byId = Object.fromEntries(questions.map(q => [q.id, q]));
  const kindOf = id => byId[id]?.kind;
  const allowed = id => kindOf(id) === 'contradiction' ? ['P', 'X', 'U'] : kindOf(id) === 'complementarity' ? ['S', 'X', 'U'] : ['X', 'U'];
  const edit = (key, patch) => { setRows(list => list.map(row => row.key === key ? { ...row, ...patch } : row)); setDirty(true); };
  // Choosing a question moves an untouched "nothing to check" to the natural verdict for it; an explicit conflict stays.
  const chooseQuestion = (key, q) => {
    const current = rows.find(row => row.key === key).verdict, options = allowed(q);
    edit(key, { q, verdict: current !== 'U' && options.includes(current) ? current : q ? options[0] : 'U' });
  };

  const run = async work => { setBusy(true); setError(''); try { await work(); } catch (reason) { setError(reason.message); } finally { setBusy(false); } };
  const payload = () => rows.filter(row => row.text.trim()).map(row => ({ id: row.id, text: row.text, q: row.q || null, verdict: row.verdict }));
  const save = () => run(async () => apply(await send('/api/entries', 'PUT', { entries: payload() })));
  const propose = () => run(async () => {
    if (dirty) apply(await send('/api/entries', 'PUT', { entries: payload() }));
    apply(await send('/api/entries/propose', 'POST'));
  });
  const [reasons, setReasons] = useState({});   // why the student keeps their own tags, per entry
  const settle = (id, choice, note) => run(async () => apply(await send(`/api/entries/${id}/settle`, 'POST', { choice, ...(note ? { note } : {}) }), dirty));

  if (!data) return error ? <p role="alert" className="review-error">{error}</p> : <p className="review-note">Loading your entries…</p>;
  const saved = Object.fromEntries(data.entries.map(entry => [entry.id, entry]));
  const describe = (q, verdict) => `${q ? byId[q]?.text || q : 'No question'} — ${data.tags[verdict]}`;
  const locked = busy || disabled;
  const counts = data.counts;
  return (
    <div className="entries-panel">
      <p className="review-note">Write each finding as an entry. Tag it with the question it answers and how it stands against the sources. When you ask Engine 2 it reads your entries without your tags and makes its own proposal. Where it differs, you decide.{!data.mapReady && ' The instructor has not built a corpus map yet; Engine 2 will use the source text only.'}</p>
      <ol className="entries-list">
        {rows.map((row, index) => <li key={row.key}>
          <label>Entry {index + 1}
            <textarea value={row.text} maxLength={600} rows={2} disabled={locked} onChange={event => edit(row.key, { text: event.target.value })} />
          </label>
          <label>Question
            <select value={row.q} disabled={locked} onChange={event => chooseQuestion(row.key, event.target.value)}>
              <option value="">None of these</option>
              <optgroup label="Where the sources disagree (contested)">{questions.filter(q => q.kind === 'contradiction').map(q => <option key={q.id} value={q.id}>{short(q)}</option>)}</optgroup>
              <optgroup label="Where the sources fit together">{questions.filter(q => q.kind === 'complementarity').map(q => <option key={q.id} value={q.id}>{short(q)}</option>)}</optgroup>
            </select>
          </label>
          <label>How it stands
            <select value={row.verdict} disabled={locked} onChange={event => edit(row.key, { verdict: event.target.value })}>
              {allowed(row.q).map(tag => <option key={tag} value={tag}>{data.tags[tag]}</option>)}
            </select>
          </label>
          {row.q && <p className="review-note">{byId[row.q]?.text}</p>}
          <button type="button" disabled={locked} onClick={() => { setRows(list => list.filter(r => r.key !== row.key)); setDirty(true); }}>Remove entry {index + 1}</button>
        </li>)}
      </ol>
      <div className="review-actions">
        <button type="button" disabled={locked || rows.length >= 40} onClick={() => { setRows(list => [...list, blank()]); setDirty(true); }}>Add entry</button>
        <button type="button" disabled={locked || !dirty} onClick={save}>Save entries</button>
        <button type="button" disabled={locked || (!rows.some(r => r.text.trim()))} onClick={propose}>{busy ? 'Working…' : 'Ask Engine 2'}</button>
        {dirty && <span className="review-stale" role="status">Unsaved changes</span>}
      </div>
      {error && <p role="alert" className="review-error">{error}</p>}
      {!!data.entries.length && <>
        <p className="review-counts" role="status">{counts.links} links · {Math.round(counts.mass * 100) / 100} mass{data.weights && data.weights.mode !== 'off' && data.level > 1 ? ' (weighted)' : ''} · {counts.knocks} conflicts{dirty ? ' (last saved entries)' : ''}</p>
        {data.assignment.settings?.showMeter !== false
          ? <SpinTop mass={counts.mass} links={counts.links} knocks={counts.knocks} settings={data.assignment.settings} label="Your tagged entries" />
          : <p className="review-note">Your instructor has hidden the spinning top for this assignment. The log below still applies.</p>}
        <section className="review-findings" aria-label="Review log">
          <h4>Review log</h4>
          {!data.disagreements.length && !data.gaps.length && !data.mapNotes.length && <p className="review-note">Nothing to settle. {data.entries.some(e => e.proposal) ? 'Engine 2 agrees with your tags.' : 'Ask Engine 2 to compare its tags with yours.'}</p>}
          {data.disagreements.map(id => { const entry = saved[id]; return <div key={id} className="entries-disagreement">
            <p><span className="review-badge review-partial">Differs</span> <span className="review-item">{entry.text}</span></p>
            <p className="review-finding">You: {describe(entry.q, entry.verdict)}</p>
            <p className="review-finding">Engine 2: {describe(entry.proposal.q, entry.proposal.verdict)}. <em>{entry.proposal.reason}</em></p>
            <label>Reason for keeping your tags (required){' '}<input type="text" maxLength={300} value={reasons[id] || ''} disabled={locked || dirty} placeholder="Why do you disagree with Engine 2?"
              onChange={event => setReasons(current => ({ ...current, [id]: event.target.value }))} /></label>
            <div className="review-actions">
              <button type="button" disabled={locked || dirty || (reasons[id] || '').trim().length < 5} title={(reasons[id] || '').trim().length < 5 ? 'Write at least 5 characters explaining why you keep your tags.' : undefined}
                onClick={() => settle(id, 'mine', reasons[id].trim())}>Keep my tags</button>
              <button type="button" disabled={locked || dirty} onClick={() => settle(id, 'engine')}>Use Engine 2’s tags</button>
            </div>
          </div>; })}
          {data.gaps.map(gap => <p key={gap.question} className="review-finding"><span className="review-badge review-missing">Gap</span> {gap.text} {gap.message}</p>)}
          {data.mapNotes.map(note => <p key={note.id} className="review-finding"><span className="review-badge review-missing">Note</span> “{saved[note.id]?.text}” — {note.message}</p>)}
          <h4>What each entry does</h4>
          <ul className="entries-effects">{data.entries.map(e => <li key={e.id}><span className="review-item">{e.text}</span>
            <p className="review-finding">{ENTRY_EFFECT[e.effect]}{e.room ? <> · room: {e.room}</> : null}</p>
            {e.corpus && <p className="review-finding">Corpus map: {e.corpus.found ? 'found' : 'not found'}. {e.corpus.evidence}{' '}
              {e.corpus.sources.map((source, index) => /^https?:\/\/\S+$/i.test(source.url)
                ? <a key={index} href={source.url} target="_blank" rel="noopener noreferrer">{source.label}</a> : <span key={index}>{source.label}</span>).reduce((all, item) => all === null ? [item] : [...all, ', ', item], null)}</p>}
          </li>)}</ul>
          <div className="review-actions"><button type="button" disabled={locked} onClick={() => downloadHtml('entries-report.html', entriesReport(data))}>Download report</button></div>
          {data.entries.filter(e => e.settled).map(e => <p key={e.id} className="review-finding"><span className="review-badge review-done">Settled</span> {e.text}{e.settleNote ? <> — your reason: <em>{e.settleNote}</em></> : null}</p>)}
        </section>
      </>}
    </div>
  );
}

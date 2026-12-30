import React, { useCallback, useEffect, useState } from 'react';
import { workspaceFetch } from '../project/workspaceFetch';
import { requestError } from '../project/whenFree';
import { AREAS, AREA_LABEL, describeAny, showsText, when, who } from './changeLog';

// The full log of this draft (item 6), newest first: faces, script, draft, report, recordings and files. Read only.
// `refreshKey` changes when the student opens the Log view again, so it always shows what was just done.
export async function loadLog({ cursor, area } = {}) {
  const query = new URLSearchParams({ ...(cursor ? { cursor } : {}), ...(area ? { area } : {}) }).toString();
  const response = await workspaceFetch('/api/drafts/log' + (query ? `?${query}` : ''));
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw requestError(response.status, result, 'Could not load the log.');
  return result;
}
// Every entry (up to 1,000), for the downloaded report.
export async function loadFullLog() {
  const entries = [];
  let page = await loadLog(), you = page.you;
  entries.push(...page.entries);
  for (let i = 0; page.next && i < 9; i++) { page = await loadLog({ cursor: page.next }); entries.push(...page.entries); }
  return { full: true, entries, you, more: !!page.next };
}

export default function DraftLog({ refreshKey = 0 }) {
  const [area, setArea] = useState(null), [entries, setEntries] = useState([]), [next, setNext] = useState(null);
  const [you, setYou] = useState(null), [busy, setBusy] = useState(true), [error, setError] = useState('');
  const load = useCallback(async (cursor) => {
    setBusy(true); setError('');
    if (!cursor) { setEntries([]); setNext(null); }     // a new filter never shows the old list while it loads
    try {
      const page = await loadLog({ cursor, area });
      setYou(page.you); setNext(page.next || null);
      const rows = Array.isArray(page.entries) ? page.entries : [];
      setEntries(current => (cursor ? [...current, ...rows] : rows));
    } catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  }, [area]);
  useEffect(() => { load(null); }, [load, refreshKey]);

  return <section className="draft-log" aria-labelledby="draft-log-title">
    <h3 id="draft-log-title">Log</h3>
    <p className="cycle1-muted">Everything done in this draft, newest first. Nothing here can be changed.</p>
    <div className="draft-log-filters" role="group" aria-label="Show">
      {[[null, 'All'], ...AREAS].map(([value, label]) => <button type="button" key={label} aria-pressed={area === value} className={area === value ? 'cycle1-view-on' : ''}
        onClick={() => setArea(value)}>{label}</button>)}
    </div>
    {error && <p role="alert" className="cycle1-error">{error}</p>}
    {!busy && !error && !entries.length && <p>{area ? `Nothing in ${AREA_LABEL[area]} yet.` : 'Nothing has been done in this draft yet.'}</p>}
    {entries.length > 0 && <ol className="draft-log-list" aria-label="Log entries">
      {entries.map(entry => <li key={entry.id}>
        <span className="cycle1-muted">{when(entry.at)} · {who(entry, you)} · {AREA_LABEL[entry.area] || entry.area}{entry.version ? ` · v${entry.version}` : ''}</span>
        <span className="draft-log-what">{describeAny(entry)}</span>
        {entry.kind !== 'activity' && entry.note && <span className="cycle1-muted">Reason: {entry.note}</span>}
        {showsText(entry) && (entry.before || entry.after) && <div className="draft-log-text">
          {entry.before && <div><span className="cycle1-muted">Before</span><p lang="de">{entry.before}</p></div>}
          {entry.after && <div><span className="cycle1-muted">{entry.before ? 'After' : 'Text'}</span><p lang="de">{entry.after}</p></div>}
        </div>}
      </li>)}
    </ol>}
    {busy && <p role="status" className="cycle1-muted">Loading the log…</p>}
    {next && !busy && <button type="button" onClick={() => load(next)}>Show older</button>}
  </section>;
}

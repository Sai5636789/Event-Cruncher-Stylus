import React, { useCallback, useEffect, useState } from 'react';
import { workspaceFetch } from '../project/workspaceFetch';

const FACES = ['who', 'what', 'when', 'where', 'why', 'how'];
const KINDS = [['text', 'text', 'paragraphs'], ['sources', 'source', 'links'], ['images', 'image', 'images'], ['video', 'video', 'videos']];

/**
 * What the assignment requires of each worksheet face, against what is there now (counted automatically: paragraphs, distinct web
 * links, image and video attachments). Shown only when the assignment requires something. `refreshKey` recounts when it changes.
 */
export default function RequirementsChecklist({ refreshKey }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true); setError('');
    try {
      const response = await workspaceFetch('/api/requirements/progress');
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not count the requirements.');
      setData(body);
    } catch (reason) { setError(reason.message); } finally { setBusy(false); }
  }, []);
  useEffect(() => { load(); }, [load, refreshKey]);

  if (error) return <p role="alert" className="review-error">{error}</p>;
  if (!data || !data.required) return null;
  return (
    <section className="requirements-checklist" aria-label="Worksheet requirements">
      <h4>Worksheet requirements <small>({data.met} of {data.required} met)</small></h4>
      <ul>
        {FACES.map(face => {
          const { need, have, missing } = data.faces[face];
          const wanted = KINDS.filter(([key]) => need[key] > 0);
          if (!wanted.length) return null;
          return <li key={face}><strong>{face[0].toUpperCase() + face.slice(1)}:</strong>{' '}
            {wanted.map(([key, , plural]) => <span key={key} className={missing[key] ? 'req-open' : 'req-met'}>
              {missing[key] ? '○' : '✓'} {have[key]} of {need[key]} {plural}{' '}</span>)}
          </li>;
        })}
      </ul>
      <button type="button" disabled={busy} onClick={load}>{busy ? 'Counting…' : 'Recount'}</button>
    </section>
  );
}

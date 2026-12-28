import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { courseHeaders } from './courseScope';
import HoodCard from './HoodCard';

async function request(path, method, data) {
  const response = await fetch(path, { method, headers: courseHeaders(data ? { 'Content-Type': 'application/json' } : {}), body: data ? JSON.stringify(data) : undefined });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Could not reach the server.');
  return body;
}
// "Name | https://link ; Other name" <-> [{ label, url }]
const formatSources = list => (list || []).map(source => source.url ? `${source.label} | ${source.url}` : source.label).join(' ; ');
const parseSources = text => text.split(';').map(part => part.split('|')).map(([label = '', url = '']) => ({ label: label.trim(), url: url.trim() })).filter(source => source.label);
const balance = (mass, links) => 0.1 * links * links / Math.max(mass, 1);

// Rule ON: does the instructor's material show each question of the course's level (32, 52 or 64)? Claude drafts it from the source text and the
// selected reference files; the instructor corrects it and saves. Entries are later checked against this map.
export default function CorpusMapAdmin({ fileIds = [], disabled }) {
  const [questions, setQuestions] = useState([]), [answers, setAnswers] = useState({}), [level, setLevel] = useState(1), [weights, setWeights] = useState('off');
  const [sourceText, setSourceText] = useState({}), [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const load = useCallback(async () => {
    const body = await request('/api/admin/corpus-map', 'GET');
    setQuestions(body.questions); setAnswers(body.answers); setSourceText({}); setDirty(false); setLevel(body.level || 1); setWeights(body.summary?.weights || 'off');
  }, []);
  useEffect(() => { load().catch(reason => setMessage(reason.message)); }, [load]);

  const locked = busy || disabled;
  const found = kind => questions.filter(q => q.kind === kind && answers[q.id]?.found).length;
  const mass = found('contradiction'), links = found('complementarity');
  // With golden weights the balance uses each found contradiction's weight (as the server counts it); links always count 1.
  const PHI = (1 + Math.sqrt(5)) / 2, GOLD = { cube: 1, dodecahedron: PHI * PHI, icosahedron: PHI };
  const contradictions = questions.filter(q => q.kind === 'contradiction');
  const raw = q => (weights === 'off' ? 1 : GOLD[q.solid] || 1);
  const share = weights === 'shared' ? contradictions.length / Math.max(1, contradictions.reduce((sum, q) => sum + raw(q), 0)) : 1;
  const weightedMass = contradictions.filter(q => answers[q.id]?.found).reduce((sum, q) => sum + raw(q) * share, 0);
  const complete = questions.length > 0 && questions.every(q => answers[q.id]);
  const edit = (id, patch) => { setAnswers(current => ({ ...current, [id]: { found: false, evidence: '', ...current[id], ...patch } })); setDirty(true); };

  async function draft() {
    setBusy(true); setMessage('Claude is reading the sources…');
    try {
      const body = await request('/api/admin/corpus-map/generate', 'POST', { fileIds });
      setAnswers(body.answers); setSourceText({}); setDirty(true); setMessage('Draft ready. Check each answer, correct it, then save.');
    } catch (reason) { setMessage(reason.message); } finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setMessage('');
    try {
      const body = await request('/api/admin/corpus-map', 'PUT', { answers: questions.map(q => ({ id: q.id, found: !!answers[q.id]?.found, evidence: answers[q.id]?.evidence || '', sources: answers[q.id]?.sources || [] })) });
      setAnswers(body.answers); setSourceText({}); setDirty(false); setMessage('Corpus map saved.');
    } catch (reason) { setMessage(reason.message); } finally { setBusy(false); }
  }
  const groups = useMemo(() => [['contradiction', 'Contradictions (mass): where the sources disagree'], ['complementarity', 'Complementarities (impetus): where the sources fit together']], []);

  return (
    <HoodCard title="Corpus map (Rule ON)" aria-labelledby="hood-corpus-map">
      <h2 id="hood-corpus-map">Corpus map (Rule ON)</h2>
      <p>For historical simulations: for each of the {questions.length || 32} questions of this course (level {level}), do the sources show it? Claude drafts this from your source text and the reference files selected above. Each finding can name its sources (a name, and a link if the sources give one). It is a draft: correct it, then save. An assignment that has locked keeps the map it locked with; start a new version of it (in Assignments above) to use an edited map. The question wording is a first draft.</p>
      <div className="hood-actions">
        <button type="button" disabled={locked} onClick={draft}>Draft with Claude</button>{' '}
        <button type="button" className="hood-primary" disabled={locked || !dirty || !questions.length} onClick={save}>Save corpus map</button>
        <span role="status"> {message || (dirty ? 'Unsaved changes' : complete ? 'Saved' : 'Not built yet')}</span>
      </div>
      {complete && <p><strong>{mass}</strong> contradictions and <strong>{links}</strong> complementarities found{weights !== 'off' && level > 1 ? <> (weighted mass {weightedMass.toFixed(2)}, {weights === 'shared' ? 'golden ratio, shared out' : 'golden ratio'})</> : ''}. Corpus balance R = {balance(weights !== 'off' && level > 1 ? weightedMass : mass, links).toFixed(2)}.</p>}
      {groups.map(([kind, title]) => <section key={kind}><h3>{title}</h3>
        <ul className="hood-map-list">
          {questions.filter(q => q.kind === kind).map(q => <li key={q.id}>
            <label><input type="checkbox" disabled={locked} checked={!!answers[q.id]?.found} onChange={event => edit(q.id, { found: event.target.checked })} /> {q.text}{q.level > 1 && <span className="hood-note"> · level {q.level} ({q.solid})</span>}</label>
            <input type="text" aria-label={`Evidence for: ${q.text}`} placeholder="Evidence from the sources" maxLength={600} disabled={locked} value={answers[q.id]?.evidence || ''} onChange={event => edit(q.id, { evidence: event.target.value })} />
            <input type="text" aria-label={`Sources for: ${q.text}`} placeholder="Sources: Name | https://link ; Another name" maxLength={900} disabled={locked}
              value={sourceText[q.id] ?? formatSources(answers[q.id]?.sources)} onChange={event => { setSourceText(current => ({ ...current, [q.id]: event.target.value })); edit(q.id, { sources: parseSources(event.target.value) }); }} />
          </li>)}
        </ul></section>)}
    </HoodCard>
  );
}

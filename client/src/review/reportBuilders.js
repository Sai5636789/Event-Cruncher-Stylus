import { describeEntry, describeAny, showsText, AREAS } from '../cycle1/changeLog';
// The review log as a standalone report file (HTML, so it opens anywhere and prints to PDF). Everything written by students or by the AI is escaped.
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const safeLink = url => /^https?:\/\/[^\s<>"]+$/i.test(url || '') ? url : null;

const FACE_LABEL = { who: 'Who', what: 'What', when: 'When', where: 'Where', why: 'Why', how: 'How' };
const VERDICT = { done: 'Done', partial: 'Partly', missing: 'Missing', wrong: 'Wrong' };
export const EFFECT = { link: 'adds a link', split: 'counts partly as a link and partly as mass', mass: 'adds mass', 'mass+knock': 'adds mass and knocks the top' };
export const ENTRY_EFFECT = { link: 'adds a link', repeat: 'repeats a question already linked (counts once)', knock: 'conflicts with an agreed fact: adds mass and knocks the top',
  'both-sides': 'both sides of a contested question are shown', 'one-side': 'only one side of a contested question is shown (a gap)', none: 'does not change the spin' };

export function htmlDocument(title, body, when = new Date()) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#1f2430}
h1{font-size:1.6rem}h2{font-size:1.2rem;margin-top:1.6rem;border-bottom:1px solid #cfc7b6}li{margin:.5rem 0}
.tag{display:inline-block;padding:0 .5rem;border-radius:.6rem;color:#fff;font-size:.8rem;font-weight:700;background:#7b808c}
.done,.link{background:#2a9d8f}.partial,.one-side{background:#c9a227}.wrong,.knock{background:#c8553d}.note{color:#626873;font-size:.9rem}
table{border-collapse:collapse}td,th{border:1px solid #cfc7b6;padding:.2rem .5rem;text-align:left}
</style></head><body><h1>${escapeHtml(title)}</h1><p class="note">Made ${escapeHtml(when.toISOString().slice(0, 16).replace('T', ' '))} UTC</p>${body}</body></html>`;
}
const attachments = problems => problems?.length ? `<h2>Links and images</h2><ul>${problems.map(p => `<li><span class="tag">${escapeHtml(p.kind)}</span> ${escapeHtml(FACE_LABEL[p.face])}: ${escapeHtml(p.subject)}. ${escapeHtml(p.problem)}</li>`).join('')}</ul>` : '';

// Rule OFF: the worksheet check with the student's own decisions on Engine 2's findings.
// The skit's running log (who changed what in the skit and its PowerPoint), newest first, for the Step 3 report.
// A narrative's log (simulation type 1) has the same shape and says kind: 'narrative'.
export function skitLogSection(log) {
  if (!log?.entries?.length) return '';
  const noun = log.kind === 'narrative' ? 'narrative' : 'skit';
  const byWho = new Map();
  for (const entry of log.entries) byWho.set(entry.editorId, (byWho.get(entry.editorId) || 0) + 1);
  return `<h2>${noun === 'narrative' ? 'Narrative' : 'Skit'} changes</h2><p>${[...byWho].map(([id, n]) => `Workspace ${escapeHtml(id)}: ${n} change${n === 1 ? '' : 's'}`).join(' · ')}</p>
<table><tr><th>When</th><th>Who</th><th>Version</th><th>What</th></tr>${log.entries.map(e => `<tr><td>${escapeHtml(new Date(e.at).toISOString().slice(0, 16).replace('T', ' '))}</td><td>Workspace ${escapeHtml(e.editorId)}</td><td>v${escapeHtml(e.version)}</td><td>${escapeHtml(describeEntry(e, noun))}${e.note ? `<br><span class="note">Reason: ${escapeHtml(e.note)}</span>` : ''}</td></tr>`).join('')}</table>`;
}
// The full log of the draft (item 6): who did what, grouped by area (faces, script, draft, report, recordings, files),
// each group newest first, with the full before and after text of changed answers and Speech Acts.
export function fullLogSection(log) {
  if (!log?.entries?.length) return '';
  const who = entry => (entry.editorId === log.you ? 'You' : `Workspace ${escapeHtml(entry.editorId)}`);
  const text = entry => (showsText(entry) && (entry.before || entry.after)
    ? `${entry.before ? `<br><span class="note">Before:</span> ${escapeHtml(entry.before).replace(/\n/g, '<br>')}` : ''}${entry.after ? `<br><span class="note">${entry.before ? 'After' : 'Text'}:</span> ${escapeHtml(entry.after).replace(/\n/g, '<br>')}` : ''}` : '');
  const groups = AREAS.map(([area, label]) => [label, log.entries.filter(entry => entry.area === area)]).filter(([, rows]) => rows.length);
  return `<h2>Log</h2><p>${log.entries.length} entr${log.entries.length === 1 ? 'y' : 'ies'}${log.more ? ' (the newest 1,000)' : ''}: everything done in this draft.</p>
${groups.map(([label, rows]) => `<h3>${escapeHtml(label)}</h3><table><tr><th>When</th><th>Who</th><th>Version</th><th>What</th></tr>${rows.map(e => `<tr><td>${escapeHtml(new Date(e.at).toISOString().slice(0, 16).replace('T', ' '))}</td><td>${who(e)}</td><td>${e.version ? `v${escapeHtml(e.version)}` : ''}</td><td>${escapeHtml(describeAny(e))}${e.kind !== 'activity' && e.note ? `<br><span class="note">Reason: ${escapeHtml(e.note)}</span>` : ''}${text(e)}</td></tr>`).join('')}</table>`).join('')}`;
}
export function skitLogReport(log, when) { return htmlDocument('Skit change log', skitLogSection(log) || '<p>No changes yet.</p>', when); }
export function worksheetReport(result, problems, when, skitLog) {
  const c = result.counts;
  const faces = Object.keys(FACE_LABEL).map(face => [face, result.items.filter(i => i.face === face)]).filter(([, rows]) => rows.length);
  const body = `<p>Assignment: <strong>${escapeHtml(result.assignment.name)}</strong></p>
<p>${c.done} done · ${c.partial} partly · ${c.missing} missing · ${c.wrong} wrong. Links ${Number(c.links).toFixed(1)}, mass ${Number(c.mass).toFixed(1)}, knocks ${c.knocks}.</p>
${faces.map(([face, rows]) => `<h2>${FACE_LABEL[face]}</h2><ul>${rows.map(r => `<li><span class="tag ${escapeHtml(r.verdict)}">${escapeHtml(VERDICT[r.verdict])}</span> <strong>${escapeHtml(r.text)}</strong><br>${escapeHtml(r.finding ?? (['missing', 'wrong', 'partial'].includes(r.verdict) ? 'Look at this point again.' : ''))} <span class="note">(${escapeHtml(EFFECT[r.effect])})</span>${
    r.overridden ? `<br><span class="note">Your decision: ${escapeHtml(VERDICT[r.verdict])} (Engine 2 said ${escapeHtml(VERDICT[r.engineVerdict])}).${r.note ? ' Reason: ' + escapeHtml(r.note) : ''}</span>` : ''}</li>`).join('')}</ul>`).join('')}
${attachments(problems)}${skitLog?.full ? fullLogSection(skitLog) : skitLogSection(skitLog)}`;
  return htmlDocument('Worksheet check report', body, when);
}

// Rule ON: the tagged entries with Engine 2's proposals, what each does to the spin, and the gaps.
export function entriesReport(data, when) {
  const q = id => (data.questions.find(x => x.id === id)?.text) || 'None of the questions';
  const tag = (id, verdict) => `${escapeHtml(q(id))} — ${escapeHtml(data.tags[verdict])}`;
  const sources = list => (list || []).map(s => safeLink(s.url) ? `<a href="${escapeHtml(s.url)}" rel="noopener noreferrer">${escapeHtml(s.label)}</a>` : escapeHtml(s.label)).join(', ');
  const c = data.counts;
  const body = `<p>Assignment: <strong>${escapeHtml(data.assignment.name)}</strong></p>
<p>Links ${c.links}, mass ${Number(c.mass).toFixed(2)}, conflicts ${c.knocks}.</p><h2>Entries</h2><ul>
${data.entries.map(e => `<li><strong>${escapeHtml(e.text)}</strong><br>Tagged: ${tag(e.q, e.verdict)}${e.room ? ` <span class="note">(room: ${escapeHtml(e.room)})</span>` : ''}<br>
<span class="tag ${escapeHtml(e.effect)}">${escapeHtml(e.effect)}</span> ${escapeHtml(ENTRY_EFFECT[e.effect])}${
    e.proposal ? `<br>Engine 2 proposed: ${tag(e.proposal.q, e.proposal.verdict)}. <em>${escapeHtml(e.proposal.reason)}</em>${e.settled ? ` <span class="note">(settled by the student${e.settleNote ? `, who kept their own tags because: ${escapeHtml(e.settleNote)}` : ''})</span>` : (data.disagreements.includes(e.id) ? ' <strong>(not settled)</strong>' : '')}` : ''}${
    e.corpus ? `<br><span class="note">Corpus map: ${e.corpus.found ? 'found' : 'not found'}. ${escapeHtml(e.corpus.evidence)} ${sources(e.corpus.sources)}</span>` : ''}</li>`).join('')}</ul>
${data.gaps.length ? `<h2>Gaps</h2><ul>${data.gaps.map(g => `<li>${escapeHtml(g.text)} ${escapeHtml(g.message)}</li>`).join('')}</ul>` : ''}`;
  return htmlDocument('Entries report', body, when);
}

export function downloadHtml(filename, html) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

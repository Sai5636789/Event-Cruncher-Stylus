// The report in the final package (Finalize), made on the server so the handed-in report is Engine 2's, not an edited copy.
// The wording follows the downloaded report in the browser (client/src/review/reportBuilders.js and cycle1/changeLog.js):
// change one, change the other. Everything written by students or by the AI is escaped.
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const FACE_LABEL = { who: 'Who', what: 'What', when: 'When', where: 'Where', why: 'Why', how: 'How' };
const VERDICT = { done: 'Done', partial: 'Partly', missing: 'Missing', wrong: 'Wrong' };
const LOWER = { done: 'done', partial: 'partly', missing: 'missing', wrong: 'wrong' };
const FIELD_LABEL = { title: 'title', text: 'spoken text', stageDirection: 'stage direction', thoughtWords: 'thought words', thoughtPicture: 'thought picture',
    reactions: 'reactions', narration: 'narration', background: 'background', pose: 'sitting or standing', onStage: 'on stage', entering: 'walks in', comment: 'comment',
    heading: 'heading', paragraphs: 'text', picture: 'picture description' };
const AREAS = [['faces', 'Faces'], ['script', 'Script'], ['draft', 'Draft'], ['report', 'Report'], ['recordings', 'Recordings'], ['files', 'Files']];
const stamp = value => new Date(value).toISOString().slice(0, 16).replace('T', ' ');
const quote = text => `“${text}”`;

function htmlDocument(title, body, when = new Date()) {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#1f2430}
h1{font-size:1.6rem}h2{font-size:1.2rem;margin-top:1.6rem;border-bottom:1px solid #cfc7b6}li{margin:.5rem 0}
.tag{display:inline-block;padding:0 .5rem;border-radius:.6rem;color:#fff;font-size:.8rem;font-weight:700;background:#7b808c}
.done{background:#2a9d8f}.partial{background:#c9a227}.wrong{background:#c8553d}.note{color:#626873;font-size:.9rem}
table{border-collapse:collapse}td,th{border:1px solid #cfc7b6;padding:.2rem .5rem;text-align:left}
</style></head><body><h1>${escapeHtml(title)}</h1><p class="note">Made ${escapeHtml(stamp(when))} UTC</p>${body}</body></html>`;
}

function describeEntry(entry, noun = 'skit') {
    const field = FIELD_LABEL[entry.field] || entry.field;
    switch (entry.action) {
        case 'spin': return `New draft from Spin: “${entry.after}”`;
        case 'approve': return `Approved the ${noun}`;
        case 'revert': return `Went to ${entry.after} (from ${entry.before})`;
        case 'delete': return `Deleted ${entry.before} (“${entry.after}”)`;
        case 'script': return `${entry.label} (Review draft): ${field} “${entry.before}” → “${entry.after}”`;
        case 'edit': return `${entry.label}: ${field} “${entry.before}” → “${entry.after}”`;
        default: return entry.action;
    }
}
function describeActivity(entry) {
    const face = entry.label || '';
    switch (entry.action) {
        case 'answer': return `${face} answer changed`;
        case 'short-description': return `${face} short description changed`;
        case 'long-description': return `${face} long description changed`;
        case 'clear': return 'Cleared the answers and attachments of all faces';
        case 'file-added': return `${face} attached ${quote(entry.after)}`;
        case 'file-removed': return `${face} removed ${quote(entry.before)}`;
        case 'description-file-added': return `${face} description file attached ${quote(entry.after)}`;
        case 'description-file-removed': return `${face} description file removed ${quote(entry.before)}`;
        case 'acts-imported': return 'Speech Acts imported';
        case 'acts-saved': return `${entry.label || 'Speech Acts'} saved${entry.note ? ` (${entry.note})` : ''}`;
        case 'generated': return `Generate Script wrote ${entry.note || 'the script'}${entry.before ? ', replacing the Speech Acts' : ''}`;
        case 'built': return `Script built from the Speech Acts (${entry.note})`;
        case 'complete': return `Marked the script complete${entry.note ? ` (${entry.note})` : ''}`;
        case 'reopen': return 'Reopened the script';
        case 'checked': return `Engine 2 checked the worksheets: ${entry.note}${entry.after ? ` · ${entry.after}` : ''}`;
        case 'verdict': return `Changed Engine 2's verdict on ${quote(entry.label)}: ${LOWER[entry.before] || entry.before} → ${LOWER[entry.after] || entry.after}${entry.note ? `. Reason: ${entry.note}` : ''}`;
        case 'verdict-reset': return `Went back to Engine 2's verdict on ${quote(entry.label)} (${LOWER[entry.after] || entry.after})`;
        case 'recorded': return `Recorded ${quote(entry.label)} (${entry.note})`;
        case 'take-chosen': return `Chose another take of ${quote(entry.label)} (${entry.note})`;
        case 'take-deleted': return `Deleted a take of ${quote(entry.label)} (${entry.note})`;
        case 'pptx': return `Made the PowerPoint${entry.label ? ` of ${quote(entry.label)}` : ''}`;
        case 'mp4': return `Made the MP4 video${entry.note ? ` ${entry.note}` : ''}`;
        case 'docx': return 'Made the Word file';
        case 'pdf': return 'Made the PDF';
        case 'cleared': return `Cleared the ${entry.note === 'narrative' ? 'narrative' : 'skit'}${entry.label ? ` ${quote(entry.label)}` : ''} (${entry.before})`;
        case 'final': return `Agreed that version ${entry.version} is final`;
        case 'unlocked': return `Unlocked the final version ${entry.version}`;
        default: return entry.action;
    }
}
const describeAny = entry => (entry.kind === 'activity' ? describeActivity(entry) : describeEntry(entry, entry.kind === 'narrative' ? 'narrative' : 'skit'));
const showsText = entry => entry.kind === 'activity' && ['answer', 'short-description', 'long-description', 'acts-imported', 'acts-saved', 'generated', 'built'].includes(entry.action);

// The full log of the draft, grouped by area, each group newest first.
function logSection(log) {
    if (!log?.entries?.length) return '<h2>Log</h2><p>No entries.</p>';
    const who = entry => (String(entry.editorId) === String(log.you) ? 'You' : `Workspace ${escapeHtml(entry.editorId)}`);
    const text = entry => (showsText(entry) && (entry.before || entry.after)
        ? `${entry.before ? `<br><span class="note">Before:</span> ${escapeHtml(entry.before).replace(/\n/g, '<br>')}` : ''}${entry.after ? `<br><span class="note">${entry.before ? 'After' : 'Text'}:</span> ${escapeHtml(entry.after).replace(/\n/g, '<br>')}` : ''}` : '');
    const groups = AREAS.map(([area, label]) => [label, log.entries.filter(entry => entry.area === area)]).filter(([, rows]) => rows.length);
    return `<h2>Log</h2><p>${log.entries.length} entr${log.entries.length === 1 ? 'y' : 'ies'}${log.more ? ' (the newest 1,000)' : ''}: everything done in this draft.</p>
${groups.map(([label, rows]) => `<h3>${escapeHtml(label)}</h3><table><tr><th>When</th><th>Who</th><th>Version</th><th>What</th></tr>${rows.map(e => `<tr><td>${escapeHtml(stamp(e.at))}</td><td>${who(e)}</td><td>${e.version ? `v${escapeHtml(e.version)}` : ''}</td><td>${escapeHtml(describeAny(e))}${e.kind !== 'activity' && e.note ? `<br><span class="note">Reason: ${escapeHtml(e.note)}</span>` : ''}${text(e)}</td></tr>`).join('')}</table>`).join('')}`;
}

const room = row => (!row.place || row.place === 'pure' ? `${FACE_LABEL[row.face]} (pure)` : row.place === 'inverse' ? `${FACE_LABEL[row.face]} inverse` : `${FACE_LABEL[row.face]} + ${FACE_LABEL[row.place]}`);
// Rule OFF: what the 36-room rule says (already filtered by Report Part 1 on the server).
function topSection(top) {
    if (!top) return '';
    const report = top.report;
    return `<h2>The top</h2><p>${escapeHtml(top.state)} · strain ${escapeHtml(top.strain_percent)}% · ${escapeHtml(top.level)}</p>${report ? `<ul>
${report.heavier_toward?.length ? `<li>Heavier toward ${escapeHtml(report.heavier_toward.join(', '))}</li>` : ''}
${report.places_still_empty?.length ? `<li>Rooms still empty: ${escapeHtml(report.places_still_empty.join(' · '))}</li>` : ''}
${report.places_with_wrong_facts?.length ? `<li>Wrong facts (${escapeHtml(report.wrong_facts)}) in: ${escapeHtml(report.places_with_wrong_facts.join(' · '))}</li>` : ''}</ul>` : ''}`;
}

// The Engine 2 check of the final version (null for Rule ON, which has no worksheet check), and the full log.
function finalReport({ result, log, title, version, kind, when = new Date() }) {
    const head = `<p>${kind === 'narrative' ? 'Narrative' : 'Skit'}: <strong>${escapeHtml(title || '')}</strong> · final version ${escapeHtml(version)}</p>`;
    let check = '<h2>Engine 2</h2><p>This course does not use the worksheet check (Rule ON).</p>';
    if (result) {
        const c = result.counts;
        const faces = Object.keys(FACE_LABEL).map(face => [face, result.items.filter(i => i.face === face)]).filter(([, rows]) => rows.length);
        check = `<p>Assignment: <strong>${escapeHtml(result.assignment.name)}</strong> · checked ${escapeHtml(stamp(result.checkedAt))} UTC</p>
<p>${c.done} done · ${c.partial} partly · ${c.missing} missing · ${c.wrong} wrong.</p>${topSection(result.top)}
${result.detail === 'off' ? '<p class="note">The findings are turned off for this course.</p>' : faces.map(([face, rows]) => `<h2>${FACE_LABEL[face]}</h2><ul>${rows.map(r => `<li><span class="tag ${escapeHtml(r.verdict)}">${escapeHtml(VERDICT[r.verdict])}</span> <strong>${escapeHtml(r.text)}</strong><br>${escapeHtml(r.finding ?? (['missing', 'wrong', 'partial'].includes(r.verdict) ? 'Look at this point again.' : ''))} <span class="note">(room ${escapeHtml(room(r))})</span>${
            r.overridden ? `<br><span class="note">Your decision: ${escapeHtml(VERDICT[r.verdict])} (Engine 2 said ${escapeHtml(VERDICT[r.engineVerdict])}).${r.note ? ' Reason: ' + escapeHtml(r.note) : ''}</span>` : ''}</li>`).join('')}</ul>`).join('')}`;
    }
    return htmlDocument('Final report', head + check + logSection(log), when);
}

module.exports = { finalReport, escapeHtml, describeAny, describeActivity, describeEntry, logSection };

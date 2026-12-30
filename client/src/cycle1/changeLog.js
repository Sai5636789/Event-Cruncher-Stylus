// How one entry of the skit's running log reads, on screen and in the downloaded report.
export const FIELD_LABEL = { title: 'title', text: 'spoken text', stageDirection: 'stage direction', thoughtWords: 'thought words', thoughtPicture: 'thought picture',
  reactions: 'reactions', narration: 'narration', background: 'background', pose: 'sitting or standing', onStage: 'on stage', entering: 'walks in', comment: 'comment',
  heading: 'heading', paragraphs: 'text', picture: 'picture description' };

export const who = (entry, you) => (entry.editorId === you ? 'You' : `Workspace ${entry.editorId}`);

// `noun` is what was approved: the skit, or the narrative (simulation type 1).
export function describeEntry(entry, noun = 'skit') {
  const field = FIELD_LABEL[entry.field] || entry.field;
  switch (entry.action) {
    case 'spin': return `New draft from Spin: “${entry.after}”`;
    case 'approve': return `Approved the ${noun}`;
    case 'revert': return `Went to ${entry.after} (from ${entry.before})`;
    case 'delete': return `Deleted ${entry.before} (“${entry.after}”)`;
    // The skit's own log calls the slide `slide`; the full log (GET /api/drafts/log) calls it `label`.
    case 'script': return `${entry.slide ?? entry.label} (Review draft): ${field} “${entry.before}” → “${entry.after}”`;
    case 'edit': return `${entry.slide ?? entry.label}: ${field} “${entry.before}” → “${entry.after}”`;
    default: return entry.action;
  }
}

// One line for a version in the version list, from the counts of what was done in it.
export function versionSummary(actions = {}) {
  const parts = [];
  if (actions.spin) parts.push('new draft from Spin');
  if (actions.script) parts.push(`${actions.script} change${actions.script === 1 ? '' : 's'} in Review draft`);
  if (actions.edit) parts.push(`${actions.edit} slide change${actions.edit === 1 ? '' : 's'}`);
  // Whether a version is approved is shown next to its number, so it is not repeated here.
  return parts.join(' · ') || 'saved';
}

export const when = value => new Date(value).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });

// The full log of a draft (item 6): its own entries (kind 'activity') and the skit's or narrative's log in one list.
export const AREAS = [['faces', 'Faces'], ['script', 'Script'], ['draft', 'Draft'], ['report', 'Report'], ['recordings', 'Recordings'], ['files', 'Files']];
export const AREA_LABEL = Object.fromEntries(AREAS);
const VERDICT = { done: 'done', partial: 'partly', missing: 'missing', wrong: 'wrong' };
const quote = text => `“${text}”`;
// One line for an entry; a long before or after text (a face answer, the Speech Acts) is shown under it by the caller.
export function describeActivity(entry) {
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
    case 'verdict': return `Changed Engine 2's verdict on ${quote(entry.label)}: ${VERDICT[entry.before] || entry.before} → ${VERDICT[entry.after] || entry.after}${entry.note ? `. Reason: ${entry.note}` : ''}`;
    case 'verdict-reset': return `Went back to Engine 2's verdict on ${quote(entry.label)} (${VERDICT[entry.after] || entry.after})`;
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
// Any entry of the full log: the skit's and narrative's own entries read as they do in the Change log.
export function describeAny(entry) {
  if (entry.kind === 'activity') return describeActivity(entry);
  return describeEntry(entry, entry.kind === 'narrative' ? 'narrative' : 'skit');
}
// The entries whose before and after text is shown in full under the line (the rest say it in the line).
export const showsText = entry => entry.kind === 'activity' && ['answer', 'short-description', 'long-description', 'acts-imported', 'acts-saved', 'generated', 'built'].includes(entry.action);

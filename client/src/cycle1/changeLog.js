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
    case 'script': return `${entry.slide} (Review draft): ${field} “${entry.before}” → “${entry.after}”`;
    case 'edit': return `${entry.slide}: ${field} “${entry.before}” → “${entry.after}”`;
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

import { balance } from './heavyTop';

// The student's balance for the open draft, which sets how much the ECS object nods ("trued" .. "untrued").
//   Rule OFF: the last worksheet check (Engine 2), with the student's own overrides.
//   Rule ON:  the student's tagged entries.
// Returns null when there is nothing to show yet (no assignment, nothing checked or tagged), or when the instructor
// hides the top and its numbers from students: then the object only circles smoothly.
export async function loadStudentBalance(get) {
  const { assignment } = await get('/api/workspace/assignment');
  if (!assignment) return null;
  const settings = assignment.settings || {};
  if (settings.showMeter === false) return null;
  let counts, stale = false;
  if (assignment.rule === 'on') {
    const body = await get('/api/entries');
    counts = body.entries?.length ? body.counts : null;
  } else {
    const body = await get('/api/engine2/result');
    counts = body.result?.counts || null;
    stale = !!body.stale;
  }
  if (!counts) return null;
  const mass = Number(counts.mass) || 0, links = Number(counts.links) || 0, knocks = Number(counts.knocks) || 0;
  return { R: balance(mass, links, settings.spinFactor ?? 1), mass, links, knocks, stale, rule: assignment.rule };
}

// How untrue the object is, 0 (only the smooth lean) .. 1 (the full nod).
// The balance R decides it: about 2 or more is steady, about 1 is where the top can only just stay up, 0.5 or less is falling.
// Each conflict with an agreed fact (a knock) adds a little nod even to a well-balanced top, capped at a third.
export function untrueFromBalance(state) {
  if (!state) return 0;
  const fromR = Math.max(0, Math.min(1, (2 - state.R) / 1.5));
  const fromKnocks = Math.min(1 / 3, 0.1 * (state.knocks || 0));
  return Math.min(1, Math.max(fromR, fromKnocks));
}

// One line for the student under the object.
export function balanceText(state) {
  if (!state) return '';
  const R = state.R.toFixed(2), checked = state.rule === 'on' ? 'your tagged entries' : 'your last worksheet check';
  const how = state.R >= 2 ? 'steady: it only circles' : state.R >= 1 ? 'it nods: the work is not quite balanced' : 'it nods hard: too weak to stay up';
  return `Balance ${R} from ${checked}, ${how}.${state.stale ? ' Your worksheets changed since; check again to update it.' : ''}`;
}

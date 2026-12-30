import { loadStudentBalance, untrueFromBalance, balanceText } from './studentBalance';

const getter = routes => async path => { if (!(path in routes)) throw new Error('unexpected ' + path); return routes[path]; };
const assignment = (rule, settings = {}) => ({ assignment: { id: 'a', rule, settings: { spinFactor: 1, showMeter: true, ...settings } } });

test('Rule OFF: the balance comes from the last worksheet check', async () => {
  const state = await loadStudentBalance(getter({ '/api/workspace/assignment': assignment('off'), '/api/engine2/result': { result: { counts: { links: 5, mass: 4, knocks: 3 } }, stale: true } }));
  expect(state.R).toBeCloseTo(0.625, 6);   // the hasty Hastings session
  expect(state.knocks).toBe(3);
  expect(state.stale).toBe(true);
  expect(untrueFromBalance(state)).toBeGreaterThan(0.9);   // full nod only at R 0.5 or less
  expect(untrueFromBalance({ R: 0.4, knocks: 0 })).toBe(1);
  expect(balanceText(state)).toMatch(/too weak to stay up.*check again/);
});

test('Rule ON: the balance comes from the tagged entries, with the spin factor', async () => {
  const state = await loadStudentBalance(getter({ '/api/workspace/assignment': assignment('on', { spinFactor: 1.3 }), '/api/entries': { entries: [{ id: 'e1' }], counts: { links: 5, mass: 4, knocks: 0 } } }));
  expect(state.R.toFixed(1)).toBe('1.1');
  expect(untrueFromBalance(state)).toBeGreaterThan(0.5);
});

test('nothing checked, no assignment, or the top hidden from students: no nod', async () => {
  expect(await loadStudentBalance(getter({ '/api/workspace/assignment': { assignment: null } }))).toBeNull();
  expect(await loadStudentBalance(getter({ '/api/workspace/assignment': assignment('off'), '/api/engine2/result': { result: null, stale: false } }))).toBeNull();
  expect(await loadStudentBalance(getter({ '/api/workspace/assignment': assignment('on'), '/api/entries': { entries: [], counts: { links: 0, mass: 0, knocks: 0 } } }))).toBeNull();
  expect(await loadStudentBalance(getter({ '/api/workspace/assignment': assignment('off', { showMeter: false }) }))).toBeNull();
  expect(untrueFromBalance(null)).toBe(0);
});

test('a steady top only circles; a conflict still adds a little nod', () => {
  expect(untrueFromBalance({ R: 3.33, knocks: 0 })).toBe(0);
  expect(untrueFromBalance({ R: 3.33, knocks: 1 })).toBeCloseTo(0.1, 6);
  expect(untrueFromBalance({ R: 3.33, knocks: 9 })).toBeCloseTo(1 / 3, 6);
  expect(untrueFromBalance({ R: 1.6, knocks: 0 })).toBeCloseTo(0.267, 2);
  expect(balanceText({ R: 2.45, rule: 'on' })).toBe('Balance 2.45 from your tagged entries, steady: it only circles.');
});

test("Rule OFF with Will Hasty's 36-room rule: the top's strain and wobble set the nod", async () => {
  const top = { state: 'Untrued', strain_percent: 40, wobble_deg: 2.75, lean_toward: ['How'], warning: false };
  const state = await loadStudentBalance(getter({ '/api/workspace/assignment': assignment('off'), '/api/engine2/result': { result: { counts: { links: 5, mass: 4, knocks: 3 }, top }, stale: false } }));
  expect(state.top).toBe(top);
  expect(untrueFromBalance(state)).toBeCloseTo(0.4, 6);
  expect(untrueFromBalance({ top: { ...top, state: 'Stopped' } })).toBe(1);
  expect(untrueFromBalance({ top: { ...top, state: 'Trued' } })).toBe(0);
  expect(balanceText(state)).toBe('The top wobbles (strain 40%, leaning toward How?). From your last worksheet check.');
});

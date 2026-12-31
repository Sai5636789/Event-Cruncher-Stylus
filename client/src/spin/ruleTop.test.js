import { createRuleTop, motionInput, ruleTopText } from './ruleTop';

const top = extra => ({ lean_deg: 20.7, lean_toward: ['How'], wobble_deg: 2.75, spin: 1.97, state: 'Untrued', strain_percent: 75, warning: false, ...extra });
// What the server sends for a full ECS, and for the same work after the rule's stop (Will's motion reads these fields).
const full = { loaded: 1, spin: 2, lean_deg: 15, wobble_deg: 0, stops: false, state: 'Trued', strain_percent: 0, still_empty: [] };
const stopped = { ...full, spin: 0, wobble_deg: 20.5, stops: true, state: 'Stopped', strain_percent: 112 };
const run = (sim, seconds) => { for (let t = 0; t < seconds; t += 0.05) sim.advance(0.05); };

test('a full ECS spins upright at its lean and does not fall', () => {
  const sim = createRuleTop();
  sim.show(full);
  run(sim, 4);
  expect(sim.lean()).toBeGreaterThan(10);
  expect(sim.lean()).toBeLessThan(20);
  expect(sim.falling()).toBe(false);
});

test("at the rule's stop it spins two more seconds, then falls; fixing the work stands it up again", () => {
  const sim = createRuleTop();
  sim.show(full); run(sim, 1);
  sim.show(stopped);
  run(sim, 1.5);
  expect(sim.falling()).toBe(false);                  // still spinning for two seconds
  run(sim, 5);
  expect(sim.falling()).toBe(true);
  expect(sim.lean()).toBeGreaterThan(40);             // down on a side
  sim.show(full);                                     // the student fixed the problem
  run(sim, 2);
  expect(sim.falling()).toBe(false);
  expect(sim.lean()).toBeLessThan(20);
});

test('drawing never fails without a canvas, and the hidden empty rooms fall back to the report', () => {
  const sim = createRuleTop();
  sim.show(full);
  expect(() => sim.paint(null)).not.toThrow();
  expect(() => sim.paint({ getContext: () => null })).not.toThrow();
  expect(motionInput({ report: { places_still_empty: ['Why / pure'] } }).still_empty).toEqual(['Why / pure']);
  expect(motionInput({}).still_empty).toEqual([]);
});

test('one plain line for the student', () => {
  expect(ruleTopText(top())).toBe('The top wobbles (strain 75%, heavier toward How?).');
  expect(ruleTopText(top({ warning: true, strain_percent: 85 }))).toMatch(/close to falling/);
  expect(ruleTopText(top({ state: 'Trued', strain_percent: 0, lean_toward: [] }))).toBe('The top spins true (strain 0%).');
  expect(ruleTopText(top({ state: 'Stopped', strain_percent: 120 }))).toMatch(/^The top lost its spin and fell .*Fix them and it stands up again\.$/);
});

import { leanAzimuth, poseAt, createRuleTop, ruleTopText } from './ruleTop';
import { leanOf } from './heavyTop';

const top = extra => ({ lean_deg: 20.7, lean_toward: ['How'], wobble_deg: 2.75, spin: 1.97, state: 'Untrued', strain_percent: 75, warning: false, ...extra });

test('it leans the way the rule says, and circles when the loading is even', () => {
  expect(leanAzimuth(['Where'])).toBeCloseTo(0, 6);
  expect(leanAzimuth(['How'])).toBeCloseTo(Math.PI / 2, 6);
  expect(leanAzimuth(['Where', 'When'])).toBeNull();
  expect(leanAzimuth([])).toBeNull();
});

test('the lean stays within the wobble of lean_deg, and a stopped top is still at its lean, not fallen', () => {
  for (const t of [0, 1.3, 5, 17]) {
    const { lean, pose } = poseAt(top(), t);
    expect(Math.abs(lean - 20.7)).toBeLessThanOrEqual(2.75 + 1e-9);
    expect(leanOf(pose)).toBeCloseTo(lean, 4);
  }
  const stopped = top({ state: 'Stopped', spin: 0 });
  expect(poseAt(stopped, 0).lean).toBe(20.7);
  expect(poseAt(stopped, 9).pose).toEqual(poseAt(stopped, 0).pose);      // it does not move once stopped
  const sim = createRuleTop(stopped);
  for (let i = 0; i < 60; i++) sim.advance();
  expect(sim.state.fallen).toBe(false);
  expect(sim.cfg.tipAngle).toBeNull();
});

test('one plain line for the student', () => {
  expect(ruleTopText(top())).toBe('The top wobbles (strain 75%, leaning toward How?).');
  expect(ruleTopText(top({ warning: true, strain_percent: 85 }))).toMatch(/close to stopping/);
  expect(ruleTopText(top({ state: 'Trued', strain_percent: 0, lean_toward: [] }))).toBe('The top spins true (strain 0%).');
  expect(ruleTopText(top({ state: 'Stopped', strain_percent: 120 }))).toMatch(/^The top has stopped/);
});

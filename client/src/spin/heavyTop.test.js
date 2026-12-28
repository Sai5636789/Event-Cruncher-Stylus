import { simulate, bestKicks, balance, createTop, leanOf } from './heavyTop';
import reference from './__fixtures__/spin_reference.json';

// spin_reference.json was written by running the Hastings test code (phys2.py) unchanged.
// Each case: mass (nk), links (nc), spin factor g, the knocks it chose, the frame it fell at, and the lean every 10th frame.
const cases = Object.entries(reference);

test.each(cases)('%s: balance number matches the Python code', (name, ref) => {
  expect(balance(ref.nk, ref.nc, ref.g)).toBeCloseTo(ref.R, 9);
});

test.each(cases)('%s: knock directions chosen are the same', (name, ref) => {
  const times = ref.kicks.map(([t]) => t);
  const got = times.length ? bestKicks({ mass: ref.nk, links: ref.nc, times, spinFactor: ref.g }) : [];
  expect(got.map(k => [k.t, k.size])).toEqual(ref.kicks.map(([t, s]) => [t, s]));
});

test.each(cases)('%s: lean over time matches the Python code', (name, ref) => {
  const kicks = ref.kicks.map(([t, size]) => ({ t, size }));
  const { frames, fell } = simulate({ mass: ref.nk, links: ref.nc, kicks, spinFactor: ref.g, seconds: 32 });
  expect(fell).toBe(ref.fell);
  const lean = frames.map(f => f.lean);
  ref.lean_every_10.forEach((value, i) => expect(Math.abs(lean[i * 10] - value)).toBeLessThan(0.05));
  expect(Math.min(...lean)).toBeCloseTo(ref.lo, 1);
  expect(Math.max(...lean)).toBeCloseTo(ref.hi, 1);
});

test('the three Hastings groups behave as in the overview', () => {
  const run = name => { const r = reference[name]; return simulate({ mass: r.nk, links: r.nc, kicks: r.kicks.map(([t, size]) => ({ t, size })), spinFactor: r.g }); };
  const A = run('A'), B = run('B'), C = run('C'), C13 = run('C13');
  expect(Math.max(...A.frames.map(f => f.lean)) - Math.min(...A.frames.map(f => f.lean))).toBeLessThan(1e-6); // steady, no wobble
  expect(B.fell).toBeNull();                                                                                   // nods but stays up
  expect(C.fell / 30).toBeCloseTo(5.6, 1);                                                                     // tips over at 5.6 s
  expect(C13.fell).toBeNull();                                                                                 // a stronger spin rescues it
  expect(Math.max(...C13.frames.map(f => f.lean))).toBeLessThan(34);
});

test('a live top can be knocked and stays a proper rotation', () => {
  const top = createTop({ mass: 4, links: 8 });
  for (let i = 0; i < 300; i++) { if (i === 60) top.knock(0.08); top.advance(); }
  const M = top.state.M;
  const det = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
  expect(det).toBeCloseTo(1, 9);
  expect(leanOf(M)).toBeLessThan(45);
});

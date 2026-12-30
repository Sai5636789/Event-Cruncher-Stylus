import { UP, DEFAULTS, rotationFromVector } from './heavyTop';

// Rule OFF: the top as Will Hasty's 36-room rule describes it (server/ecsRule/scube36, its output as `top`).
// The server does all the counting; this only draws it:
//   lean_deg toward lean_toward   the tilt from uneven loading (with no direction it circles slowly, like a real top)
//   wobble_deg                    an irregular wobble on top of the lean: every empty room and wrong fact shows here
//   spin / state                  spin 0 and "Stopped" at the failure point: it stops, it does not fall
// It has the same shape as heavyTop's createTop (state.pose, state.poseLean, advance), so spinDraw draws it unchanged.
// Will's horizontal axes: x = Where (+) / When (-), y = How (+) / Why (-). Drawn: x to the right, z towards the viewer.
const TOWARD = { Where: [1, 0, 0], When: [-1, 0, 0], How: [0, 0, 1], Why: [0, 0, -1] };
const CIRCLE_SECONDS = 14;      // one slow circle of the lean when it leans no particular way
const TURN_PER_SPIN = 240;      // degrees per second of turning about its own axis, for each unit of spin

const deg = d => d * Math.PI / 180;
const mul = (A, B) => {
  const C = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
  return C;
};

// Which way it leans, as an angle around the upright axis (radians), or null when the loading is even.
export function leanAzimuth(toward = []) {
  let x = 0, z = 0;
  for (const face of toward) if (TOWARD[face]) { x += TOWARD[face][0]; z += TOWARD[face][2]; }
  return Math.hypot(x, z) < 1e-9 ? null : Math.atan2(z, x);
}

// The lean and its direction at time t (seconds): an irregular wobble from two sines that never quite repeat.
export function poseAt(top, t) {
  const stopped = top.state === 'Stopped' || !top.spin;
  const wobble = stopped ? 0 : (top.wobble_deg || 0);
  const lean = Math.max(0, (top.lean_deg || 0) + wobble * (0.6 * Math.sin(2.3 * t) + 0.4 * Math.sin(3.7 * t + 1)));
  const fixed = leanAzimuth(top.lean_toward);
  const azimuth = (fixed ?? (stopped ? 0 : 2 * Math.PI * t / CIRCLE_SECONDS)) + (stopped ? 0 : deg(wobble) * Math.sin(1.7 * t + 2));
  const turn = stopped ? 0 : deg(TURN_PER_SPIN * top.spin * t);
  // Tip the upright axis towards the azimuth by the lean, after turning the body about its own axis.
  const d = [Math.cos(azimuth), 0, Math.sin(azimuth)];
  const axis = [UP[1] * d[2] - UP[2] * d[1], UP[2] * d[0] - UP[0] * d[2], UP[0] * d[1] - UP[1] * d[0]];
  const tilt = rotationFromVector(axis.map(x => x * deg(lean)));
  return { pose: mul(tilt, rotationFromVector(UP.map(x => x * turn))), lean };
}

export function createRuleTop(top) {
  const fps = DEFAULTS.fps;
  const state = { frame: 0, fallen: false, ...(() => { const p = poseAt(top, 0); return { pose: p.pose, poseLean: p.lean, M: p.pose }; })() };
  return {
    state,
    cfg: { tipAngle: null, fps },
    knock() {},
    advance() {
      state.frame += 1;
      const p = poseAt(top, state.frame / fps);
      state.pose = p.pose; state.M = p.pose; state.poseLean = p.lean;
      return state;
    },
  };
}

// One line for the student: what the top is doing and why, in plain words.
export function ruleTopText(top) {
  if (!top) return '';
  const strain = `strain ${top.strain_percent}%`;
  if (top.state === 'Stopped') return `The top has stopped (${strain}): too many wrong facts or too lopsided for this course.`;
  const leans = top.lean_toward?.length ? `, leaning toward ${top.lean_toward.map(face => face + '?').join(' and ')}` : '';
  if (top.state === 'Trued') return `The top spins true (${strain}).`;
  return `The top wobbles (${strain}${leans})${top.warning ? ': close to stopping' : ''}.`;
}

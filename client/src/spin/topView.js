// "Who? on top": the ECS top as the way into the six worksheets (Will Hasty's mock-up, Dec 2026).
// An octahedron standing on one vertex with the cube of the six questions inside. Who? is on top and What? at the bottom:
// the upright axis through them is the core binary. Pure functions, so the motion rules can be tested without a browser.
//
//   lean      always: the axis is tilted and circles slowly, so Who? and What? stay in view
//   nod       only when the work is unbalanced ("untrued"): an irregular nod on top of the lean
//   sideways  turning about the upright axis is free; it moves among the side faces and never brings What? up
//   vertical  resists and springs back; pushed far enough the top tips over and Who? and What? swap places
//
// World axes: x to the right, y up, z towards the viewer. Matrices are row-major arrays of 9 numbers.
export const FACE_NORMALS = Object.freeze({
  who: [0, 1, 0], what: [0, -1, 0],
  where: [1, 0, 0], when: [-1, 0, 0],
  how: [0, 0, 1], why: [0, 0, -1],
});
export const FACE_ORDER = ['who', 'what', 'where', 'when', 'how', 'why'];
export const label = face => face[0].toUpperCase() + face.slice(1) + '?';

export const VIEW = Object.freeze({
  elevation: 30,       // degrees the viewer looks down from (enough to see the Who? face on top)
  lean: 8,             // degrees the axis is always tilted
  leanPeriod: 14,      // seconds for one slow circle of the lean
  nod: 9,              // degrees of nod when fully untrued
  idleSpin: 14,        // degrees per second of idle turning
  maxPitch: 155,       // the vertical turn approaches this but cannot pass it by dragging alone
  pitchScale: 200,     // pixels of drag for the resistance to build up
  tipPitch: 132,       // degrees of vertical turn at which the top tips over
  squareWithin: 35,    // degrees: a face is "square to you" when its normal is this close to your line of sight
  holdSeconds: 1,      // how long a square face must be held still to open its worksheet
  yawPerPixel: 0.5,    // degrees of sideways turn per pixel of drag
});

const rad = d => d * Math.PI / 180;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const mulVec = (A, v) => [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];
const mul = (A, B) => {
  const C = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
  return C;
};
const rotX = d => { const c = Math.cos(rad(d)), s = Math.sin(rad(d)); return [1, 0, 0, 0, c, -s, 0, s, c]; };
const rotY = d => { const c = Math.cos(rad(d)), s = Math.sin(rad(d)); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
// Rotation by angle d (degrees) about a horizontal unit axis (k[1] = 0).
function rotAbout(k, d) {
  const a = rad(d), c = Math.cos(a), s = Math.sin(a), t = 1 - c, [x, y, z] = k;
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
}

// The viewer's line of sight (from the top towards the viewer) and the screen axes.
export function camera(elevation = VIEW.elevation) {
  const e = rad(elevation);
  return { toViewer: [0, Math.sin(e), Math.cos(e)], right: [1, 0, 0], up: [0, Math.cos(e), -Math.sin(e)] };
}

/**
 * The lean and the nod at time t (seconds). untrue 0 = trued (smooth circling only) .. 1 = fully untrued.
 * Returns the tilt matrix and the current lean in degrees.
 */
export function tilt(t, untrue = 0, { still = false } = {}) {
  const phase = still ? rad(35) : 2 * Math.PI * t / VIEW.leanPeriod;
  const nod = still ? 0 : untrue * VIEW.nod * (0.55 * Math.sin(2 * Math.PI * t / 2.3) + 0.3 * Math.sin(2 * Math.PI * t / 3.7 + 1.3) + 0.15 * Math.sin(2 * Math.PI * t / 1.1 + 0.4));
  const lean = Math.max(0, VIEW.lean + nod);
  // Lean towards the direction (cos phase, 0, sin phase): rotate about the horizontal axis at right angles to it.
  const axis = [Math.sin(phase), 0, -Math.cos(phase)];
  return { matrix: rotAbout(axis, lean), lean };
}

/** The top's orientation. state: { yaw, pitch, flipped }; tiltMatrix from tilt(). */
export function orientation({ yaw = 0, pitch = 0, flipped = false }, tiltMatrix = [1, 0, 0, 0, 1, 0, 0, 0, 1]) {
  return mul(tiltMatrix, mul(rotX(pitch), mul(rotY(yaw), flipped ? rotX(180) : rotY(0))));
}

/** Which face points up, and which is square to the viewer (null if none is within VIEW.squareWithin). */
export function upFace(M) {
  return FACE_ORDER.reduce((best, face) => (mulVec(M, FACE_NORMALS[face])[1] > mulVec(M, FACE_NORMALS[best])[1] ? face : best), 'who');
}
export function squareFace(M, cam = camera(), within = VIEW.squareWithin) {
  let best = null, bestDot = Math.cos(rad(within));
  for (const face of FACE_ORDER) {
    const d = dot(mulVec(M, FACE_NORMALS[face]), cam.toViewer);
    if (d >= bestDot) { best = face; bestDot = d; }
  }
  return best;
}

/** The vertical turn for a vertical drag of dy pixels (down = towards you): it builds resistance and never passes maxPitch. */
export function pitchFromDrag(dy) {
  return Math.sign(dy) * VIEW.maxPitch * (1 - Math.exp(-Math.abs(dy) / VIEW.pitchScale));
}
export const tips = pitch => Math.abs(pitch) >= VIEW.tipPitch;

/**
 * After a tip completes (pitch at ±180), the same orientation is "flipped, pitch 0": Rx(180)·Ry(yaw) = Ry(-yaw)·Rx(180).
 * So Who? and What? swap and the picture does not jump.
 */
export function afterTip(state) {
  return { ...state, yaw: -state.yaw, pitch: 0, flipped: !state.flipped };
}

/** One step of the spring that brings the vertical turn back (critically damped). Returns { pitch, velocity }. */
export function springBack(pitch, velocity, dt, stiffness = 60) {
  const damping = 2 * Math.sqrt(stiffness);
  const v = velocity + (-stiffness * pitch - damping * velocity) * dt;
  return { pitch: pitch + v * dt, velocity: v };
}

/** Where a body point is drawn: the top stands on its lowest vertex, which stays on the floor at (0, -3, 0). */
export function placeOnFloor(tiltMatrix, pitch) {
  const tipBody = mulVec(mul(tiltMatrix, rotX(pitch)), [0, -3, 0]);
  return [0 - tipBody[0], -3 - tipBody[1], 0 - tipBody[2]];
}

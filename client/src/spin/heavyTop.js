// The ECS spin: a real heavy top (nutation and precession), ported from the Hastings test code (phys.py / phys2.py).
// Pure functions, no browser or server code, so it runs live in the page and in tests.
//
//   mass (pull)  = 0.05 per contradiction            -> pulls the top over
//   spin         = 0.2 x spin factor per link         -> keeps it up
//   balance R    = 0.1 x links^2 / mass x factor^2    -> about 1 or more: it can stay up
//
// Matrices are row-major arrays of 9 numbers; vectors are arrays of 3.
export const UP = [0, 1, 0];
export const I1 = 2.0;           // tilt inertia
export const I3 = 1.0;           // spin inertia
export const DEFAULTS = Object.freeze({
  pullPerMass: 0.05,   // gravity pull per contradiction
  spinPerLink: 0.2,    // spin per complementarity
  spinFactor: 1.0,     // manager setting, multiplies the spin
  tipAngle: 45,        // degrees of lean at which the rim reaches the floor
  knockSize: 0.08,     // size of the knock for each mistake
  startLean: 20,       // degrees
  fps: 30,
  substeps: 20,
});

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => Math.sqrt(dot(a, a));
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (A, B) => {
  const C = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
  return C;
};
const mulVec = (A, v) => [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];
const transpose = A => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
const axpy = (A, B, k) => A.map((x, i) => x + B[i] * k);
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// Rotation by the vector v (axis x angle), Rodrigues.
export function rotationFromVector(v) {
  const a = norm(v);
  if (a < 1e-14) return IDENTITY.slice();
  const k = scale(v, 1 / a);
  const K = [0, -k[2], k[1], k[2], 0, -k[0], -k[1], k[0], 0];
  const KK = mul(K, K);
  return IDENTITY.map((x, i) => x + Math.sin(a) * K[i] + (1 - Math.cos(a)) * KK[i]);
}
// Nearest rotation to M (what the Python code does with an SVD): two Newton-Schulz steps. M is always nearly orthogonal here.
function reorthogonalize(M) {
  let X = M;
  for (let s = 0; s < 3; s++) {
    const XtX = mul(transpose(X), X);
    X = mul(X, XtX.map((x, i) => 1.5 * (i % 4 === 0 ? 1 : 0) - 0.5 * x));
  }
  return X;
}

export function leanOf(M) {
  const n = mulVec(M, UP);
  return Math.acos(Math.max(-1, Math.min(1, dot(n, UP)))) * 180 / Math.PI;
}

// Balance number: about 1 or more means the top can stay up.
export function balance(mass, links, spinFactor = 1) {
  return 0.1 * links * links / Math.max(mass, 1) * spinFactor * spinFactor;
}

/**
 * A top you can step live. Settings can be changed between steps (they only change the pull and the spin).
 * state: { M, L, lean, fallen: bool, fallAxis, fallStart (frames), frame }
 */
export function createTop({ mass, links, ...options }) {
  const cfg = { ...DEFAULTS, ...options };
  const top = { mass, links, cfg };
  const params = () => ({ mgl: cfg.pullPerMass * top.mass, w3: cfg.spinPerLink * cfg.spinFactor * top.links });
  const th = cfg.startLean * Math.PI / 180;
  const n0 = [Math.sin(th), Math.cos(th), 0];
  let ax = cross(UP, n0); ax = scale(ax, 1 / norm(ax));
  let M = rotationFromVector(scale(ax, th));
  const { mgl, w3 } = params();
  let L = scale(n0, I3 * w3);
  // A slow steady precession exists when the balance allows it: mgl = Om*I3*w3 - I1*Om^2*cos(th)
  const a = I1 * Math.cos(th), b = -I3 * w3, disc = b * b - 4 * a * mgl;
  if (disc >= 0) {
    const Om = (-b - Math.sqrt(disc)) / (2 * a);
    L = add(scale(n0, I3 * w3), scale(sub(UP, scale(n0, Math.cos(th))), I1 * Om));
  }
  const state = { M, L, lean: leanOf(M), fallen: false, fallAxis: null, fallStart: 0, frame: 0, pose: M, poseLean: leanOf(M) };
  top.state = state;

  const deriv = (Mx, Lx) => {
    const { mgl: g } = params();
    const n = mulVec(Mx, UP), l3 = dot(Lx, n);
    const w = add(scale(sub(Lx, scale(n, l3)), 1 / I1), scale(n, l3 / I3));
    const Wx = [0, -w[2], w[1], w[2], 0, -w[0], -w[1], w[0], 0];
    return [mul(Wx, Mx), scale(cross(UP, n), g)];
  };
  const rk4 = (Mx, Lx, dt) => {
    const [a1, b1] = deriv(Mx, Lx);
    const [a2, b2] = deriv(axpy(Mx, a1, dt / 2), add(Lx, scale(b1, dt / 2)));
    const [a3, b3] = deriv(axpy(Mx, a2, dt / 2), add(Lx, scale(b2, dt / 2)));
    const [a4, b4] = deriv(axpy(Mx, a3, dt), add(Lx, scale(b3, dt)));
    const Mn = Mx.map((x, i) => x + (a1[i] + 2 * a2[i] + 2 * a3[i] + a4[i]) * dt / 6);
    const Ln = Lx.map((x, i) => x + (b1[i] + 2 * b2[i] + 2 * b3[i] + b4[i]) * dt / 6);
    return [reorthogonalize(Mn), Ln];
  };

  // A knock (a mistake): a push on the spin axis. size is signed; the sign picks the direction.
  top.knock = size => {
    if (state.fallen) return;
    const n = mulVec(state.M, UP);
    let d = sub(UP, scale(n, dot(UP, n)));
    const len = norm(d);
    if (len < 1e-12) return;
    state.L = add(state.L, scale(d, size / len));
  };
  // One animation frame (1/fps of simulated time).
  top.advance = () => {
    const { fps, substeps, tipAngle } = cfg;
    state.lean = leanOf(state.M);
    if (!state.fallen && state.lean >= tipAngle) {
      state.fallen = true; state.fallStart = state.frame;
      const n = mulVec(state.M, UP), fa = cross(UP, n);
      state.fallAxis = scale(fa, 1 / norm(fa));
    }
    if (state.fallen) {
      // Rim touches the floor: drawn as a fall to 85 degrees over 1.2 s, then at rest.
      const lt = Math.min(85, tipAngle + (state.frame - state.fallStart) / fps / 1.2 * (85 - tipAngle));
      state.pose = rotationFromVector(scale(state.fallAxis, lt * Math.PI / 180));
      state.poseLean = lt;
    } else {
      state.pose = state.M; state.poseLean = state.lean;
      const dt = 1 / fps / substeps;
      for (let i = 0; i < substeps; i++) [state.M, state.L] = rk4(state.M, state.L, dt);
    }
    state.frame += 1;
    return state;
  };
  return top;
}

/**
 * Whole run with scheduled knocks, as in phys2.run: [{ t seconds, size }] -> frames of { M, lean } and the frame it fell at.
 */
export function simulate({ mass, links, kicks = [], seconds = 32, ...options }) {
  const top = createTop({ mass, links, ...options });
  const { fps } = top.cfg, at = new Map(kicks.map(k => [Math.floor(k.t * fps), k.size]));
  const frames = [];
  for (let f = 0; f < seconds * fps; f++) {
    // A knock only lands while the top is still up (not yet at the tip angle).
    if (at.has(f) && !top.state.fallen && leanOf(top.state.M) < top.cfg.tipAngle) top.knock(at.get(f));
    top.advance();
    frames.push({ M: top.state.pose, lean: top.state.poseLean });
  }
  return { frames, fell: top.state.fallen ? top.state.fallStart : null };
}

/** For each mistake time, the knock direction that makes the top nod most (the worst case), as in phys2.best_kicks. */
export function bestKicks({ mass, links, times, size = DEFAULTS.knockSize, seconds: _ignored, ...options }) {
  const fps = options.fps || DEFAULTS.fps, kicks = [];
  for (const t of times) {
    let best = null;
    for (const sign of [1, -1]) {
      const { frames } = simulate({ mass, links, kicks: [...kicks, { t, size: sign * size }], ...options, seconds: Math.floor(t) + 10 });
      const lean = frames.slice(Math.floor(t * fps)).map(f => f.lean);
      const range = Math.max(...lean) - Math.min(...lean);
      if (best === null || range > best.range) best = { range, sign };
    }
    kicks.push({ t, size: best.sign * size });
  }
  return kicks;
}

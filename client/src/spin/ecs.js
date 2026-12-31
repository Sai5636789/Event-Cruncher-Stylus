/* ECS live version, 30 Dec 2026. No libraries. A port of scube36.py (the rule) and spin_physics.py (the motion).
   In a web page:  const top = ECS.create(canvas);  top.update(entries, settings);  // call again after every change
   entries: [{face:"Why", place:"pure"|neighbor word|"inverse", answered:1, wrong_facts:0}]
   settings: severity 1-5, wobble_sensitivity 1-5, items_per_place, weight_placed (as in scube36.py). */
(function (root) {
"use strict";
// ---------------- the rule (same numbers as scube36.py, "powered" variant only) ----------------
const VEC = {Where:[1,0,0], When:[-1,0,0], How:[0,1,0], Why:[0,-1,0], Who:[0,0,1], What:[0,0,-1]};
const OPP = {Who:'What', What:'Who', Where:'When', When:'Where', How:'Why', Why:'How'};
const FACES = Object.keys(VEC);
const DEFAULTS = {items_per_place:1, pure_distance:2.0, neighbor_share:0.67, degrees_per_unit:3.0,
  top_heavy_per_unit:0.05, resting_lean:15.0, most_extra_lean:15.0, severity:3, brace_bonus:0.4,
  wobble_any:1.0, wobble_per_gap:0.25, wobble_per_wrong_fact:1.5};
const PLACES = [];
FACES.forEach(f => ['pure','inverse'].concat(FACES.filter(n => n !== f && n !== OPP[f])).forEach(p => PLACES.push([f,p])));
const LEVELS = {1:['very forgiving',0.50,16], 2:['forgiving',0.35,12], 3:['moderate',0.25,8], 4:['strict',0.15,6.5], 5:['very strict',0.08,5]};
const SENSITIVITY = {1:0.5, 2:0.75, 3:1.0, 4:1.5, 5:2.0};
const key = (f,p) => f + ' / ' + p;

function position(face, place, s) {
  if (place === 'inverse') return [0,0,0];
  if (place === 'pure') return VEC[face].map(a => s.pure_distance*a);
  return VEC[face].map((a,i) => a + s.neighbor_share*VEC[place][i]);
}
function questionsFor(f, p, s) {
  let n = s.items_per_place;
  if (typeof n === 'object') n = n[f+'/'+p] ?? n[f] ?? n.default ?? 1;
  if (!Number.isInteger(n) || n < 1) throw new Error('number of questions must be a whole number, 1 or more');
  const placed = (s.weight_placed || {})[f+'/'+p] || 0;
  if (!Number.isInteger(placed) || placed < 0 || placed > n) throw new Error(f+'/'+p+': cannot place more than its questions');
  return n - placed;
}
function judge(entries, settings) {
  const s = Object.assign({}, DEFAULTS, settings || {});
  const level = s.wobble_sensitivity ?? 3;
  if (!(level in SENSITIVITY)) throw new Error('wobble_sensitivity must be 1 to 5');
  if (!(s.severity in LEVELS)) throw new Error('severity must be 1 to 5');
  s.wobble_per_gap *= SENSITIVITY[level]; s.wobble_per_wrong_fact *= SENSITIVITY[level];
  const need = new Map(), share = new Map(), done = new Map(); let wrong = 0;
  PLACES.forEach(([f,p]) => { const k = key(f,p), n = questionsFor(f,p,s); need.set(k,n); share.set(k, n === 0 ? 1 : 0); done.set(k,0); });
  entries.forEach(e => {
    const k = key(e.face, e.place), a = e.answered ?? 1, w = e.wrong_facts ?? 0;
    if (!share.has(k)) throw new Error('no such place: ' + k);
    if (![a,w].every(v => Number.isInteger(v) && v >= 0)) throw new Error('counts must be whole numbers, 0 or more');
    wrong += w;
    if (need.get(k) === 0) return;
    done.set(k, Math.min(done.get(k) + a, need.get(k))); share.set(k, done.get(k) === need.get(k) ? 1 : 0);
  });
  let x = 0, y = 0, fill = 0, gaps = 0, total = 0, answered = 0, braces = 0;
  PLACES.forEach(([f,p]) => { const k = key(f,p), w = share.get(k), q = position(f,p,s);
    x += w*q[0]; y += w*q[1]; fill += w; if (w < 1) gaps++; total += need.get(k); answered += done.get(k); if (p === 'inverse') braces += w; });
  const z = PLACES.reduce((t,[f,p]) => t + share.get(key(f,p))*position(f,p,s)[2], 0);
  fill /= PLACES.length; braces /= 6; total = total || 1;
  const heavy = Math.max(0.5, 1 + s.top_heavy_per_unit*z);
  const cap = s.most_extra_lean, extra = cap*Math.tanh(s.degrees_per_unit*Math.hypot(x,y)*heavy/cap);
  const facesMissing = FACES.filter(f => !PLACES.some(([g,p]) => g === f && done.get(key(g,p)) > 0 && share.get(key(g,p)) === 1));
  let [name, errOk, lopOk] = LEVELS[s.severity];
  errOk = s.wrong_share_tolerated || errOk; lopOk = s.lopsided_tolerated || lopOk;
  const strain = (wrong/Math.max(answered, total/3)/errOk + Math.hypot(x,y)/lopOk) / (1 + s.brace_bonus*braces);
  const stops = strain >= 1 - 1e-9;
  return {ready_to_generate: facesMissing.length === 0, faces_without_entry: facesMissing, loaded: fill, level: name,
    strain_percent: Math.round(100*strain), stops: stops, spin: stops ? 0 : 1 + fill,
    lean_deg: s.resting_lean + extra, x: x, y: y,
    wobble_deg: (gaps || wrong) ? s.wobble_any + s.wobble_per_gap*gaps + s.wobble_per_wrong_fact*wrong : 0,
    still_empty: PLACES.map(([f,p]) => key(f,p)).filter(k => share.get(k) < 1)};
}

// ---------------- the motion (same numbers as spin_physics.py) ----------------
const I1 = 2, I3 = 1, MGL = 2, BASE_SPIN = 5, OFFSET = 0.01, BRAKE = 2.0, STIFF = 2000, DAMP = 90, GRIP = 0.5, H = 1/240;
const SIDES = [[1,0,1],[0,1,1],[-1,0,1],[0,-1,1]], POINTS = SIDES.concat([[0,0,2]]);
const add = (a,b,k) => a.map((v,i) => v + k*b[i]);
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const dot = (a,b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const unit = a => { const n = Math.sqrt(dot(a,a)); return a.map(v => v/n); };
// state: 12 numbers = body axes e1,e2,e3 then turning speed w in the top's own coordinates
function deriv(s, c, brake, floor) {
  const e1 = s.slice(0,3), e2 = s.slice(3,6), e3 = s.slice(6,9), w = s.slice(9,12);
  const om = [0,1,2].map(i => e1[i]*w[0] + e2[i]*w[1] + e3[i]*w[2]);
  const tq = cross(c, [-e1[2], -e2[2], -e3[2]]).map(t => MGL*t);
  const cr = cross(w, [I1*w[0], I1*w[1], I3*w[2]]);
  const dw = [(tq[0]-cr[0])/I1, (tq[1]-cr[1])/I1, (tq[2]-cr[2])/I3 - brake*w[2]];
  if (floor) {
    const T = [0,0,0];
    POINTS.forEach(v => {
      const r = [0,1,2].map(i => e1[i]*v[0] + e2[i]*v[1] + e3[i]*v[2]);
      if (r[2] >= 0) return;
      const u = cross(om, r), N = Math.max(0, -STIFF*r[2] - DAMP*u[2]), slide = Math.sqrt(u[0]*u[0] + u[1]*u[1] + 0.0025);
      cross(r, [-GRIP*N*u[0]/slide, -GRIP*N*u[1]/slide, N]).forEach((t,i) => T[i] += t);
    });
    dw[0] += dot(T,e1)/I1; dw[1] += dot(T,e2)/I1; dw[2] += dot(T,e3)/I3;
  }
  return cross(om,e1).concat(cross(om,e2), cross(om,e3), dw);
}
function step(s, c, h, braking) {
  const d = x => deriv(x, c, braking ? BRAKE : 0, braking);
  const a = d(s), b = d(add(s,a,h/2)), g = d(add(s,b,h/2)), e = d(add(s,g,h));
  const n = s.map((v,i) => v + h/6*(a[i] + 2*b[i] + 2*g[i] + e[i]));
  const e3 = unit(n.slice(6,9)); let e1 = n.slice(0,3); e1 = unit(add(e1, e3, -dot(e1,e3)));
  return e1.concat(cross(e3,e1), e3, n.slice(9,12));
}
const leanOf = s => Math.acos(Math.max(-1, Math.min(1, s[8])))*180/Math.PI;
function start(lean, spin, bump) {
  const t = lean*Math.PI/180, W = (I3*spin - Math.sqrt((I3*spin)**2 - 4*I1*MGL*Math.cos(t)))/(2*I1*Math.cos(t));
  return [Math.cos(t),0,-Math.sin(t), 0,1,0, Math.sin(t),0,Math.cos(t), -W*Math.sin(t), bump, spin];
}
function swing(lean, spin, bump) {
  let s = start(lean,spin,bump), lo = lean, hi = lean;
  for (let i = 0; i < 500; i++) { s = step(s,[0,0,1],0.01,false); const a = leanOf(s); lo = Math.min(lo,a); hi = Math.max(hi,a); }
  return hi - lo;
}
function bumpFor(lean, spin, wob) {
  if (wob <= 0) return 0;
  let lo = 0, hi = 2;
  for (let i = 0; i < 14; i++) { const m = (lo+hi)/2; if (swing(lean,spin,m) < wob) lo = m; else hi = m; }
  return (lo+hi)/2;
}
const shownNod = w => w <= 21 ? w : 21 + 4*Math.tanh((w-21)/20);
function motionFor(r) {
  let x = 0, y = 0;   // where the filled rooms put the weight
  const empty = new Set(r.still_empty);
  PLACES.forEach(([f,p]) => { if (!empty.has(key(f,p))) { const q = position(f,p,DEFAULTS); x += q[0]; y += q[1]; } });
  const spin = BASE_SPIN*(r.spin || 1 + Math.round(r.loaded*100)/100), lean = Math.round(r.lean_deg*10)/10;
  return {c: [OFFSET*x, OFFSET*y, 1], s: start(lean, spin, bumpFor(lean, spin, shownNod(Math.round(r.wobble_deg*100)/100)))};
}

// ---------------- easing from one state to another after a change (for the screen only, not physics) ----------------
function toQ(s) {
  const m00=s[0], m10=s[1], m20=s[2], m01=s[3], m11=s[4], m21=s[5], m02=s[6], m12=s[7], m22=s[8], tr = m00+m11+m22; let q;
  if (tr > 0) { const k = 2*Math.sqrt(tr+1); q = [k/4, (m21-m12)/k, (m02-m20)/k, (m10-m01)/k]; }
  else if (m00 > m11 && m00 > m22) { const k = 2*Math.sqrt(1+m00-m11-m22); q = [(m21-m12)/k, k/4, (m01+m10)/k, (m02+m20)/k]; }
  else if (m11 > m22) { const k = 2*Math.sqrt(1+m11-m00-m22); q = [(m02-m20)/k, (m01+m10)/k, k/4, (m12+m21)/k]; }
  else { const k = 2*Math.sqrt(1+m22-m00-m11); q = [(m10-m01)/k, (m02+m20)/k, (m12+m21)/k, k/4]; }
  return q;
}
function mix(a, b, t) {
  const p = toQ(a); let q = toQ(b), d = p.reduce((v,x,i) => v + x*q[i], 0);
  if (d < 0) { q = q.map(x => -x); d = -d; }
  let m;
  if (d > 0.9995) m = p.map((x,i) => x + t*(q[i]-x));
  else { const th = Math.acos(d); m = p.map((x,i) => (Math.sin((1-t)*th)*x + Math.sin(t*th)*q[i])/Math.sin(th)); }
  const n = Math.hypot(...m), [w,x,y,z] = m.map(v => v/n);
  return [1-2*(y*y+z*z), 2*(x*y+w*z), 2*(x*z-w*y), 2*(x*y-w*z), 1-2*(x*x+z*z), 2*(y*z+w*x), 2*(x*z+w*y), 2*(y*z-w*x), 1-2*(x*x+y*y)];
}

// ---------------- the live top ----------------
const EASE = 0.8, SHOW_BEFORE_BRAKE = 2.0;
function live() {
  let cur = null, old = null, ease = 1, brakeIn = null, braking = false, rule = null, carry = 0, last = '';
  return {
    // use update() to let this file judge the entries, or show() with the result of scube36.py
    update(entries, settings) { return this.show(judge(entries, settings)); },
    show(r) {
      const sig = JSON.stringify([r.still_empty, r.loaded, r.lean_deg, r.wobble_deg, r.stops]);
      rule = r;
      if (sig === last) return r;
      last = sig;
      if (r.stops && braking) return r;                 // already falling or down: it stays down
      const next = motionFor(r);
      if (cur) {                                         // carry on smoothly from where it is
        const still = braking || old !== null;
        old = {s: this.axes().concat(cur.s.slice(9)), c: cur.c, still: still}; ease = 0;
      }
      cur = next; braking = false; brakeIn = r.stops ? SHOW_BEFORE_BRAKE : null;
      return r;
    },
    advance(dt) {
      if (!cur) return;
      carry += Math.min(dt, 0.1);
      while (carry >= H) {
        carry -= H;
        cur.s = step(cur.s, cur.c, H, braking);
        if (old) { ease = Math.min(1, ease + H/EASE); if (!old.still) old.s = step(old.s, old.c, H, false); if (ease >= 1) old = null; }
        if (brakeIn !== null) { brakeIn -= H; if (brakeIn <= 0) { braking = true; brakeIn = null; } }
      }
    },
    axes() {
      if (!cur) return null;
      if (!old) return cur.s.slice(0,9);
      return mix(old.s, cur.s, ease*ease*(3-2*ease));
    },
    info: () => ({rule: rule, braking: braking, lean: cur ? leanOf(cur.s) : 0})
  };
}

// ---------------- drawing on a canvas ----------------
function paint(canvas, a) {
  const g = canvas.getContext('2d'), W = canvas.width, Hh = canvas.height, U = Math.min(W/4.2, Hh/3.3), el = 22*Math.PI/180;
  g.clearRect(0,0,W,Hh);
  const flat = p => [W/2 + U*p[0], Hh*0.8 - U*(p[2]*Math.cos(el) + p[1]*Math.sin(el))];
  const P = v => flat([0,1,2].map(i => a[i]*v[0] + a[3+i]*v[1] + a[6+i]*(v[2]+1)));
  const line = (p,q,color,w) => { g.strokeStyle = color; g.lineWidth = w*U/130; g.beginPath(); g.moveTo(...p); g.lineTo(...q); g.stroke(); };
  g.fillStyle = '#efede6'; g.beginPath(); g.ellipse(W/2, Hh*0.8, 1.75*U, 1.75*U*Math.sin(el), 0, 0, 2*Math.PI); g.fill();   // the floor
  const oct = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]], cube = [];
  [-1,1].forEach(i => [-1,1].forEach(j => [-1,1].forEach(k => cube.push([i/3,j/3,k/3]))));
  const tet = cube.filter(v => v[0]*v[1]*v[2] > 0);
  tet.forEach((p,i) => tet.slice(i+1).forEach(q => line(P(p), P(q), '#b39ad0', 1)));
  cube.forEach((p,i) => cube.slice(i+1).forEach(q => { if (p.filter((v,n) => v !== q[n]).length === 1) line(P(p), P(q), '#c4502f', 1.4); }));
  oct.forEach((p,i) => oct.slice(i+1).forEach(q => { if (dot(p,q) === 0) line(P(p), P(q), '#1f2a44', 2); }));
  g.font = 'bold ' + Math.round(U/8.5) + 'px sans-serif'; g.textAlign = 'center';
  FACES.forEach(f => {
    const v = VEC[f].map(x => x/3), p = P(v), dir = [0,1,2].map(i => a[i]*v[0] + a[3+i]*v[1] + a[6+i]*v[2]);
    g.fillStyle = (dir[2]*Math.sin(el) - dir[1]*Math.cos(el)) >= 0 ? '#1f2a44' : '#9a9fb0';   // faces turned away are fainter
    g.fillText(f + '?', p[0], p[1]);
  });
}
function create(canvas) {
  const top = live(); let t0 = null;
  function frame(t) {
    if (t0 !== null) top.advance((t - t0)/1000);
    t0 = t; const a = top.axes(); if (a) paint(canvas, a);
    root.requestAnimationFrame(frame);
  }
  root.requestAnimationFrame(frame);
  return top;
}
const api = {create, live, judge, paint, step, leanOf, motionFor, PLACES, FACES};
if (typeof module !== 'undefined') module.exports = api; else root.ECS = api;
})(typeof window !== 'undefined' ? window : globalThis);

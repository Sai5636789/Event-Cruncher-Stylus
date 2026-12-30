import { UP, DEFAULTS } from './heavyTop';

// Drawing of the ECS top and its lean graph, shared by the live demo page and the review screen.
export const SECONDS = 32;
export const W = 420, H = 430;
const C = { bg: '#fbf8f1', grid: '#cfc7b6', ink: '#1f2430', muted: '#7b808c', body: '#d9653b', shell: '#7b808c', gold: '#c9a227', blue: '#3e6FB0', red: '#c8553d', good: '#2a9d8f' };

const OCT = [[3, 0, 0], [-3, 0, 0], [0, 3, 0], [0, -3, 0], [0, 0, 3], [0, 0, -3]];
const OCT_EDGES = [];
for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) if (!OCT[i].every((x, k) => x === -OCT[j][k])) OCT_EDGES.push([i, j]);
const CUBE = [];
for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) CUBE.push([x, y, z]);
const CUBE_EDGES = [];
for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (CUBE[i].filter((x, k) => x !== CUBE[j][k]).length === 1) CUBE_EDGES.push([i, j]);

const yaw = 28 * Math.PI / 180, pitch = 16 * Math.PI / 180;
const camR = [Math.cos(yaw), 0, -Math.sin(yaw)];
const cam0 = [-Math.sin(yaw), 0, -Math.cos(yaw)];
const camU = cam0.map((x, i) => Math.cos(pitch) * UP[i] + Math.sin(pitch) * x);
const SCALE = 31, CX = W / 2, CY = 175;
const project = p => [CX + SCALE * (p[0] * camR[0] + p[1] * camR[1] + p[2] * camR[2]), CY - SCALE * (p[0] * camU[0] + p[1] * camU[1] + p[2] * camU[2])];
const tip = [0, -3, 0];
const rotate = (M, v) => [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2], M[6] * v[0] + M[7] * v[1] + M[8] * v[2]];

function strokeEdges(ctx, pts, edges, color, width, alpha = 1) {
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.globalAlpha = alpha; ctx.beginPath();
  for (const [i, j] of edges) { ctx.moveTo(pts[i][0], pts[i][1]); ctx.lineTo(pts[j][0], pts[j][1]); }
  ctx.stroke(); ctx.globalAlpha = 1;
}

export function draw(canvas, top, history, kicks, tipAngle) {
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== W * dpr) { canvas.width = W * dpr; canvas.height = H * dpr; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.clearRect(0, 0, W, H);
  // floor ring and the vertical axis
  ctx.strokeStyle = C.grid; ctx.lineWidth = 1.5; ctx.beginPath();
  for (let k = 0; k <= 90; k++) { const u = k / 90 * 2 * Math.PI, p = project([2 * Math.cos(u), -3, 2 * Math.sin(u)]); k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); }
  ctx.stroke();
  ctx.setLineDash([8, 7]); ctx.strokeStyle = C.gold; ctx.lineWidth = 2; ctx.globalAlpha = .9;
  const a = project(tip), b = project([0, 4, 0]); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  ctx.setLineDash([]); ctx.globalAlpha = 1;
  // the top: octahedron shell and cube, standing on its tip
  const M = top.state.pose, n = rotate(M, UP), cen = [tip[0] + 3 * n[0], tip[1] + 3 * n[1], tip[2] + 3 * n[2]];
  const at = v => { const r = rotate(M, v); return project([r[0] + cen[0], r[1] + cen[1], r[2] + cen[2]]); };
  strokeEdges(ctx, OCT.map(at), OCT_EDGES, C.shell, 2);
  strokeEdges(ctx, CUBE.map(at), CUBE_EDGES, C.body, 3);
  const spine = [project(tip), project([cen[0] + 3 * n[0], cen[1] + 3 * n[1], cen[2] + 3 * n[2]])];
  ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(...spine[0]); ctx.lineTo(...spine[1]); ctx.stroke();
  ctx.fillStyle = C.ink; ctx.beginPath(); ctx.arc(spine[0][0], spine[0][1], 4.5, 0, 7); ctx.fill();
  // lean over time
  const gx = 44, gy = 322, gw = W - 70, gh = 78, Y = d => gy + gh - d / 90 * gh;
  ctx.font = '12px system-ui, sans-serif'; ctx.fillStyle = C.muted; ctx.textAlign = 'right'; ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
  for (const d of [0, 30, 60, 90]) { ctx.beginPath(); ctx.moveTo(gx, Y(d)); ctx.lineTo(gx + gw, Y(d)); ctx.stroke(); ctx.fillText(String(d), gx - 6, Y(d) + 4); }
  if (tipAngle != null) { ctx.strokeStyle = C.red; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(gx, Y(tipAngle)); ctx.lineTo(gx + gw, Y(tipAngle)); ctx.stroke(); ctx.setLineDash([]); }   // the Rule OFF top has no tip angle: it stops, it does not fall
  ctx.strokeStyle = C.muted; ctx.lineWidth = 1.5;
  for (const k of kicks) { const x = gx + gw * k / (SECONDS * DEFAULTS.fps); ctx.beginPath(); ctx.moveTo(x, gy); ctx.lineTo(x, gy + gh); ctx.stroke(); }
  ctx.strokeStyle = C.blue; ctx.lineWidth = 2.4; ctx.beginPath();
  history.forEach((lean, i) => { const x = gx + gw * i / (SECONDS * DEFAULTS.fps); i ? ctx.lineTo(x, Y(lean)) : ctx.moveTo(x, Y(lean)); });
  ctx.stroke();
  ctx.fillStyle = C.muted; ctx.textAlign = 'center'; ctx.fillText('Lean over time (degrees)', W / 2, gy - 8);
}


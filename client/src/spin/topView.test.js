import { FACE_NORMALS, VIEW, afterTip, camera, mulVec, orientation, pitchFromDrag, placeOnFloor, squareFace, tilt, tips, upFace } from './topView';

const close = (a, b, eps = 1e-9) => a.every((x, i) => Math.abs(x - b[i]) < eps);
const still = tilt(0, 0, { still: true }).matrix;

test('Who? is on top and What? at the bottom, with the lean always there', () => {
  const M = orientation({ yaw: 0, pitch: 0, flipped: false }, still);
  expect(upFace(M)).toBe('who');
  const up = mulVec(M, FACE_NORMALS.who);
  expect(Math.acos(up[1]) * 180 / Math.PI).toBeCloseTo(VIEW.lean, 6);
  expect(mulVec(M, FACE_NORMALS.what)[1]).toBeLessThan(-0.9);
});

test('the sideways turn moves among the side faces and never brings What? up', () => {
  for (let yaw = 0; yaw < 360; yaw += 15) {
    const M = orientation({ yaw, pitch: 0, flipped: false });
    expect(upFace(M)).toBe('who');
    expect(['how', 'where', 'why', 'when', null]).toContain(squareFace(M));
  }
  expect(squareFace(orientation({ yaw: 0 }))).toBe('how');
  expect(squareFace(orientation({ yaw: 90 }))).toBe('when');
  expect(squareFace(orientation({ yaw: 180 }))).toBe('why');
  expect(squareFace(orientation({ yaw: -90 }))).toBe('where');
});

test('the vertical turn resists: Who? can be held square to you, and only a hard push tips the top', () => {
  expect(squareFace(orientation({ pitch: 60 }))).toBe('who');
  expect(squareFace(orientation({ pitch: -120 }))).toBe('what');
  expect(squareFace(orientation({ pitch: 0 }))).not.toBe('who');   // standing upright, Who? is seen on top, not square to you
  expect(pitchFromDrag(1e6)).toBeLessThanOrEqual(VIEW.maxPitch);   // dragging alone never passes maxPitch
  expect(tips(pitchFromDrag(150))).toBe(false);
  expect(tips(pitchFromDrag(400))).toBe(true);
  expect(pitchFromDrag(-400)).toBeLessThan(-VIEW.tipPitch);
});

test('tipping over swaps Who? and What? without a jump in the picture', () => {
  const state = { yaw: 37, pitch: 180, flipped: false };
  const before = orientation(state, still), after = orientation(afterTip(state), still);
  expect(close(before, after)).toBe(true);
  expect(upFace(after)).toBe('what');
  expect(upFace(orientation(afterTip(afterTip(state)), still))).toBe('who');
});

test('the top stands on its lowest vertex on the floor, whatever the lean and vertical turn', () => {
  for (const pitch of [0, 40, -60]) {
    const T = tilt(3.2, 0.5).matrix, M = orientation({ yaw: 20, pitch }, T), offset = placeOnFloor(T, pitch);
    const bottom = mulVec(M, [0, -3, 0]);
    expect(close([bottom[0] + offset[0], bottom[1] + offset[1], bottom[2] + offset[2]], [0, -3, 0], 1e-9)).toBe(true);
  }
});

test('a trued top only circles; an untrued one also nods', () => {
  const leans = untrue => Array.from({ length: 200 }, (_, i) => tilt(i * 0.07, untrue).lean);
  const spread = list => Math.max(...list) - Math.min(...list);
  expect(spread(leans(0))).toBeLessThan(1e-9);
  expect(spread(leans(1))).toBeGreaterThan(5);
  expect(camera().toViewer[1]).toBeGreaterThan(0);
});

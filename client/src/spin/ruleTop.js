import ECS from './ecs';

// Rule OFF: the top as Will Hasty's 36-room rule describes it (server/ecsRule/scube36, its output as `top`).
// The server does all the counting (scube36.py through judge() in spin_physics.py, with the instructor's wobble dial).
// The motion and the drawing are Will's ecs.js (trial of 30 Dec 2026), used unchanged and fed only with show(result),
// so only the server's copy of the rule decides anything:
//   spin, lean_deg     how fast it is set spinning and the angle it is set down at; it circles like a real top
//   wobble_deg         a bump at the start, so it nods regularly: every empty room and wrong fact shows here
//   stops              at the failure point it spins 2 more seconds, then loses its spin and falls on a side;
//                      fixing the problem stands it up again
// A change eases in over 0.8 seconds.

// The result as ecs.js reads it. With Report Part 1 on "hints" the server leaves out still_empty but keeps the empty
// rooms in the report; with "off" neither is sent, and the weight is then drawn evenly (a small effect on the motion only).
export const motionInput = top => ({ ...top, still_empty: top.still_empty ?? top.report?.places_still_empty ?? [] });

// One live top: show(result) after every check, advance(seconds) each frame, paint(canvas) to draw it.
export function createRuleTop() {
  const live = ECS.live();
  return {
    show: top => live.show(motionInput(top)),
    advance: seconds => live.advance(seconds),
    lean: () => live.info().lean,
    falling: () => live.info().braking,
    paint(canvas) {
      const axes = live.axes();
      if (axes && canvas?.getContext?.('2d')) ECS.paint(canvas, axes);
    },
  };
}

// One line for the student: what the top is doing and why, in plain words.
export function ruleTopText(top) {
  if (!top) return '';
  const strain = `strain ${top.strain_percent}%`;
  if (top.state === 'Stopped') return `The top lost its spin and fell (${strain}): too many wrong facts or too lopsided for this course. Fix them and it stands up again.`;
  const heavier = top.lean_toward?.length ? `, heavier toward ${top.lean_toward.map(face => face + '?').join(' and ')}` : '';
  if (top.state === 'Trued') return `The top spins true (${strain}).`;
  return `The top wobbles (${strain}${heavier})${top.warning ? ': close to falling' : ''}.`;
}

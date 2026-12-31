import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createTop, bestKicks, balance, leanOf, DEFAULTS } from './heavyTop';
import { draw, W, H, SECONDS } from './spinDraw';
import { createRuleTop, ruleTopText } from './ruleTop';

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Knocks (mistakes) land at these times in the picture. More than four are still counted in the mass, just not drawn separately.
const KNOCK_TIMES = [8, 14, 20, 26];

/**
 * One ECS top for a real set of counts (the review screen).
 * Rule ON props: mass, links, knocks (number of mistakes), settings { spinFactor, tipAngle, knockSize }, speed.
 * Rule OFF passes rule instead: the output of Will Hasty's 36-room rule, moved and drawn by his ecs.js (see ruleTop.js).
 */
export default function SpinTop(props) {
  return props.rule ? <RuleSpinTop {...props} /> : <PhysicsSpinTop {...props} />;
}

// Rule OFF. The speed setting stays display only: 2 (the default) is Will's own pace.
const RULE_W = 760, RULE_H = 520;
function RuleSpinTop({ rule, settings, speed: speedProp, label }) {
  const speed = speedProp ?? settings?.speed ?? 2;
  const canvasRef = useRef(null), top = useRef(null);
  const [playing, setPlaying] = useState(() => !reducedMotion());
  if (!top.current) top.current = createRuleTop();
  // A new check eases the top into its new motion (or makes it fall, or stands it up again); the same result changes nothing.
  useEffect(() => { top.current.show(rule); top.current.paint(canvasRef.current); }, [rule]);
  useEffect(() => {
    let raf, last = performance.now();
    const tick = now => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      if (playing) top.current.advance(dt * speed / 2);
      top.current.paint(canvasRef.current);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed]);
  const text = ruleTopText(rule);
  return (
    <figure className="spin-top">
      <canvas ref={canvasRef} width={RULE_W} height={RULE_H} style={{ width: '100%', aspectRatio: `${RULE_W} / ${RULE_H}` }} role="img" aria-label={`${label || 'Spinning top'}: ${text}`} />
      <figcaption>
        <label className="spin-top-strain">Strain <meter min={0} max={100} low={60} high={80} optimum={0} value={Math.min(100, rule.strain_percent)} /> {rule.strain_percent}%</label>
        <strong className={rule.state === 'Stopped' || rule.warning ? 'spin-top-low' : 'spin-top-ok'} role="status"> {text}</strong>
        <button type="button" onClick={() => setPlaying(p => !p)} aria-pressed={playing}>{playing ? 'Pause' : 'Play'}</button>
      </figcaption>
    </figure>
  );
}

// Rule ON: the heavy-top physics with knocks for mistakes.
function PhysicsSpinTop({ mass, links, knocks = 0, settings, speed: speedProp, label }) {
  const speed = speedProp ?? settings?.speed ?? 2;       // the manager's speed setting, unless a caller overrides it
  const canvasRef = useRef(null), sim = useRef(null);
  const [playing, setPlaying] = useState(() => !reducedMotion());
  const [status, setStatus] = useState({ lean: 0, fallen: false, t: 0 });
  const times = KNOCK_TIMES.slice(0, Math.min(knocks, KNOCK_TIMES.length));
  const config = { spinFactor: settings.spinFactor, tipAngle: settings.tipAngle, knockSize: settings.knockSize };
  const key = JSON.stringify([mass, links, times, config]);
  const kicks = useMemo(() => times.length ? bestKicks({ mass, links, times, size: config.knockSize, spinFactor: config.spinFactor, tipAngle: config.tipAngle }) : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key]);
  const R = balance(mass, links, config.spinFactor);

  useEffect(() => {
    const top = createTop({ mass, links, ...config });
    sim.current = { top, history: [leanOf(top.state.M)], acc: 0, kicks: new Map(kicks.map(k => [Math.floor(k.t * DEFAULTS.fps), k.size])) };
    draw(canvasRef.current, top, sim.current.history, kicks.map(k => Math.floor(k.t * DEFAULTS.fps)), top.cfg.tipAngle);
    setStatus({ lean: leanOf(top.state.M), fallen: false, t: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, kicks]);

  useEffect(() => {
    let raf, last = performance.now(), shown = 0;
    const tick = now => {
      raf = requestAnimationFrame(tick);
      const s = sim.current, dt = Math.min(0.1, (now - last) / 1000); last = now;
      if (!s) return;
      const { top } = s, fps = DEFAULTS.fps;
      if (playing && top.state.frame < SECONDS * fps) {
        s.acc += dt * speed * fps;
        while (s.acc >= 1 && top.state.frame < SECONDS * fps) {
          s.acc -= 1;
          const f = top.state.frame;
          if (s.kicks.has(f) && !top.state.fallen && leanOf(top.state.M) < top.cfg.tipAngle) top.knock(s.kicks.get(f));
          top.advance(); s.history.push(top.state.poseLean);
        }
      }
      draw(canvasRef.current, top, s.history, [...s.kicks.keys()], top.cfg.tipAngle);
      if (now - shown > 200) { shown = now; setStatus({ lean: top.state.poseLean, fallen: top.state.fallen, t: top.state.frame / fps }); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed]);

  const verdict = status.fallen ? 'The top has tipped over.' : `The top is standing (lean ${status.lean.toFixed(0)}°).`;
  return (
    <figure className="spin-top">
      <canvas ref={canvasRef} style={{ width: '100%', aspectRatio: `${W} / ${H}` }} role="img" aria-label={`${label || 'Spinning top'}: ${verdict} Balance ${R.toFixed(2)}.`} />
      <figcaption>
        <strong className={R >= 1 ? 'spin-top-ok' : 'spin-top-low'}>Balance R = {R.toFixed(2)}</strong> {R >= 1 ? '(can stay up)' : '(too weak to stay up)'}
        <span role="status"> · {verdict}</span>
        <button type="button" onClick={() => setPlaying(p => !p)} aria-pressed={playing}>{playing ? 'Pause' : 'Play'}</button>
      </figcaption>
    </figure>
  );
}

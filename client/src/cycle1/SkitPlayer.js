import React, { useCallback, useEffect, useRef, useState } from 'react';

// Plays the slides of an approved skit while its PowerPoint is being made: each slide shows as soon as its picture is
// ready. When the PowerPoint is finished it can be downloaded here. The slides have no voice.
const HOLD = { title: 3500, narration: 5000, line: 3000 };
// A slide stays up about as long as it takes to read it.
const readingTime = slide => Math.max(HOLD[slide.kind] || 3000, 1500 + (slide.chars || 0) * 70);

function status(build, building) {
  if (build.ready < build.total) return building ? `Making the slides: ${build.ready} of ${build.total} ready.` : `${build.ready} of ${build.total} slides are ready.`;
  if (!build.pptx) return building ? `All ${build.total} slides are ready. Making the PowerPoint…` : `All ${build.total} slides are ready.`;
  return 'The PowerPoint is ready.';
}

export default function SkitPlayer({ build, assetUrl, building, failed, onContinue }) {
  const slides = build?.slides || [];
  const [index, setIndex] = useState(0), [playing, setPlaying] = useState(false);
  const started = useRef(false);
  const slide = slides[Math.min(index, Math.max(slides.length - 1, 0))];
  const next = useCallback(() => setIndex(i => { if (i + 1 >= slides.length) { setPlaying(false); return i; } return i + 1; }), [slides.length]);
  // A slide that is still being made holds the player until its picture is ready.
  const waiting = !!slide && !slide.picture;
  useEffect(() => {
    if (!playing || !slide || waiting) return undefined;
    const timer = setTimeout(next, readingTime(slide));
    return () => clearTimeout(timer);
  }, [playing, slide, waiting, next]);
  // Start by itself once the first slide is ready.
  const firstReady = !!slides[0]?.picture;
  useEffect(() => {
    if (!started.current && firstReady) { started.current = true; setPlaying(true); }
  }, [firstReady]);
  if (!build || !slides.length) return null;
  const last = slides.length - 1;
  return <section className="skit-player" aria-label="Skit slides">
    <div className="skit-player-stage">
      {slide?.picture
        ? <img src={assetUrl(slide.picture)} alt={`Slide ${index + 1} of ${slides.length}`} />
        : <div className="skit-player-wait" role="status">Making slide {index + 1}…</div>}
    </div>
    <div className="cycle1-actions skit-player-controls">
      <button type="button" disabled={index === 0} onClick={() => { setPlaying(false); setIndex(i => Math.max(0, i - 1)); }} aria-label="Previous slide">◀</button>
      <button type="button" className="cycle1-primary" onClick={() => { if (!playing && index === last) setIndex(0); setPlaying(p => !p); }}>{playing ? 'Pause' : 'Play skit'}</button>
      <button type="button" disabled={index >= last} onClick={() => { setPlaying(false); setIndex(i => Math.min(last, i + 1)); }} aria-label="Next slide">▶</button>
      <span className="cycle1-muted" aria-live="polite">Slide {index + 1} of {slides.length}{playing && waiting ? ' · waiting for this slide…' : ''}</span>
    </div>
    <p className="cycle1-muted" role="status">
      {status(build, building)}
      {!build.images.configured && ' The pictures are drawn stand-ins until the image service is set up.'}
      {build.images.failed > 0 && ` ${build.images.failed} picture(s) could not be made and use a drawn stand-in.`}
    </p>
    <div className="cycle1-actions">
      {!build.done && !building && <button type="button" onClick={() => onContinue(false)}>Continue making the PowerPoint</button>}
      {failed && !building && <button type="button" onClick={() => onContinue(true)}>Try the failed pictures again</button>}
      {build.pptx && <a href={assetUrl(build.pptx)}>Download PowerPoint</a>}
    </div>
  </section>;
}

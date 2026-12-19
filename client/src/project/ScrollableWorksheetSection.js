import React, { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import './projectSettings.css';

export default function ScrollableWorksheetSection({ title, children, resetKey, className = '' }) {
  const viewport = useRef(null);
  const contentId = useId();
  const [scroll, setScroll] = useState({ overflow: false, up: false, down: false });
  const measure = useCallback(() => {
    const element = viewport.current;
    if (!element) return;
    const remaining = element.scrollHeight - element.clientHeight;
    setScroll({ overflow: remaining > 1, up: element.scrollTop > 1,
      down: element.scrollTop < remaining - 1 });
  }, []);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    element.scrollTop = 0;
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [resetKey, measure]);
  const move = direction => viewport.current?.scrollBy({
    top: direction * Math.max(48, viewport.current.clientHeight * 0.75), behavior: 'smooth',
  });
  const label = title.toLowerCase();
  return <section className={`worksheet-guidance worksheet-criteria-panel ${className}`} aria-label={title}>
    <div className="worksheet-criteria-header">
      <h3>{title}</h3>
      {scroll.overflow && <div className="worksheet-criteria-scroll-buttons">
        <button type="button" aria-label={`Scroll ${label} up`} aria-controls={contentId}
          title={`Scroll ${label} up`} disabled={!scroll.up} onClick={() => move(-1)}>↑</button>
        <button type="button" aria-label={`Scroll ${label} down`} aria-controls={contentId}
          title={`Scroll ${label} down`} disabled={!scroll.down} onClick={() => move(1)}>↓</button>
      </div>}
    </div>
    <div ref={viewport} id={contentId} className="worksheet-criteria-viewport" tabIndex={0}
      onScroll={measure} role="region" aria-label={`${title} entries`}>{children}</div>
  </section>;
}

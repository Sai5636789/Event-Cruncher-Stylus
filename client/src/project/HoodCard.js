import React, { useLayoutEffect, useRef, useState } from 'react';

// A card on the Under the Hood page with an expand / collapse triangle on its left. Every card starts collapsed
// each time the page opens, so only the headings show. Its content stays mounted (only hidden), so typing, uploads
// and selections are kept while it is collapsed.
// The same disclosure triangle as the page's other expandable parts (Vocabulary, reference files): it points right
// when the card is collapsed and down when it is open.
const Triangle = () => (
  <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M2 1 L9 5 L2 9 Z" /></svg>
);

export default function HoodCard({ title, startOpen = false, className = '', children, ...rest }) {
  const [collapsed, setCollapsed] = useState(!startOpen);
  const toggle = () => setCollapsed(value => !value);
  const label = `${collapsed ? 'Expand' : 'Collapse'} ${title}`;
  const card = useRef(null);
  const button = useRef(null);

  // Put the triangle level with the first line of the card's title, whatever sits above the title.
  useLayoutEffect(() => {
    const align = () => {
      const heading = card.current?.querySelector('h2'), toggle = button.current;
      if (!heading || !toggle || !heading.offsetHeight) return;
      const line = parseFloat(window.getComputedStyle(heading).lineHeight) || heading.offsetHeight;
      toggle.style.top = `${heading.offsetTop + (Math.min(line, heading.offsetHeight) - toggle.offsetHeight) / 2}px`;
    };
    align();
    window.addEventListener('resize', align);
    return () => window.removeEventListener('resize', align);
  }, [collapsed]);

  return (
    <section ref={card} className={`hood-card hood-collapsible ${className}${collapsed ? ' hood-card-collapsed' : ''}`.trim()} {...rest}>
      <button ref={button} type="button" className="hood-card-toggle" aria-expanded={!collapsed} aria-label={label} title={label} onClick={toggle}>
        <Triangle />
      </button>
      {collapsed && <h2 className="hood-card-collapsed-title" onClick={toggle}>{title}</h2>}
      <div className="hood-card-body" hidden={collapsed}>{children}</div>
    </section>
  );
}

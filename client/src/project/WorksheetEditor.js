import React, { useLayoutEffect, useRef } from 'react';
import './worksheetEditor.css';

// Destination worksheet names intentionally differ from the words in the artwork.
export const worksheetWatermarks = Object.fromEntries(
  ['who', 'what', 'when', 'where', 'why', 'how'].map(face => [
    face, `${process.env.PUBLIC_URL || ''}/worksheet-watermarks/${face}.jpeg`,
  ])
);

export default function WorksheetEditor({ face, value, style, ...props }) {
  const editor = useRef(null);
  useLayoutEffect(() => {
    const element = editor.current;
    const resize = () => {
      element.style.height = 'auto';
      element.style.height = `${Math.max(280, element.scrollHeight + 2)}px`;
    };
    resize();
    // Reflow when the panel changes width, including browser zoom and mobile rotation.
    let width = element.clientWidth;
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (element.clientWidth !== width) {
        width = element.clientWidth;
        resize();
      }
    });
    observer?.observe(element);
    window.addEventListener('resize', resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, [value, face]);

  const squareFace = face === 'how' || face === 'why';
  const textarea = <textarea {...props} ref={editor} value={value}
    className="ecs-worksheet-editor" aria-label={`${face} worksheet answer`}
    style={{ ...style, backgroundImage: 'none' }} />;
  return <div className={`ecs-watermark-editor${squareFace ? ' ecs-square-watermark-editor' : ''}`}>
    <img className={`ecs-worksheet-watermark${squareFace ? ' ecs-square-watermark' : ''}`} src={worksheetWatermarks[face]} alt="" aria-hidden="true" />
    {textarea}
  </div>;
}

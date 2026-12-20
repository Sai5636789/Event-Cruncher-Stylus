import { useState, useCallback, useEffect, useRef } from 'react';

/**
 * useEditorResize
 *
 * Professional vertical resizing hook using Pointer Events with Pointer Capture.
 * - Works identically across Mouse, Touch, and Stylus.
 * - Pointer capture ensures uninterrupted tracking even if the cursor leaves the handle.
 * - Anchors drag calculations to actual getBoundingClientRect() height.
 * - Supports keyboard navigation (ArrowUp/ArrowDown) with 15px steps.
 * - Persists dimensions to localStorage.
 */
export function useEditorResize({
  storageKey = null,
  defaultHeight = 220,
  minHeight = 120,
  maxHeight = 600,
} = {}) {
  const [height, setHeight] = useState(() => {
    try {
      if (storageKey) {
        const saved = localStorage.getItem(storageKey);
        if (saved) {
          const num = parseInt(saved, 10);
          if (!isNaN(num) && num >= minHeight && num <= maxHeight) {
            return num;
          }
        }
      }
    } catch (e) {}
    return defaultHeight;
  });

  const textareaRef = useRef(null);
  const startYRef = useRef(0);
  const startHeightRef = useRef(height);
  const isDraggingRef = useRef(false);

  const handlePointerDown = useCallback(
    (e) => {
      // Only respond to primary button (left mouse click or touch)
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const target = e.currentTarget;
      try {
        target.setPointerCapture(e.pointerId);
      } catch (err) {}

      // Measure current rendered height from DOM
      const currentH = textareaRef.current
        ? textareaRef.current.getBoundingClientRect().height
        : height;

      startYRef.current = e.clientY;
      startHeightRef.current = currentH;
      isDraggingRef.current = true;
      document.body.classList.add('tdp-recording-editor-resizing');
    },
    [height]
  );

  const handlePointerMove = useCallback(
    (e) => {
      if (!isDraggingRef.current) return;
      e.preventDefault();
      e.stopPropagation();

      const deltaY = e.clientY - startYRef.current;
      const nextH = Math.max(
        minHeight,
        Math.min(maxHeight, Math.round(startHeightRef.current + deltaY))
      );
      setHeight(nextH);
    },
    [minHeight, maxHeight]
  );

  const handlePointerUp = useCallback((e) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    e.preventDefault();
    e.stopPropagation();

    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch (err) {}
    document.body.classList.remove('tdp-recording-editor-resizing');
  }, []);

  const handleKeyDown = useCallback(
    (e) => {
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHeight((prev) => Math.max(minHeight, prev - 15));
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHeight((prev) => Math.min(maxHeight, prev + 15));
      }
    },
    [minHeight, maxHeight]
  );

  // Persist to localStorage on height change
  useEffect(() => {
    if (storageKey) {
      try {
        localStorage.setItem(storageKey, String(height));
      } catch (e) {}
    }
  }, [height, storageKey]);

  return {
    height,
    setHeight,
    textareaRef,
    resizeHandleProps: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUp,
      onPointerCancel: handlePointerUp,
      onKeyDown: handleKeyDown,
      tabIndex: 0,
      role: 'separator',
      'aria-orientation': 'horizontal',
      'aria-valuenow': height,
      'aria-valuemin': minHeight,
      'aria-valuemax': maxHeight,
    },
  };
}

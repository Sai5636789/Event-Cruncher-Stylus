import React, { useState, useCallback, useRef, useEffect } from 'react';
import { recordingState } from '../services/recordingState';

/**
 * Draggable divider between Grammar Cruncher (left) and Recording Space (right).
 *
 * Implements:
 * - High-performance Pointer Events with Pointer Capture for seamless mouse/touch/stylus tracking.
 * - Dynamic pixel min-width constraints (GC: 380px, RS: 340px) to prevent panel crushing.
 * - Relative container measurement (getBoundingClientRect) for sub-pixel accuracy.
 * - Keyboard navigation (Left/Right arrow keys with Shift accelerator).
 * - Instantaneous 60fps response without CSS transition lag during active drag.
 */
export default function ResizeHandle({ workspaceRef = null, style = {} }) {
  const [isDragging, setIsDragging] = useState(false);
  const handleRef = useRef(null);

  const handlePointerDown = useCallback(
    (e) => {
      // Only respond to primary button (left mouse click or touch)
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const handleElem = e.currentTarget;
      try {
        handleElem.setPointerCapture(e.pointerId);
      } catch (err) {}

      setIsDragging(true);
      document.body.classList.add('tdp-recording-resizing');

      const container =
        (workspaceRef && workspaceRef.current) || handleElem.parentElement;
      const rect = container ? container.getBoundingClientRect() : null;

      const onPointerMove = (moveEvt) => {
        moveEvt.preventDefault();
        const clientX = moveEvt.clientX;
        if (clientX === undefined) return;

        if (!rect || rect.width <= 0) {
          const ratio = (clientX / window.innerWidth) * 100;
          recordingState.setSplitRatio(ratio);
          return;
        }

        const totalWidth = rect.width;
        const offsetX = clientX - rect.left;
        const rawRatio = (offsetX / totalWidth) * 100;

        // Minimum widths in pixels:
        // GC min width: 380px, RS min width: 340px
        const minGcPx = 380;
        const minRsPx = 340;

        if (totalWidth < minGcPx + minRsPx) {
          recordingState.setSplitRatio(50);
          return;
        }

        const minRatio = (minGcPx / totalWidth) * 100;
        const maxRatio = ((totalWidth - minRsPx) / totalWidth) * 100;
        const clampedRatio = Math.max(minRatio, Math.min(maxRatio, rawRatio));

        recordingState.setSplitRatio(clampedRatio);
      };

      const onPointerUp = (upEvt) => {
        try {
          handleElem.releasePointerCapture(upEvt.pointerId);
        } catch (err) {}

        setIsDragging(false);
        document.body.classList.remove('tdp-recording-resizing');

        handleElem.removeEventListener('pointermove', onPointerMove);
        handleElem.removeEventListener('pointerup', onPointerUp);
        handleElem.removeEventListener('pointercancel', onPointerUp);
      };

      handleElem.addEventListener('pointermove', onPointerMove);
      handleElem.addEventListener('pointerup', onPointerUp);
      handleElem.addEventListener('pointercancel', onPointerUp);
    },
    [workspaceRef]
  );

  const handleKeyDown = useCallback((e) => {
    const current = recordingState.getSplitRatio();
    const step = e.shiftKey ? 5 : 2;

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      recordingState.setSplitRatio(current - step);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      recordingState.setSplitRatio(current + step);
    } else if (e.key === 'Home') {
      e.preventDefault();
      recordingState.setSplitRatio(25); // Maximize RS
    } else if (e.key === 'End') {
      e.preventDefault();
      recordingState.setSplitRatio(80); // Minimize RS
    }
  }, []);

  // Clean up resizing class on unmount
  useEffect(() => {
    return () => {
      document.body.classList.remove('tdp-recording-resizing');
    };
  }, []);

  return (
    <div
      ref={handleRef}
      className={`tdp-recording-resize-handle ${
        isDragging ? 'tdp-recording-resize-handle--active' : ''
      }`}
      style={style}
      role="separator"
      tabIndex={0}
      aria-label="Resize workspace divider"
      aria-orientation="vertical"
      aria-valuenow={Math.round(recordingState.getSplitRatio())}
      aria-valuemin={15}
      aria-valuemax={85}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      title="Drag left or right to resize • Use Left/Right arrow keys (Shift for larger steps)"
    >
      <div className="tdp-recording-resize-grip" />
    </div>
  );
}

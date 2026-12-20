import React, { useRef, useEffect } from 'react';
import { useRecordingState, recordingState, ENABLE_TDP_RECORDING } from '../services/recordingState';
import ResizeHandle from '../components/ResizeHandle';
import RecordingSpace from '../components/RecordingSpace';
import { getScriptId } from '../services/recordingData';
import '../styles/recording-space.scss';

/**
 * Resizable Side-by-Side Split Workspace Layout
 *
 * Left: Original Grammar Cruncher interface (default 65% width)
 * Right: Recording Space (default 35% width)
 *
 * When Recording Space is closed, GC expands to 100% full width.
 * The original GC component tree remains mounted and retains active state.
 */
export default function RecordingWorkspace({ children }) {
  const { isOpen, splitRatio } = useRecordingState();
  const workspaceRef = useRef(null);

  useEffect(() => {
    const openLinkedSpeechActs = () => {
      const requestedScript = new URLSearchParams(window.location.hash.slice(1)).get('speech-acts');
      if (!requestedScript || requestedScript !== getScriptId()) return;

      recordingState.open();
      window.setTimeout(() => {
        const panel = document.getElementById('tdp-recording-speech-acts');
        if (panel) {
          panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
          panel.focus({ preventScroll: true });
        }
      }, 100);
    };

    if (new URLSearchParams(window.location.search).has('cycleProject')) recordingState.open();
    openLinkedSpeechActs();
    window.addEventListener('hashchange', openLinkedSpeechActs);
    return () => window.removeEventListener('hashchange', openLinkedSpeechActs);
  }, []);

  // Monitor window resize and ensure splitRatio preserves usable min-widths for both panels
  useEffect(() => {
    if (!isOpen) return;

    const handleWindowResize = () => {
      const el = workspaceRef.current;
      if (!el) return;
      const totalWidth = el.clientWidth;
      if (!totalWidth || totalWidth <= 0) return;

      const minGcPx = 380;
      const minRsPx = 340;

      if (totalWidth < minGcPx + minRsPx) {
        return;
      }

      const minRatio = (minGcPx / totalWidth) * 100;
      const maxRatio = ((totalWidth - minRsPx) / totalWidth) * 100;
      const current = recordingState.getSplitRatio();

      if (current < minRatio) {
        recordingState.setSplitRatio(minRatio);
      } else if (current > maxRatio) {
        recordingState.setSplitRatio(maxRatio);
      }
    };

    window.addEventListener('resize', handleWindowResize);
    return () => window.removeEventListener('resize', handleWindowResize);
  }, [isOpen]);

  // If feature flag is disabled, render original GC children directly
  if (!ENABLE_TDP_RECORDING) {
    return <>{children}</>;
  }

  return (
    <div
      ref={workspaceRef}
      className={`tdp-recording-workspace ${
        isOpen ? 'tdp-recording-workspace--open' : 'tdp-recording-workspace--closed'
      }`}
    >
      {/* Left Pane: Original Grammar Cruncher Interface */}
      <div
        className="tdp-recording-pane-gc"
        style={{
          width: isOpen ? `${splitRatio}%` : '100%',
          flexBasis: isOpen ? `${splitRatio}%` : '100%',
        }}
      >
        {children}
      </div>

      {/* Resizable Divider & Right Pane: Recording Space */}
      <ResizeHandle
        workspaceRef={workspaceRef}
        style={{ display: isOpen ? 'flex' : 'none' }}
      />
      <div
        className="tdp-recording-pane-rs"
        style={{
          display: isOpen ? 'block' : 'none',
          width: isOpen ? `calc(${100 - splitRatio}% - 6px)` : '0%',
          flexBasis: isOpen ? `calc(${100 - splitRatio}% - 6px)` : '0%',
        }}
        aria-hidden={!isOpen}
      >
        <RecordingSpace />
      </div>
    </div>
  );
}

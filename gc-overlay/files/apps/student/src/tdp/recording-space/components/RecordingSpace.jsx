import React, { useRef, useState, useEffect } from 'react';
import RecordingHeader from './RecordingHeader';
import SentenceBank from './SentenceBank';
import ScriptEditor from './ScriptEditor';
import RecordingDevices from './RecordingDevices';
import SpeechActs from './SpeechActs';
import useSharedRecordingController from '../hooks/useSharedRecordingController';
import { useRecordingData, recordingData } from '../services/recordingData';

/**
 * Recording Space Master Container (PowerPoint Slide 1 Layout)
 *
 * Implements:
 * - Dynamic container-width awareness (wide: >= 920px, medium: 580px - 919px, compact: < 580px).
 * - Smooth layout adaptation without remounting or re-creating components:
 *     - Wide: 3 columns (Sentence Bank & Script | Recording Devices | Speech Acts)
 *     - Medium: 2 columns (Sentence Bank & Script on left | Recording Devices + Speech Acts on right)
 *     - Compact: 1 column (Recording Devices | Sentence Bank & Script | Speech Acts)
 * - Continuous audio recording, playback, and timer persistence during resize drag.
 * - Single shared recording controller for both Recording Devices and Speech Acts.
 */
export default function RecordingSpace() {
  const containerRef = useRef(null);
  const [layoutMode, setLayoutMode] = useState('wide'); // 'compact' | 'medium' | 'wide'

  const { sentenceBankText, scriptText, scriptDraftLines, speechActs } = useRecordingData();

  // Single shared recording controller for both Recording Devices and Speech Acts
  const sharedController = useSharedRecordingController(
    speechActs && speechActs.length > 0 ? speechActs[0].id : null
  );

  // Currently selected Speech Act object
  const selectedSpeechAct =
    speechActs.find((act) => act.id === sharedController.selectedSpeechActId) ||
    (speechActs.length > 0 ? speechActs[0] : null);

  // Monitor container width and set responsive layout mode
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const evaluateLayout = (width) => {
      if (width >= 920) {
        setLayoutMode('wide');
      } else if (width >= 580) {
        setLayoutMode('medium');
      } else {
        setLayoutMode('compact');
      }
    };

    // Initial check
    evaluateLayout(el.clientWidth || el.getBoundingClientRect().width);

    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const width = entry.contentRect
            ? entry.contentRect.width
            : el.clientWidth;
          evaluateLayout(width);
        }
      });
      observer.observe(el);
    } else {
      const handleWindowResize = () => {
        if (el) evaluateLayout(el.clientWidth);
      };
      window.addEventListener('resize', handleWindowResize);
      return () => window.removeEventListener('resize', handleWindowResize);
    }

    return () => {
      if (observer) observer.disconnect();
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className={`tdp-recording-container tdp-recording-layout-${layoutMode}`}
    >
      {/* ── Slide 1 Header without window control icons ── */}
      <RecordingHeader />

      {/* ── Responsive Grid ── */}
      <div className="tdp-recording-grid">
        {/* Left Column: Sentence Bank (Top, Ruled Lines) & Script (Bottom, Paragraphs) */}
        <div className="tdp-recording-col tdp-recording-col-left">
          <SentenceBank
            text={sentenceBankText}
            onUpdateText={(text) => recordingData.setSentenceBankText(text)}
          />
          <ScriptEditor
            text={scriptText}
            lines={scriptDraftLines}
            onUpdateLines={(lines) => recordingData.setScriptDraftLines(lines)}
          />
        </div>

        {/* Middle Column: Recording Devices (Synchronized with Speech Acts) */}
        <div className="tdp-recording-col tdp-recording-col-middle">
          <RecordingDevices
            controller={sharedController}
            selectedSpeechAct={selectedSpeechAct}
            speechActs={speechActs}
          />
        </div>

        {/* Right Column: Speech Acts (Synchronized with Recording Devices) */}
        <div className="tdp-recording-col tdp-recording-col-right">
          <SpeechActs
            speechActs={speechActs}
            onUpdateSpeechAct={(id, speaker, text, category) =>
              recordingData.updateSpeechAct(id, speaker, text, category)
            }
            onAddSpeechAct={(speaker, text, category) =>
              recordingData.addSpeechAct(speaker, text, category)
            }
            onDeleteSpeechAct={(id) => recordingData.deleteSpeechAct(id)}
            controller={sharedController}
          />
        </div>
      </div>
    </div>
  );
}

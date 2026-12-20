import React from 'react';

/**
 * Recording Space Header (Slide 1)
 * Clean title heading without window control buttons (Minimize/Maximize/Close).
 * Panel visibility is cleanly managed via the Recording Space navbar tab beside Select Course.
 */
export default function RecordingHeader() {
  return (
    <div className="tdp-recording-header">
      <div className="tdp-recording-header-title">
        <span className="tdp-recording-badge">TDP</span>
        <h2>RECORDING SPACE</h2>
      </div>
    </div>
  );
}

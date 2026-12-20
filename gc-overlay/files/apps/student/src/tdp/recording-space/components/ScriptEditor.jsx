import React, { useState } from 'react';
import { saveScriptDialogue } from '../services/recordingApi';
import { generateId, getScriptId, recordingData } from '../services/recordingData';

function DialogueField({ value, onChange, index, disabled }) {
  return <textarea value={value} onChange={onChange} disabled={disabled}
    aria-label={`Dialogue ${index + 1}`} placeholder="Write this speaker’s lines…"
    className="tdp-script-card-dialogue" rows={2} />;
}

export default function ScriptEditor({ text = '', lines = [], onUpdateLines }) {
  const [saving, setSaving] = useState(false);
  const [savedText, setSavedText] = useState(null);
  const [error, setError] = useState('');
  const update = (id, patch) => {
    setError('');
    onUpdateLines(lines.map(line => line.id === id ? { ...line, ...patch } : line));
  };
  const save = async () => {
    setSaving(true);
    setError('');
    const submitted = text;
    try {
      if (lines.some(line => !line.speaker.trim() || !line.text.trim())) {
        throw new Error('Enter a speaker name and dialogue for each card, or remove the empty card.');
      }
      if (lines.some(line => line.speaker.includes(':') || /[\r\n]/.test(line.speaker))) {
        throw new Error('Use a speaker name without colons or line breaks.');
      }
      await saveScriptDialogue({ sourceScriptId: getScriptId(), scriptText: submitted, lines });
      recordingData.commitSavedScript(submitted, lines);
      setSavedText(submitted);
    } catch (reason) { setError(reason.message); }
    finally { setSaving(false); }
  };
  return <div className="tdp-recording-panel tdp-recording-script-panel">
    <div className="tdp-recording-panel-header">
      <h3 className="tdp-recording-panel-title">Script</h3>
    </div>
    <p className="tdp-script-help">Read your lines while recording. This script belongs to this tab. Use Copy Speech Acts to ECS to send it to the What? worksheet.</p>
    <div className="tdp-script-cards">
      {!lines.length && <p className="tdp-script-empty">Add a speaker line to start your script.</p>}
      {lines.map((line, index) => <div className="tdp-script-card" key={line.id}>
        <div className="tdp-script-card-head">
          <label className="tdp-script-speaker-label">
            <span>Speaker name</span>
            <input value={line.speaker} disabled={saving} maxLength={255}
              aria-label={`Speaker name ${index + 1}`} placeholder="e.g. Anna"
              onChange={event => update(line.id, { speaker: event.target.value })} />
          </label>
          <button type="button" className="tdp-script-remove" disabled={saving}
            aria-label={`Remove speaker line ${index + 1}`}
            onClick={() => onUpdateLines(lines.filter(item => item.id !== line.id))}>×</button>
        </div>
        <DialogueField value={line.text} index={index} disabled={saving}
          onChange={event => update(line.id, { text: event.target.value })} />
      </div>)}
    </div>
    <div className="tdp-script-actions">
      <button type="button" className="tdp-script-add" disabled={saving}
        onClick={() => onUpdateLines([...lines, { id: generateId('act'), speaker: '', text: '', category: 'Dialogue' }])}>
        + Add speaker line
      </button>
      <button type="button" className="tdp-script-save" onClick={save} disabled={saving}>
        {saving ? 'Saving…' : 'Save script'}
      </button>
    </div>
    <p className="tdp-script-status" role="status">{savedText === text ? 'Script saved for this tab' : 'Unsaved script changes'}</p>
    {error && <p className="tdp-script-error" role="alert">{error}</p>}
  </div>;
}

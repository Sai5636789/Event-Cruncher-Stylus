import React, { useState } from 'react';

// The four simulation types (see server/ecsRule/settings.js). Types 3 and 4 are not built yet: they only show "Under Construction".
export const SIMULATION_TYPES = [
  { id: 1, name: 'Narrative with Visualizations', ready: true, handIn: 'A written German narrative with a picture for each section, as Word and PDF. Students read and edit it, approve it, then make the files. No PowerPoint or MP4 (a sound file is not available yet).' },
  { id: 2, name: 'PowerPoint and PPT-based MP4', ready: true, handIn: 'An editable PowerPoint and an MP4 video with the students’ own voices, as switched on under Student outputs.' },
  { id: 3, name: 'Screen Audio-Visual', ready: false },
  { id: 4, name: 'Immersive Audio-Visual', ready: false },
];
export const typeName = id => SIMULATION_TYPES.find(type => type.id === id)?.name || SIMULATION_TYPES[1].name;

// At the top of Under the Hood: what kind of simulation the course being edited makes. Saved at once; it never locks the
// course or starts a new version, and students see it straight away.
export default function SimulationTypeMenu({ course, disabled, onSaved }) {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [building, setBuilding] = useState(null);
  const [savedId, setSavedId] = useState(null);   // the type just saved: it carries the ✓ Saved badge
  const current = course?.settings?.simulationType || 2;

  async function choose(type) {
    setMessage(''); setSavedId(null);
    if (!type.ready) { setBuilding(type); return; }
    setBuilding(null);
    if (type.id === current) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/assignments/${course.id}/type`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ simulationType: type.id }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not save the simulation type. Please try again.');
      onSaved?.(body.assignment);
      setSavedId(type.id);
      setMessage(`Saved. Students in ${course.name} now make: ${type.name}.`);
    } catch (reason) { setMessage(reason.message); } finally { setBusy(false); }
  }

  return (
    <section className="hood-simtype" aria-labelledby="hood-simtype-title">
      <h2 id="hood-simtype-title">Simulation type</h2>
      {!course
        ? <p className="hood-note">Choose a course above to set its simulation type. New courses start as {SIMULATION_TYPES[1].name}.</p>
        : <>
          <p className="hood-note">What students in <strong>{course.name}</strong> make from their six faces. You can change it at any time; it does not lock the course or start a new version. <strong>It saves as soon as you click: Save settings is not needed.</strong></p>
          <div className="hood-simtype-options" role="radiogroup" aria-label={`Simulation type for ${course.name}`}>
            {SIMULATION_TYPES.map(type => (
              <label key={type.id} className={`hood-simtype-option${type.id === current ? ' hood-simtype-on' : ''}${type.ready ? '' : ' hood-simtype-later'}`}>
                <input type="radio" name="hood-simtype" checked={type.id === current} disabled={disabled || busy}
                  onChange={() => choose(type)} />
                <span>{type.id}. {type.name}{!type.ready && <em> · Under Construction</em>}
                  {savedId === type.id && <span className="hood-simtype-saved">✓ Saved automatically</span>}</span>
              </label>))}
          </div>
          {building
            ? <p className="hood-simtype-building" role="alert"><strong>Under Construction.</strong> {building.name} is not available yet. {course.name} stays on {typeName(current)}.</p>
            : <p className="hood-note"><strong>Students hand in:</strong> {SIMULATION_TYPES.find(type => type.id === current)?.handIn} Always with the report and the log.</p>}
        </>}
      <span role="status">{busy ? 'Saving…' : message}</span>
    </section>
  );
}

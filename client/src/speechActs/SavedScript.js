import { workspaceFetch as fetch } from '../project/workspaceFetch';
import React, { useEffect, useState } from 'react';
import ScrollableWorksheetSection from '../project/ScrollableWorksheetSection';

export default function SavedScript() {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const response = await fetch('/api/speech-acts', { credentials: 'include', signal: controller.signal });
        if (!response.ok) throw new Error('Could not load the saved script.');
        const data = await response.json();
        if (active) { setSnapshot(data); setError(''); }
      } catch (reason) { if (active && reason.name !== 'AbortError') setError(reason.message); }
    };
    refresh();
    window.addEventListener('focus', refresh);
    const interval = setInterval(refresh, 5000);
    return () => {
      active = false;
      controller.abort();
      clearInterval(interval);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  if (!snapshot?.imported && !error) return null;
  const text = snapshot?.scriptText ?? snapshot?.lines?.map(line => `${line.speaker}: ${line.text}`).join('\n\n');
  return <ScrollableWorksheetSection title="Speech Acts" className="ecs-saved-script" resetKey={text}>
    {error && <p role="alert">{error}</p>}
    {snapshot?.imported && <div className="ecs-saved-script-text">{text || 'No saved dialogue.'}</div>}
  </ScrollableWorksheetSection>;
}

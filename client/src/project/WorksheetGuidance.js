import React, { useEffect, useState } from 'react';
import ScrollableWorksheetSection from './ScrollableWorksheetSection';
import './projectSettings.css';

export function GuidanceList({ entries, showHeading = true }) {
  if (!entries?.length) return null;
  const list = <ul>{entries.map(({ id, text }) => <li key={id}>{text}</li>)}</ul>;
  return showHeading
    ? <ScrollableWorksheetSection title="Criteria" resetKey={entries}>{list}</ScrollableWorksheetSection>
    : <section className="worksheet-guidance" aria-label="Criteria">{list}</section>;
}

export async function fetchGuidance(signal) {
  const response = await fetch('/api/project-guidance', { signal });
  if (!response.ok) throw new Error('Could not load criteria.');
  return (await response.json()).criteria;
}

export default function WorksheetGuidance({ face }) {
  const [criteria, setCriteria] = useState(null);
  useEffect(() => {
    let request;
    const refresh = () => {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      fetchGuidance(signal).then(data => {
        if (!signal.aborted) setCriteria(data);
      }).catch(() => {});
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      request?.abort();
      window.removeEventListener('focus', refresh);
    };
  }, []);
  return <GuidanceList entries={criteria?.[face]} />;
}

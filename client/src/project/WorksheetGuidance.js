import { workspaceFetch } from './workspaceFetch';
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

// `course` previews another course's criteria for the manager; students get the criteria of the course their draft belongs to.
export async function fetchGuidance(signal, course) {
  const response = course !== undefined
    ? await fetch('/api/project-guidance', { signal, headers: course ? { 'X-ECS-Course': course } : undefined })
    // Only a page with no draft open (400) falls back to the default set; other failures must not show another course's criteria.
    : await workspaceFetch('/api/workspace/guidance', { signal }).then(r => r.status === 400 ? fetch('/api/project-guidance', { signal }) : r);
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
    // Read again whenever the page is looked at, so criteria saved in the manager dashboard (another tab or window) show up.
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      request?.abort();
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return <GuidanceList entries={criteria?.[face]} />;
}

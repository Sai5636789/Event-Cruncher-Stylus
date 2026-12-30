import React, { useCallback, useEffect, useState } from 'react';
import { versionSummary, who, when } from './changeLog';

// Every saved version of the skit, newest first: the newest few (and always the one in use), with "Show all" for the rest.
// Any other version can be opened again ("Go to this version": it becomes the one in use, approved if it was approved)
// or deleted for good. Used in the Skit workspace and in the PowerPoint window.
export const SHORT_VERSIONS = 3;
export const shownVersions = (list, current, all) => all ? list : list.filter((v, i) => i < SHORT_VERSIONS || v.version === current);

export default function VersionList({ project, api, assetUrl, onState, onChanged, disabled = false, waitReason = '', refreshKey }) {
  const [versions, setVersions] = useState(null), [all, setAll] = useState(false), [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);   // what the last step did, shown where the student clicked
  const load = useCallback(async () => setVersions(await api(`/projects/${project.id}/versions`)), [api, project.id]);
  // The list follows every change of the version in use, whoever made it, and any other save the caller names.
  useEffect(() => { load().catch(reason => setMessage({ text: reason.message, alert: true })); }, [load, project.version, refreshKey]);
  async function step(start, path, body, done) {
    setBusy(true); setMessage({ text: start });
    try { onState(await api(path, body)); await load(); onChanged?.(); setMessage({ text: done }); }
    catch (reason) { setMessage({ text: reason.message, alert: true }); }
    finally { setBusy(false); }
  }
  function goTo(v) {
    if (!window.confirm(`Go to version ${v.version}? The version you are using now (v${project.version}) stays saved, and you can come back to it.`)) return;
    step(`Going to version ${v.version}…`, `/projects/${project.id}/revert`, { version: project.version, to: v.version },
      `You are now using version ${v.version}.${v.approved ? '' : ` It is a draft: approve it${versions?.outputs?.pptx === false ? '' : ' to make its PowerPoint'}.`}`);
  }
  function remove(v) {
    if (!window.confirm(`Delete version ${v.version} for good? Its saved skit, its PowerPoint and its videos are removed. This cannot be undone.`)) return;
    step(`Deleting version ${v.version}…`, `/projects/${project.id}/versions/${v.version}/delete`, { version: project.version }, `Version ${v.version} was deleted.`);
  }
  const locked = busy || disabled;
  const shown = versions ? shownVersions(versions.versions, versions.current, all) : [];
  return <details className="deck-versions" open><summary>Versions</summary>
    {message && <p role={message.alert ? 'alert' : 'status'} className={message.alert ? 'cycle1-error' : 'cycle1-muted'}>{message.text}</p>}
    {waitReason && <p className="cycle1-muted">{waitReason}</p>}
    {!versions ? <p className="cycle1-muted">Loading the versions…</p> : <>
      <ul aria-label="Versions">{shown.map(v => <li key={v.version}>
        <strong>v{v.version}</strong>{v.version === versions.current ? ' (current)' : ''} · {v.approved ? 'approved' : 'draft'} · {when(v.editedAt)} · {who(v, versions.you)} · {versionSummary(v.actions)}
        {v.pptx && <> · <a href={assetUrl(v.pptx)}>PowerPoint</a></>}
        {(v.videos || []).map(x => <React.Fragment key={x.id}> · <a href={assetUrl(x.id)}>{x.voices === 'mine' ? 'MP4 (your recordings)' : 'MP4 (draft voices)'}</a></React.Fragment>)}
        {v.version !== versions.current && <> · <button type="button" disabled={locked} onClick={() => goTo(v)}>Go to this version</button>
          {' '}<button type="button" className="deck-delete" disabled={locked} onClick={() => remove(v)}>Delete this version</button></>}
      </li>)}</ul>
      {versions.versions.length > shownVersions(versions.versions, versions.current, false).length && <button type="button" className="deck-more" aria-expanded={all} onClick={() => setAll(a => !a)}>
        {all ? 'Show fewer versions' : `Show all ${versions.versions.length} versions`}</button>}
    </>}
  </details>;
}

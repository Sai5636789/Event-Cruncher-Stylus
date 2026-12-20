import { prepareRecordingTab } from './project/recordingTab';
import DevLogin from './DevLogin';
import React, { useEffect, useState } from 'react';
import { workspaceFetch, setWorkspaceIdentity, getWorkspaceIdentity, subscribeWorkspaceIdentity, verifyWorkspaceIdentity, concealWorkspace, logoutWorkspace, reopenWorkspace } from './project/workspaceFetch';

let pendingWorkspace;
function openWorkspace() {
  if (getWorkspaceIdentity().signedOut) return Promise.reject(new Error('This browser has signed out.'));
  if (!pendingWorkspace) {
    pendingWorkspace = fetch('/api/workspace', { method: 'POST', credentials: 'include' }).then(async response => {
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        const error = new Error(body.error || 'Could not open ECS. Check that the server is running and try again.');
        error.code = body.code; error.authMode = body.authMode;
        throw error;
      }
      const data = await response.json();
      if (!data.userId) throw new Error('Could not open the ECS workspace. Please try again.');
      try {
        if (data.authMode === 'shibboleth') {
          // Browser copies of earlier work must never be mixed into a university account.
          for (const key of Object.keys(localStorage)) {
            if (key.startsWith('ecs_interaction_log') || key.startsWith('tdp_workspace_v1:') ||
                ['tdp_gc_recording_draft_v3', 'tdp_gc_saved_sentences_v1', 'tdp_gc_script_id'].includes(key)) localStorage.removeItem(key);
          }
        }
        localStorage.setItem('ecsWorkspaceId', String(data.userId));
      } catch (_) { throw new Error('Enable browser storage to open the ECS worksheets.'); }
      setWorkspaceIdentity(data.userId, data.authMode, data.logoutUrl);
      return prepareRecordingTab(data.userId);
    }).catch(error => {
      pendingWorkspace = undefined;
      throw error;
    });
  }
  return pendingWorkspace;
}

export default function WorkspaceAccess({ children }) {
  const [identity, setIdentity] = useState(getWorkspaceIdentity);
  useEffect(() => subscribeWorkspaceIdentity(setIdentity), []);
  useEffect(() => {
    const interval = setInterval(verifyWorkspaceIdentity, 15000);
    window.addEventListener('focus', verifyWorkspaceIdentity);
    // Not on 'blur': file pickers and dialogs blur the window and would hide the page mid-upload.
    const restorePage = () => { concealWorkspace(); verifyWorkspaceIdentity(); };
    window.addEventListener('pageshow', restorePage);
    window.addEventListener('pagehide', concealWorkspace);
    const visibility = () => { if (document.hidden) concealWorkspace(); else verifyWorkspaceIdentity(); };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', verifyWorkspaceIdentity);
      window.removeEventListener('pageshow', restorePage);
      window.removeEventListener('pagehide', concealWorkspace);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  const [drafts, setDrafts] = useState(null);
  const [error, setError] = useState('');
  const [loginMode, setLoginMode] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError('');
    openWorkspace().then(state => {
      if (!cancelled) setDrafts(state);
    }).catch(reason => {
      if (cancelled) return;
      setError(reason.message);
      setLoginMode(reason.code === 'WORKSPACE_LOGIN_REQUIRED' || reason.code === 'WORKSPACE_LOGGED_OUT' ? reason.authMode || 'shibboleth' : '');
    });
    return () => { cancelled = true; };
  }, [attempt]);
  const [clearing, setClearing] = useState(false);
  async function clearEverything() {
    if (!window.confirm('Clear everything in your account?\n\nThis permanently deletes ALL your worksheet answers, Spin drafts, recordings, and the audio, PPTX and MP4 files that were generated. It cannot be undone.')) return;
    setClearing(true);
    try {
      const response = await workspaceFetch('/api/workspace/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: 'CLEAR' }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Could not clear your data.');
      try { Object.keys(window.sessionStorage).filter(key => /^(tdp_tab_v1:|ecs_)/.test(key)).forEach(key => window.sessionStorage.removeItem(key)); } catch (_) {}
      window.location.assign('/');
    } catch (reason) { window.alert(reason.message); setClearing(false); }
  }
  if (identity.signedOut) return <main className="ecs-workspace-logout-card">
    <h1>{identity.pending ? 'Signing out…' : identity.logoutFailed ? 'Logout needs to finish' : 'You are signed out'}</h1>
    {identity.error && <p role="alert">{identity.error}</p>}
    {identity.logoutFailed ? <button onClick={logoutWorkspace}>Retry logout</button> : !identity.pending && <>
      <p>Your saved drafts will be here when you sign in again.</p>
      <button onClick={reopenWorkspace}>Sign in</button>
    </>}
  </main>;
  if (identity.locked) return <main><p role="alert">Your account changed or you signed out. Reload to open your workspace.</p><button onClick={() => window.location.reload()}>Reload workspace</button></main>;
  if (error && loginMode === 'dev') return <DevLogin message={error} onSignedIn={() => { pendingWorkspace = undefined; setAttempt(value => value + 1); }} />;
  if (error) return <main><p role="alert">{error}</p><button onClick={() => setAttempt(value => value + 1)}>Try again</button></main>;
  if (!drafts) return <p role="status">Opening ECS…</p>;
  return <><header className="ecs-workspace-session-bar">
    <button type="button" disabled={clearing} onClick={clearEverything} title="Delete all your worksheets, Spin drafts, recordings, audio, PPTX and MP4 files">{clearing ? 'Clearing…' : 'Clear everything'}</button>
    <button type="button" onClick={logoutWorkspace}>Log out</button>
  </header><p role="status" hidden={!identity.checking}>Verifying your university account…</p><div hidden={identity.checking}>{children}</div></>;
}

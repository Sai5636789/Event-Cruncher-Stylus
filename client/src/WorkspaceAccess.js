import { prepareRecordingTab } from './project/recordingTab';
import DraftBar from './project/DraftBar';
import DevLogin from './DevLogin';
import React, { useEffect, useState } from 'react';
import { setWorkspaceIdentity, getWorkspaceIdentity, subscribeWorkspaceIdentity, verifyWorkspaceIdentity, concealWorkspace, logoutWorkspace, reopenWorkspace, probeLogin, signInAgainUrl } from './project/workspaceFetch';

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
      setWorkspaceIdentity(data.userId, data.authMode, data.logoutUrl, data.expiresMs);
      return prepareRecordingTab(data.userId);
    }).catch(error => {
      pendingWorkspace = undefined;
      throw error;
    });
  }
  return pendingWorkspace;
}

export default function WorkspaceAccess({ children, showDrafts = true }) {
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
  if (identity.signedOut) return <main className="ecs-workspace-logout-card">
    <h1>{identity.pending ? 'Signing out…' : identity.logoutFailed ? 'Logout needs to finish' : 'You are signed out'}</h1>
    {identity.error && <p role="alert">{identity.error}</p>}
    {identity.logoutFailed ? <button onClick={() => logoutWorkspace({ everywhere: identity.everywhere })}>Retry logout</button> : !identity.pending && <>
      {identity.everywhere && <p>You signed out everywhere. Close every browser window before anyone else uses this computer.</p>}
      <p>Your saved drafts will be here when you sign in again.</p>
      <button onClick={reopenWorkspace}>Sign in</button>
    </>}
  </main>;
  if (identity.locked) return <main><p role="alert">Your account changed or you signed out. Reload to open your workspace.</p><button onClick={() => window.location.reload()}>Reload workspace</button></main>;
  if (error && loginMode === 'dev') return <DevLogin message={error} onSignedIn={() => { pendingWorkspace = undefined; setAttempt(value => value + 1); }} />;
  if (error) return <main><p role="alert">{error}</p><button onClick={() => setAttempt(value => value + 1)}>Try again</button></main>;
  if (!drafts) return <p role="status">Opening ECS…</p>;
  return <><header className="ecs-workspace-session-bar">
    {showDrafts && drafts.drafts && <DraftBar drafts={drafts.drafts} current={drafts.current} />}
    <button type="button" title="Ends your login on every computer and every TDP address" onClick={() => logoutWorkspace({ everywhere: true })}>Sign out</button>
  </header>
  {identity.loginExpired && <div className="ecs-login-expired" role="alert">
    <span>Your login has expired. Your work on this page is kept; sign in again to keep saving.</span>
    <button type="button" onClick={() => window.open(signInAgainUrl(identity.authMode), '_blank')}>Sign in again</button>
    <button type="button" onClick={() => probeLogin()}>I have signed in</button>
  </div>}
  <p role="status" hidden={!identity.checking}>Verifying your university account…</p><div hidden={identity.checking}>{children}</div></>;
}

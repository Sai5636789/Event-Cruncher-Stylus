import React, { useEffect, useState } from 'react';
import { ECS_APP_URL, SIGN_IN_URL } from '../services/recordingTab';
import { openWorkspace, getWorkspaceSession, subscribeWorkspace, flushWorkspace, downloadWorkspaceBackup, verifyWorkspaceIdentity, concealWorkspace, logoutWorkspace, reopenWorkspace, downloadPreviousSharedDraft, probeLogin } from '../services/workspaceSession';
import { takeVault } from '../services/takeVault';

// Where "Sign in again" goes: any page of the site starts a new university login; signed-in.html just says it worked.
export function signInAgainUrl(authMode, base = authMode === 'shibboleth' ? ECS_APP_URL : SIGN_IN_URL) {
  return `${base.replace(/\/$/, '')}/${authMode === 'shibboleth' ? 'signed-in.html' : ''}`;
}

// Logging out deletes takes that were not saved yet from this computer, so the student confirms first.
export async function confirmLogout(session, everywhere, { vault = takeVault, confirm = text => window.confirm(text) } = {}) {
  const unsaved = await vault.count(session.userId).catch(() => 0);
  if (unsaved && !confirm(`${unsaved} recording${unsaved === 1 ? ' is' : 's are'} not saved to the server yet. Logging out deletes ${unsaved === 1 ? 'it' : 'them'} from this computer.\n\nLog out anyway?`)) return false;
  if (everywhere && !confirm('Sign out everywhere?\n\nThis ends your login on every computer and every TDP address (ECS, Grammar Cruncher and the landing page). Afterwards, close every browser window before anyone else uses this computer.')) return false;
  return true;
}

export default function WorkspaceSessionBoundary({ children }) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [loginMode, setLoginMode] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState(getWorkspaceSession);
  useEffect(() => subscribeWorkspace(setSession), []);
  useEffect(() => {
    const interval = setInterval(verifyWorkspaceIdentity, 15000);
    window.addEventListener('focus', verifyWorkspaceIdentity);
    window.addEventListener('blur', concealWorkspace);
    const restorePage = () => { concealWorkspace(); verifyWorkspaceIdentity(); };
    window.addEventListener('pageshow', restorePage);
    window.addEventListener('pagehide', concealWorkspace);
    const visibility = () => { if (document.hidden) concealWorkspace(); else verifyWorkspaceIdentity(); };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', verifyWorkspaceIdentity);
      window.removeEventListener('blur', concealWorkspace);
      window.removeEventListener('pageshow', restorePage);
      window.removeEventListener('pagehide', concealWorkspace);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  useEffect(() => {
    let active = true;
    setError('');
    openWorkspace().then(() => {
      if (!active) return;
      setReady(true);
      // Takes another account left on this computer are not this person's to see.
      takeVault.removeOthers(getWorkspaceSession().userId).catch(() => {});
    }).catch(reason => {
      if (!active) return;
      setError(reason.message);
      // One sign-in for both apps: go to the shared sign-in page and come back here afterwards.
      if ((reason.code === 'WORKSPACE_LOGIN_REQUIRED' || reason.code === 'WORKSPACE_LOGGED_OUT') && reason.authMode === 'dev') {
        setLoginMode('dev');
        window.location.replace(`${SIGN_IN_URL.replace(/\/$/, '')}/?next=${encodeURIComponent(window.location.href)}`);
      }
    });
    return () => { active = false; };
  }, [attempt]);
  if (session.signedOut) return <main className="tdp-workspace-gate">
    <h1>{session.pending ? 'Signing out…' : session.logoutFailed ? 'Logout needs to finish' : 'You are signed out'}</h1>
    {session.previousSharedDraft && <div className="tdp-workspace-previous">
      <span>Earlier shared work is kept as a backup.</span>
      <button type="button" onClick={() => downloadPreviousSharedDraft().catch(reason => setError(reason.message))}>Download earlier draft</button>
      {error && <p role="alert">{error}</p>}
    </div>}
    {session.error && <p role="alert">{session.error}</p>}
    {session.logoutFailed ? <button type="button" onClick={() => logoutWorkspace({ everywhere: session.everywhere })}>Retry logout</button> : !session.pending && <>
      {session.everywhere && <p>You signed out everywhere. Close every browser window before anyone else uses this computer.</p>}
      <p>Your saved drafts will be here when you sign in again.</p>
      <button type="button" onClick={reopenWorkspace}>Sign in</button>
    </>}
  </main>;
  if (session.locked) return <main className="tdp-workspace-gate">
    <p role="alert">Your account changed or you signed out. Reload to open your workspace.</p>
    <button type="button" onClick={() => window.location.reload()}>Reload workspace</button>
  </main>;
  if (!ready && loginMode === 'dev') return <main className="tdp-workspace-gate"><p role="status">Taking you to sign in…</p></main>;
  if (!ready) return <main className="tdp-workspace-gate">
    <p role={error ? 'alert' : 'status'}>{error || 'Opening your workspace…'}</p>
    {error && <button type="button" onClick={() => setAttempt(value => value + 1)}>Try again</button>}
  </main>;
  return <>
    <header className="tdp-workspace-session-bar">
      <button type="button" title="Ends your login on every computer and every TDP address"
        onClick={async () => { if (await confirmLogout(session, false)) logoutWorkspace({ everywhere: true }); }}>Sign out</button>
    </header>
    {session.loginExpired && <div className="tdp-workspace-login-expired" role="alert">
      <span>Your login has expired. Your recordings are kept on this computer and are saved as soon as you sign in again.</span>
      <button type="button" onClick={() => { window.open(signInAgainUrl(session.authMode), '_blank'); }}>Sign in again</button>
      <button type="button" onClick={() => probeLogin()}>I have signed in</button>
    </div>}
    {session.error && <div className="tdp-workspace-save-error" role="alert">{session.error}
      {!session.conflict && <button type="button" onClick={flushWorkspace}>Retry save</button>}
    </div>}
    {(session.conflict || session.hasRecovery) && <div className="tdp-workspace-save-error">
      <span>A local draft is retained. Download it before discarding changes.</span>
      <button type="button" onClick={downloadWorkspaceBackup}>Download draft backup</button>
    </div>}
    <p role="status" hidden={!session.checking}>Verifying your university account…</p>
    <div hidden={session.checking}>{children}</div>
  </>;
}

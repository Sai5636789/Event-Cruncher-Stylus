import { prepareRecordingTab, getRecordingContext, ECS_API_BASE } from './recordingTab';
import { readLogoutState, clearPrivateWorkspaceStorage, announceWorkspaceLogout, subscribeWorkspaceLogout, safeLogoutPath, requestWorkspaceLogout } from './workspacePrivacy';
export { reopenWorkspace } from './workspacePrivacy';

export { ECS_API_BASE };
let opening;
const previousLogout = readLogoutState();
let session = { userId: null, data: null, revision: 0, saving: false, error: '', conflict: false, ...previousLogout,
  signedOut: !!previousLogout, locked: !!previousLogout, pending: false, logoutFailed: !!(previousLogout?.pending || previousLogout?.logoutFailed) };
const listeners = new Set();
let timer;
let inFlight;
let version = 0;
let persistedVersion = 0;
const cycleProject = new URLSearchParams(window.location.search).get('cycleProject');
let cycleVersion = null;
const cacheKey = id => `tdp_tab_v1:${id}:${getRecordingContext()}`;
const emit = () => listeners.forEach(listener => listener(session));
const cache = dirty => {
  if (session.authMode === 'shibboleth' || !session.data || session.locked) return;
  try { sessionStorage.setItem(cacheKey(session.userId), JSON.stringify({ data: session.data, revision: session.revision, dirty })); }
  catch (_) { session = { ...session, error: 'Browser backup storage is full. Keep this page open until your work is saved.' }; }
};
export function getWorkspaceSession() { return session; }
export function subscribeWorkspace(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export async function workspaceFetch(url, options = {}) {
  if (session.locked) throw new Error('Your account changed or you signed out. Reload to open your workspace.');
  const response = await fetch(url, { ...options, credentials: 'include', headers: {
    ...options.headers, ...(getRecordingContext() ? { 'X-ECS-Recording-Context': getRecordingContext() } : {}), ...(session.userId ? { 'X-ECS-Workspace-User': String(session.userId) } : {}),
  } });
  if (session.locked) throw new Error('Your account changed or you signed out. Reload to open your workspace.');
  if ([401, 409].includes(response.status)) {
    const result = await response.clone().json().catch(() => ({}));
    if (response.status === 401 || result.code === 'WORKSPACE_IDENTITY_CHANGED') lockWorkspace();
  }
  return response;
}
function lockWorkspace() {
  clearTimeout(timer);
  clearPrivateWorkspaceStorage();
  session = { ...session, data: null, locked: true, checking: false, conflict: false,
    error: 'Your account changed or you signed out. Reload to open your workspace.' };
  emit();
}
export function concealWorkspace() {
  if (session.userId && !session.locked) { session = { ...session, checking: true }; emit(); }
}
export async function verifyWorkspaceIdentity() {
  if (session.locked || !session.userId) return;
  try {
    const response = await workspaceFetch(`${ECS_API_BASE}/api/workspace/session`);
    if (!response.ok || (await response.json()).userId !== session.userId) { lockWorkspace(); return; }
    if (cycleProject && cycleVersion !== null) {
      const current = await workspaceFetch(`${ECS_API_BASE}/api/cycle1/projects/${cycleProject}`);
      if (!current.ok) throw new Error('Could not verify the linked Cycle 1 draft.');
      const draft = await current.json();
      if (draft.project.version !== cycleVersion) {
        if (version !== persistedVersion || inFlight) {
          session = { ...session, conflict: true, error: 'The Cycle 1 review changed this script. Download your unsaved work, then reload to use the accepted revision.', checking: false }; emit(); return;
        }
        const sync = await workspaceFetch(`${ECS_API_BASE}/api/cycle1/projects/${cycleProject}/recording`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        if (!sync.ok) throw new Error('Could not synchronize the accepted script.');
        const saved = await workspaceFetch(`${ECS_API_BASE}/api/workspace/recording`);
        if (!saved.ok) throw new Error('Could not load the accepted script.');
        const result = await saved.json();
        if (result.userId !== session.userId || result.contextId !== getRecordingContext()) throw new Error('The recording workspace changed.');
        cycleVersion = draft.project.version;
        session = { ...session, data: result.data, revision: result.revision }; cache(false);
      }
    }
    session = { ...session, checking: false }; emit();
  } catch { if (!session.locked) { session = { ...session, checking: true }; emit(); } }
}
export function openWorkspace() {
  if (session.signedOut || readLogoutState()) return Promise.reject(new Error('This browser has signed out.'));
  if (!opening) opening = (async () => {
    const response = await fetch(`${ECS_API_BASE}/api/workspace`, { method: 'POST', credentials: 'include' });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      // Recording Space and ECS share one sign-in (and one account), so signing in here also signs in to ECS.
      const failure = new Error(error.error || 'Could not open your workspace. Check the ECS server and try again.');
      failure.code = error.code; failure.authMode = error.authMode;
      throw failure;
    }
    const identity = await response.json();
    if (readLogoutState()) throw new Error('This browser has signed out.');
    if (!Number.isInteger(identity.userId)) throw new Error('Invalid workspace response.');
    session = { ...session, userId: identity.userId, authMode: identity.authMode || 'dev', logoutUrl: identity.logoutUrl };
    const drafts = await prepareRecordingTab(identity.userId);
    if (identity.authMode === 'shibboleth') {
      // University work stays on the server; browser copies cannot cross accounts.
      try {
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith('tdp_workspace_v1:') || ['tdp_gc_recording_draft_v3', 'tdp_gc_saved_sentences_v1', 'tdp_gc_script_id'].includes(key)) localStorage.removeItem(key);
        }
      } catch (_) {}
      try { for (const key of Object.keys(sessionStorage)) if (key.startsWith('tdp_tab_v1:')) sessionStorage.removeItem(key); } catch (_) {}
    }
    if (cycleProject) {
      if (!/^[a-f0-9-]{36}$/.test(cycleProject)) throw new Error('Invalid Cycle 1 draft link.');
      const sync = await workspaceFetch(`${ECS_API_BASE}/api/cycle1/projects/${cycleProject}/recording`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const result = await sync.json();
      if (!sync.ok) throw new Error(result.error || 'Could not open the Cycle 1 recording script.');
      cycleVersion = result.version;
    }
    const saved = await workspaceFetch(`${ECS_API_BASE}/api/workspace/recording`);
    if (!saved.ok) throw new Error('Could not load your Recording Space. Please try again.');
    const result = await saved.json();
    if (result.userId !== identity.userId || result.contextId !== getRecordingContext()) throw new Error('Could not verify this tab’s Recording Space. Reload after the server update.');
    if (session.locked || readLogoutState()) throw new Error('This browser has signed out.');
    let data = result.data;
    let dirty = false;
    let backup;
    try { if (identity.authMode !== 'shibboleth') backup = JSON.parse(sessionStorage.getItem(cacheKey(identity.userId)) || 'null'); } catch (_) {}
    if (backup && backup.dirty && backup.revision === result.revision) { data = backup.data; dirty = true; }
    else if (backup && backup.dirty) {
      try { sessionStorage.setItem(`${cacheKey(identity.userId)}:recovery`, JSON.stringify(backup)); } catch (_) {}
    }
    // Previous shared drafts are retained on the server for explicit backup download.
    try { localStorage.setItem('ecsWorkspaceId', String(identity.userId)); } catch (_) {}
    let hasRecovery = false;
    try { hasRecovery = !!sessionStorage.getItem(`${cacheKey(identity.userId)}:recovery`); } catch (_) {}
    session = { userId: identity.userId, authMode: identity.authMode || 'dev', logoutUrl: identity.logoutUrl, drafts: drafts.drafts, context: getRecordingContext(), previousSharedDraft: !!result.previousSharedDraft, data, revision: result.revision, saving: false, error: '', conflict: false, locked: false, checking: false, hasRecovery };
    cache(dirty);
    emit();
    if (dirty) { version++; scheduleSave(); }
    return identity.userId;
  })().catch(error => { opening = null; throw error; });
  return opening;
}
function scheduleSave() {
  clearTimeout(timer);
  timer = setTimeout(() => { flushWorkspace().catch(() => {}); }, 500);
}
export function updateWorkspaceData(patch) {
  if (!session.userId || !session.data) throw new Error('Your workspace is still opening. Please try again.');
  session = { ...session, data: { ...session.data, ...patch } };
  version++;
  cache(true);
  emit();
  if (!session.conflict) scheduleSave();
}
export function flushWorkspace() {
  clearTimeout(timer);
  if (inFlight) return inFlight;
  if (!session.data || session.conflict) return Promise.resolve();
  inFlight = (async () => {
    let sent;
    do {
      sent = version;
      session = { ...session, saving: true, error: '' }; emit();
      const response = await workspaceFetch(`${ECS_API_BASE}/api/workspace/recording`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: session.data, revision: session.revision }),
      });
      const result = await response.json();
      if (!response.ok) {
        session = { ...session, conflict: response.status === 409 };
        throw new Error(result.error || 'Could not save your workspace.');
      }
      persistedVersion = sent;
      session = { ...session, revision: result.revision };
      cache(version !== sent);
    } while (version !== sent);
  })().catch(error => { if (!session.locked) { session = { ...session, error: error.message }; cache(true); } })
    .finally(() => { session = { ...session, saving: false }; inFlight = null; emit(); });
  return inFlight;
}
window.addEventListener('online', () => { if (session.data && !session.conflict) flushWorkspace(); });

// Export a retained draft for recovery without overwriting newer server work.
export function downloadWorkspaceBackup() {
  let backup;
  try { if (session.authMode !== 'shibboleth' && !session.conflict) backup = sessionStorage.getItem(`${cacheKey(session.userId)}:recovery`); } catch (_) {}
  const blob = new Blob([backup || JSON.stringify({ data: session.data, revision: session.revision }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = 'recording-space-backup.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

subscribeWorkspaceLogout(message => {
  if (session.userId && message.userId && session.userId !== message.userId) return;
  clearTimeout(timer);
  clearPrivateWorkspaceStorage();
  session = { ...session, ...message, signedOut: true, locked: true, checking: false, data: null };
  emit();
});
let logoutRequest;
export function logoutWorkspace() {
  if (logoutRequest) return logoutRequest;
  const current = { userId: session.userId, authMode: session.authMode, logoutUrl: session.logoutUrl };
  // Start saving the current draft, then hide work immediately in every matching tab.
  const saving = flushWorkspace();
  announceWorkspaceLogout({ ...current, pending: true, logoutFailed: false, error: '' });
  logoutRequest = (async () => {
    let deadline;
    try { await Promise.race([saving, new Promise(resolve => { deadline = setTimeout(resolve, 3000); })]); }
    finally { clearTimeout(deadline); }
    const result = await requestWorkspaceLogout(`${ECS_API_BASE}/api/workspace/logout`, current.userId);
    announceWorkspaceLogout({ ...current, pending: false, logoutFailed: false, error: '' });
    if (current.authMode === 'shibboleth') window.location.assign(safeLogoutPath(result.logoutUrl || current.logoutUrl));
  })().catch(error => {
    announceWorkspaceLogout({ ...current, pending: false, error: error.message, logoutFailed: true });
  }).finally(() => { logoutRequest = null; });
  return logoutRequest;
}

export async function downloadPreviousSharedDraft() {
  const response = await workspaceFetch(`${ECS_API_BASE}/api/workspace/recording/previous`);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not read previous shared work.');
  if (!result.data) throw new Error('There is no previous shared draft.');
  const url = URL.createObjectURL(new Blob([JSON.stringify(result.data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = 'previous-recording-space.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

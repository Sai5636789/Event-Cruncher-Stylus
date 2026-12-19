import { getRecordingContext } from './recordingTab';
import { readLogoutState, clearPrivateWorkspaceStorage, announceWorkspaceLogout, subscribeWorkspaceLogout, safeLogoutPath, requestWorkspaceLogout } from './workspacePrivacy';
export { reopenWorkspace } from './workspacePrivacy';
const previousLogout = readLogoutState();
let identity = { userId: null, authMode: 'dev', checking: false, ...previousLogout,
  signedOut: !!previousLogout, locked: !!previousLogout, pending: false, logoutFailed: !!(previousLogout?.pending || previousLogout?.logoutFailed) };
const listeners = new Set();
function publish(patch) { identity = { ...identity, ...patch }; listeners.forEach(listener => listener(identity)); }
export function getWorkspaceIdentity() { return identity; }
export function subscribeWorkspaceIdentity(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export function setWorkspaceIdentity(userId, authMode = 'dev', logoutUrl = null) {
  if (identity.locked || readLogoutState()) throw new Error('This browser has signed out. Open a new workspace to continue.');
  publish({ userId, authMode, logoutUrl, locked: false, checking: false });
}
let verificationGeneration = 0;
export function concealWorkspace() { verificationGeneration++; if (identity.userId && !identity.locked) publish({ checking: true }); }
function lockWorkspace() { clearPrivateWorkspaceStorage(); publish({ locked: true, checking: false }); }
export function workspaceUrl(input) {
  const parsed = new URL(input, window.location.origin);
  const localApi = ['localhost', '127.0.0.1'].includes(parsed.hostname) && parsed.port === '4000';
  const tabDownload = (parsed.hostname === window.location.hostname || localApi) && (/^(?:\/api\/(?:avfiles|descfiles)\/download\/\d+|\/api\/cycle1\/projects\/[^/]+\/assets\/[^/]+)$/.test(parsed.pathname));
  if (tabDownload && getRecordingContext()) parsed.searchParams.set('tab', getRecordingContext());
  if ((parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') && parsed.port === '4000') {
    if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
      parsed.hostname = window.location.hostname;
      return parsed.toString();
    }
    return parsed.pathname + parsed.search + parsed.hash;
  }
  return tabDownload ? parsed.toString() : input;
}
export async function workspaceFetch(input, options = {}) {
  const url = typeof input === 'string' ? workspaceUrl(input) : input;
  if (typeof url === 'string') {
    const target = new URL(url, window.location.origin);
    if (target.pathname.startsWith('/api/') && target.hostname === window.location.hostname) {
      if (identity.locked) throw new Error('Your account changed or you signed out. Reload to open your workspace.');
      const response = await window.fetch(url, { ...options, credentials: 'include', headers: {
        ...options.headers, ...(getRecordingContext() ? { 'X-ECS-Recording-Context': getRecordingContext() } : {}), ...(identity.userId ? { 'X-ECS-Workspace-User': String(identity.userId) } : {}),
      } });
      if (identity.locked) throw new Error('Your account changed or you signed out. Reload to open your workspace.');
      if ([401, 409].includes(response.status)) {
        const body = await response.clone().json().catch(() => ({}));
        if (response.status === 401 || body.code === 'WORKSPACE_IDENTITY_CHANGED') lockWorkspace();
      }
      return response;
    }
  }
  return window.fetch(url, options);
}
export async function verifyWorkspaceIdentity() {
  if (!identity.userId || identity.locked) return;
  const generation = ++verificationGeneration;
  try {
    const response = await workspaceFetch('/api/workspace/session');
    if (!response.ok) {
      if (generation === verificationGeneration) publish({ checking: true });
      return;
    }
    if ((await response.json()).userId !== identity.userId) { lockWorkspace(); return; }
    if (generation === verificationGeneration && !document.hidden && !identity.locked) publish({ checking: false });
  } catch { if (generation === verificationGeneration) publish({ checking: true }); }
}

subscribeWorkspaceLogout(message => {
  if (identity.userId && message.userId && identity.userId !== message.userId) return;
  clearPrivateWorkspaceStorage();
  publish({ ...message, signedOut: true, locked: true, checking: false });
});
let logoutRequest;
export function logoutWorkspace() {
  if (logoutRequest) return logoutRequest;
  const current = { userId: identity.userId, authMode: identity.authMode, logoutUrl: identity.logoutUrl };
  announceWorkspaceLogout({ ...current, pending: true, logoutFailed: false, error: '' });
  logoutRequest = (async () => {
    const result = await requestWorkspaceLogout('/api/workspace/logout', current.userId);
    announceWorkspaceLogout({ ...current, pending: false, logoutFailed: false, error: '' });
    if (current.authMode === 'shibboleth') window.location.assign(safeLogoutPath(result.logoutUrl || current.logoutUrl));
  })().catch(error => {
    announceWorkspaceLogout({ ...current, pending: false, error: error.message, logoutFailed: true });
  }).finally(() => { logoutRequest = null; });
  return logoutRequest;
}

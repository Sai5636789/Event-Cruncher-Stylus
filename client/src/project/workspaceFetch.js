import appConfig from '../config/appConfig';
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
export function setWorkspaceIdentity(userId, authMode = 'dev', logoutUrl = null, expiresMs = null) {
  if (identity.locked || readLogoutState()) throw new Error('This browser has signed out. Open a new workspace to continue.');
  publish({ userId, authMode, logoutUrl, locked: false, checking: false });
  watchLoginEnd(expiresMs);
}
// When the server says when this login ends, check right then (and so go to sign in) without waiting for a click.
// Browsers may delay a timer in a background tab by up to about a minute; the check every 15 seconds covers the rest.
let endTimer = null;
export function watchLoginEnd(expiresMs, now = Date.now()) {
  clearTimeout(endTimer); endTimer = null;
  if (!Number.isFinite(expiresMs)) return;
  endTimer = setTimeout(() => { endTimer = null; verifyWorkspaceIdentity(); }, Math.min(Math.max(expiresMs - now + 1000, 0), 2147483647));
}
let verificationGeneration = 0;
// While the login is expired the identity cannot be re-checked, so the page is not hidden (it is the same person's work).
export function concealWorkspace() { verificationGeneration++; if (identity.userId && !identity.locked && !identity.loginExpired) publish({ checking: true }); }
function lockWorkspace() { clearInterval(probeTimer); probeTimer = null; clearPrivateWorkspaceStorage(); publish({ locked: true, checking: false, loginExpired: false }); }

// An expired login is not a sign-out. It shows up as ECS's "login required" answer, or as the proxy redirecting
// the call to the university login page (ECS never redirects an API call). The page then reloads, which opens the
// sign-in (the Sign in form locally, the university login in production) and comes back to this same page.
// Only once a minute: if the sign-in does not take, the page stays open with "Sign in again" (a new tab) instead.
export const LOGIN_RESTORED_EVENT = 'ecs-login-restored';
const SIGN_IN_TRIED = 'ecs_sign_in_tried_ms';
let probeTimer = null;
export function goToSignIn(now = Date.now()) {
  try {
    if (now - Number(sessionStorage.getItem(SIGN_IN_TRIED) || 0) < 60000) return false;
    sessionStorage.setItem(SIGN_IN_TRIED, String(now));
  } catch (_) { return false; }
  window.location.reload();
  return true;
}
function markLoginExpired() {
  if (identity.locked || identity.signedOut) return;
  if (!identity.loginExpired) publish({ loginExpired: true, checking: false });
  if (goToSignIn()) return;
  if (!probeTimer) probeTimer = setInterval(() => { probeLogin(); }, 10000);
}
export function loginExpiredError() {
  const error = new Error('Your login has expired. Sign in again; your work on this page is kept.');
  error.code = 'LOGIN_EXPIRED';
  return error;
}
export async function probeLogin() {
  if (!identity.loginExpired || identity.locked) return false;
  let response;
  try {
    response = await window.fetch('/api/workspace/session', { credentials: 'include', redirect: 'manual', headers: {
      ...(getRecordingContext() ? { 'X-ECS-Recording-Context': getRecordingContext() } : {}), ...(identity.userId ? { 'X-ECS-Workspace-User': String(identity.userId) } : {}),
    } });
  } catch (_) { return false; }
  if (response.type === 'opaqueredirect') return false;
  const body = await response.json().catch(() => ({}));
  if (response.ok) {
    if (body.userId !== identity.userId) { lockWorkspace(); return false; }
    clearInterval(probeTimer); probeTimer = null;
    publish({ loginExpired: false, checking: false });
    window.dispatchEvent(new CustomEvent(LOGIN_RESTORED_EVENT));
    return true;
  }
  if ((response.status === 401 && body.code !== 'WORKSPACE_LOGIN_REQUIRED') || response.status === 409) lockWorkspace();
  return false;
}
// Where "Sign in again" goes: any page starts a new university login; signed-in.html just says it worked.
// Locally the sign-in is on the landing page's port (3003); a sign-in there covers every localhost port.
export const signInAgainUrl = authMode => (authMode === 'shibboleth' ? '/signed-in.html' : appConfig.LANDING_URL);
export function workspaceUrl(input) {
  const parsed = new URL(input, window.location.origin);
  const localApi = ['localhost', '127.0.0.1'].includes(parsed.hostname) && parsed.port === '4000';
  const tabDownload = (parsed.hostname === window.location.hostname || localApi) && (/^(?:\/api\/(?:avfiles|descfiles)\/download\/\d+|\/api\/cycle1\/projects\/[^/]+\/(?:assets\/[^/]+|takes\/[^/]+\/audio)|\/api\/narrative\/projects\/[^/]+\/(?:assets|pictures)\/[^/]+)$/.test(parsed.pathname));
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
      const response = await window.fetch(url, { ...options, credentials: 'include', redirect: 'manual', headers: {
        ...options.headers, ...(getRecordingContext() ? { 'X-ECS-Recording-Context': getRecordingContext() } : {}), ...(identity.userId ? { 'X-ECS-Workspace-User': String(identity.userId) } : {}),
      } });
      if (identity.locked) throw new Error('Your account changed or you signed out. Reload to open your workspace.');
      if (response.type === 'opaqueredirect') { markLoginExpired(); throw loginExpiredError(); }
      if ([401, 409].includes(response.status)) {
        const body = await response.clone().json().catch(() => ({}));
        if (response.status === 401 && body.code === 'WORKSPACE_LOGIN_REQUIRED') markLoginExpired();
        else if (response.status === 401 || body.code === 'WORKSPACE_IDENTITY_CHANGED') lockWorkspace();
      }
      return response;
    }
  }
  return window.fetch(url, options);
}
export async function verifyWorkspaceIdentity() {
  if (!identity.userId || identity.locked) return;
  if (identity.loginExpired) { probeLogin(); return; }
  const generation = ++verificationGeneration;
  try {
    const response = await workspaceFetch('/api/workspace/session');
    if (identity.loginExpired) return;
    if (!response.ok) {
      if (generation === verificationGeneration) publish({ checking: true });
      return;
    }
    const body = await response.json();
    if (body.userId !== identity.userId) { lockWorkspace(); return; }
    if (body.expiresMs) watchLoginEnd(body.expiresMs);
    if (generation === verificationGeneration && !document.hidden && !identity.locked) publish({ checking: false });
  } catch { if (generation === verificationGeneration && !identity.loginExpired) publish({ checking: true }); }
}

subscribeWorkspaceLogout(message => {
  if (identity.userId && message.userId && identity.userId !== message.userId) return;
  clearPrivateWorkspaceStorage();
  publish({ ...message, signedOut: true, locked: true, checking: false });
});
let logoutRequest;
// { everywhere: true } also ends this account's sessions on every other device and hostname (shared computers).
export function logoutWorkspace(options) {
  if (logoutRequest) return logoutRequest;
  const everywhere = !!(options && options.everywhere === true);
  clearInterval(probeTimer); probeTimer = null;
  const current = { userId: identity.userId, authMode: identity.authMode, logoutUrl: identity.logoutUrl, everywhere };
  announceWorkspaceLogout({ ...current, pending: true, logoutFailed: false, error: '' });
  logoutRequest = (async () => {
    const result = await requestWorkspaceLogout('/api/workspace/logout', current.userId, everywhere);
    announceWorkspaceLogout({ ...current, pending: false, logoutFailed: false, error: '' });
    if (current.authMode === 'shibboleth') window.location.assign(safeLogoutPath(result.logoutUrl || current.logoutUrl));
  })().catch(error => {
    announceWorkspaceLogout({ ...current, pending: false, error: error.message, logoutFailed: true });
  }).finally(() => { logoutRequest = null; });
  return logoutRequest;
}

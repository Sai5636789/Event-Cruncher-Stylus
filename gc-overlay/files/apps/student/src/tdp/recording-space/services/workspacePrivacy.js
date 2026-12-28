import { takeVault } from './takeVault';
// Only application-owned private storage is removed; preferences and other apps stay intact.
const SIGNED_OUT_KEY = 'ecs_workspace_signed_out';
const LOGOUT_EVENT = 'ecs-workspace-logout';
export function readLogoutState() {
  try { return JSON.parse(localStorage.getItem(SIGNED_OUT_KEY) || 'null'); } catch (_) { return null; }
}
export function clearPrivateWorkspaceStorage() {
  for (const name of ['localStorage', 'sessionStorage']) {
    try {
      const storage = window[name];
      for (const key of Object.keys(storage)) {
        if (key === 'ecsWorkspaceId' || key === 'ecs_active_draft_v1' || key.startsWith('tdp_tab_v1:') || key.startsWith('ecs_interaction_log') || key.startsWith('tdp_workspace_v1:') ||
            key.startsWith('tdp_gc_recording_draft_') || ['tdp_gc_saved_sentences_v1', 'tdp_gc_script_id'].includes(key)) storage.removeItem(key);
      }
    } catch (_) { /* Server revocation still protects requests if storage is unavailable. */ }
  }
  // Unsaved takes kept on this computer go too (logout confirms first when there are any).
  takeVault.clear().catch(() => {});
}
export function announceWorkspaceLogout(state) {
  clearPrivateWorkspaceStorage();
  const message = { ...state, at: Date.now(), nonce: Math.random().toString(36).slice(2) };
  try { localStorage.setItem(SIGNED_OUT_KEY, JSON.stringify(message)); } catch (_) {}
  window.dispatchEvent(new CustomEvent(LOGOUT_EVENT, { detail: message }));
}
export function subscribeWorkspaceLogout(callback) {
  const local = event => callback(event.detail);
  const otherTab = event => {
    if (event.key !== SIGNED_OUT_KEY || !event.newValue) return;
    try { callback(JSON.parse(event.newValue)); } catch (_) {}
  };
  window.addEventListener(LOGOUT_EVENT, local);
  window.addEventListener('storage', otherTab);
  return () => { window.removeEventListener(LOGOUT_EVENT, local); window.removeEventListener('storage', otherTab); };
}
export function reopenWorkspace() {
  try { localStorage.removeItem(SIGNED_OUT_KEY); } catch (_) {}
  window.location.reload();
}
export function safeLogoutPath(value) {
  return typeof value === 'string' && /^\/(?!\/)[a-zA-Z0-9/._-]+$/.test(value) && !value.split('/').includes('..') ? value : '/Shibboleth.sso/Logout';
}
export async function requestWorkspaceLogout(url, userId, everywhere = false) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await window.fetch(url, {
      method: 'POST', credentials: 'include', signal: controller.signal, headers: {
        'Content-Type': 'application/json', 'X-ECS-Workspace-User': String(userId),
      }, body: JSON.stringify(everywhere ? { everywhere: true } : {}),
    });
    const result = await response.json().catch(() => ({}));
    if ((!response.ok || !result.loggedOut) && response.status !== 401) throw new Error(result.error || 'Could not end the server session. Retry logout.');
    return result;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Logout timed out. Your private data is hidden. Retry logout.');
    throw error;
  } finally { clearTimeout(timeout); }
}

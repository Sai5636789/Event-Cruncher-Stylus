// Drafts: each saved piece of work belongs to the signed-in account (like a conversation in Claude).
// Any tab or device can list them and open one by link. This tab remembers which draft it has open.
const KEY = 'ecs_active_draft_v1';
const host = window.location.hostname;
const local = host === 'localhost' || host === '127.0.0.1';
// Where ECS and the shared sign-in (the landing page) live. Locally they have their own ports, as in the request to
// UF IT: ECS 3000, Grammar Cruncher 3001, landing page 3003. In production Grammar Cruncher is served under /grammar/
// on the same address as ECS, so both are this origin.
export const ECS_APP_URL = process.env.REACT_APP_ECS_URL || (local ? `${window.location.protocol}//${host}:3000` : window.location.origin);
export const SIGN_IN_URL = process.env.REACT_APP_SIGN_IN_URL || (local ? `${window.location.protocol}//${host}:3003` : window.location.origin);
// Recording Space talks to the ECS API directly; ECS and Recording Space share the signed-in account.
export const ECS_API_BASE = process.env.REACT_APP_ECS_API_URL ||
  (local ? `${window.location.protocol}//${host}:4000` : window.location.origin);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function createDraftSession(env = {}) {
  const doFetch = env.fetch || ((...args) => window.fetch(...args));
  const base = env.base === undefined ? ECS_API_BASE : env.base;
  const storage = () => env.storage || window.sessionStorage;
  const where = () => env.location || window.location;
  const history = () => env.history || window.history;
  let current = null, opening = null, userId = null;

  async function api(path, options = {}) {
    const response = await doFetch(base + path, { ...options, credentials: 'include', headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers, 'X-ECS-Workspace-User': String(userId),
    } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(body.error || 'Could not reach your drafts. Please try again.'); error.status = response.status; error.code = body.code; throw error; }
    return body;
  }
  const remembered = () => { try { return storage().getItem(KEY); } catch (_) { return null; } };
  function linkFor(id) {
    const url = new URL(where().href);
    url.searchParams.set('draft', id);
    return url.toString();
  }
  // Which draft to open: the one in the link, else the one this tab had open, else the most recently changed.
  // A link to a draft that is not in this account (or was deleted) falls back instead of showing someone else's work.
  function prepare(signedInUserId) {
    if (!opening) opening = (async () => {
      userId = signedInUserId;
      let { drafts } = await api('/api/drafts');
      const asked = new URL(where().href).searchParams.get('draft');
      let chosen = [asked, remembered()].filter(id => UUID.test(id || '')).map(id => drafts.find(d => d.id === id)).find(Boolean) || drafts[0];
      if (!chosen) { chosen = (await api('/api/drafts', { method: 'POST', body: JSON.stringify({ title: 'My first draft' }) })).draft; drafts = [chosen]; }
      current = chosen.id;
      try {
        storage().setItem(KEY, current);
        // Other drafts' local notes are not needed in this tab.
        for (const key of Object.keys(storage())) {
          if (key.startsWith('ecs_interaction_log:') && !key.endsWith(`:${current}`)) storage().removeItem(key);
          if (key.startsWith('tdp_tab_v1:') && !key.endsWith(`:${current}`) && !key.endsWith(`:${current}:recovery`)) storage().removeItem(key);
        }
      } catch (_) { /* The draft still works; a reload will pick the most recent one. */ }
      try { history().replaceState(history().state, '', linkFor(current)); } catch (_) {}
      return { drafts, current };
    })().catch(error => { opening = null; throw error; });
    return opening;
  }
  function open(id) {
    if (!UUID.test(id || '')) throw new Error('Invalid draft.');
    try { storage().setItem(KEY, id); } catch (_) {}
    where().assign(linkFor(id));
  }
  return {
    prepare, open, linkFor, get: () => current,
    async create(title) { const { draft } = await api('/api/drafts', { method: 'POST', body: JSON.stringify(title ? { title } : {}) }); return draft; },
    rename: (id, title) => api(`/api/drafts/${id}`, { method: 'PUT', body: JSON.stringify({ title }) }),
    async remove(id) {
      await api(`/api/drafts/${id}`, { method: 'DELETE' });
      // Leave the deleted draft: the next load opens the most recent remaining one (or a new one).
      try { storage().removeItem(KEY); } catch (_) {}
      const url = new URL(where().href); url.searchParams.delete('draft'); where().assign(url.toString());
    },
  };
}
const session = createDraftSession();
export const prepareRecordingTab = session.prepare;
export const getRecordingContext = session.get;
export const openDraft = session.open;
export const draftLink = session.linkFor;
export const createDraft = session.create;
export const renameDraft = session.rename;
export const deleteDraft = session.remove;

/**
 * Takes that are recorded but not yet saved on the ECS server are kept on this computer (IndexedDB), so a reload,
 * an expired login, a closed laptop or a dropped connection cannot lose them. The vault mirrors the controller's
 * pending takes exactly: a take leaves the vault when it is saved to the server or the student cancels it.
 *
 * Privacy: entries belong to one account and one draft. Other accounts' takes are deleted when someone else opens
 * the Recording Space, everything is deleted on logout or an account change, and entries older than MAX_AGE_DAYS
 * are dropped.
 *
 * Without IndexedDB (old browsers, private modes, tests) the vault keeps takes in memory only: still safe across an
 * expired login, not across a reload.
 */
const DB_NAME = 'tdp-unsaved-takes';
const STORE = 'takes';
export const MAX_AGE_DAYS = 14;
const SLOTS = ['original', 'retake'];

export function takeKey({ userId, contextId, scriptId, actId, slot }) {
  return [userId, contextId, scriptId, actId, slot].map(String).join('|');
}
const valid = e => e && e.userId != null && e.contextId && e.scriptId && e.actId && SLOTS.includes(e.slot) && e.blob instanceof Blob;

function memoryStore() {
  const rows = new Map();
  return {
    put: async row => { rows.set(row.key, row); },
    remove: async key => { rows.delete(key); },
    all: async () => [...rows.values()],
    clear: async () => { rows.clear(); },
  };
}

function indexedStore(idb) {
  let opening;
  const open = () => opening || (opening = new Promise((resolve, reject) => {
    const request = idb.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opening = null; reject(request.error || new Error('Could not open browser storage.')); };
    request.onblocked = () => { opening = null; reject(new Error('Browser storage is busy in another tab.')); };
  }));
  const run = (mode, work) => open().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let result;
    const request = work(store);
    if (request) request.onsuccess = () => { result = request.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || new Error('Browser storage failed.'));
    tx.onabort = () => reject(tx.error || new Error('Browser storage was full or unavailable.'));
  }));
  return {
    put: row => run('readwrite', store => store.put(row)),
    remove: key => run('readwrite', store => store.delete(key)),
    all: () => run('readonly', store => store.getAll()),
    clear: () => run('readwrite', store => store.clear()),
  };
}

export function createTakeVault({ idb, now = () => Date.now() } = {}) {
  let store = idb ? indexedStore(idb) : memoryStore();
  // If IndexedDB fails (quota, private mode), fall back to memory instead of losing the take.
  const safely = async (operation, ...args) => {
    try { return await store[operation](...args); } catch (error) {
      if (store.memory) throw error;
      const rows = await store.all().catch(() => []);
      store = memoryStore(); store.memory = true;
      for (const row of rows) await store.put(row);
      return store[operation](...args);
    }
  };
  const fresh = row => now() - (row.savedAt || 0) <= MAX_AGE_DAYS * 86400000;

  return {
    async put(entry) {
      if (!valid(entry)) return;
      await safely('put', {
        key: takeKey(entry), userId: entry.userId, contextId: entry.contextId, scriptId: entry.scriptId,
        actId: entry.actId, slot: entry.slot, blob: entry.blob, duration: entry.duration || 0,
        mimeType: entry.mimeType || entry.blob.type || 'audio/webm',
        replacesOriginalId: entry.replacesOriginalId || null, replacesRetakeId: entry.replacesRetakeId || null,
        savedAt: now(),
      });
    },
    remove: parts => safely('remove', takeKey(parts)),
    // The takes of one account and draft (and script), newest first. Old entries are deleted on the way.
    async list({ userId, contextId, scriptId }) {
      const rows = (await safely('all')) || [];
      const out = [];
      for (const row of rows) {
        if (!fresh(row)) { await safely('remove', row.key); continue; }
        if (String(row.userId) === String(userId) && row.contextId === contextId && (!scriptId || row.scriptId === scriptId)) out.push(row);
      }
      return out.sort((a, b) => b.savedAt - a.savedAt);
    },
    async count(userId) {
      const rows = (await safely('all')) || [];
      return rows.filter(row => String(row.userId) === String(userId) && fresh(row)).length;
    },
    // Someone else signed in on this computer: the previous accounts' takes must not stay behind.
    async removeOthers(userId) {
      const rows = (await safely('all')) || [];
      for (const row of rows) if (String(row.userId) !== String(userId)) await safely('remove', row.key);
    },
    clear: () => safely('clear'),
  };
}

export const takeVault = createTakeVault({ idb: typeof indexedDB !== 'undefined' ? indexedDB : null });

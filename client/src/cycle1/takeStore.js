// Takes not yet saved to the server, kept in this browser (IndexedDB) so a recording survives an expired login,
// a lost connection or a reload. Each is removed as soon as the server has it. Nothing here leaves the browser
// except to the student's own ECS account.
const DB = 'ecs_record_lines_v1', STORE = 'pending';
function open() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('This browser cannot keep recordings while offline.')); return; }
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function run(mode, action) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode), result = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(result?.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}
export const keepTake = take => run('readwrite', store => store.put(take));
export const dropTake = id => run('readwrite', store => store.delete(id));
// The takes still waiting for this skit, oldest first.
export async function pendingTakes(projectId) {
  const all = await run('readonly', store => store.getAll());
  return (all || []).filter(take => take.projectId === projectId).sort((a, b) => a.at - b.at);
}

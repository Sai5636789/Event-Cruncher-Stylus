import { createTakeVault, takeKey, MAX_AGE_DAYS } from './takeVault';

const take = (extra = {}) => ({ userId: 7, contextId: 'draft-a', scriptId: 'script-1', actId: 'act_1', slot: 'original',
  blob: new Blob(['audio'], { type: 'audio/webm' }), duration: 3, ...extra });

test('keeps takes per account and draft, newest first, and removes one when asked', async () => {
  let clock = 1000;
  const vault = createTakeVault({ now: () => clock });
  await vault.put(take());
  clock = 2000;
  await vault.put(take({ actId: 'act_2' }));
  await vault.put(take({ userId: 8 }));
  await vault.put(take({ contextId: 'draft-b' }));
  const mine = await vault.list({ userId: 7, contextId: 'draft-a', scriptId: 'script-1' });
  expect(mine.map(row => row.actId)).toEqual(['act_2', 'act_1']);
  expect(mine[1]).toMatchObject({ slot: 'original', duration: 3, mimeType: 'audio/webm' });
  await vault.remove(take());
  expect((await vault.list({ userId: 7, contextId: 'draft-a' })).map(row => row.actId)).toEqual(['act_2']);
  expect(await vault.count(7)).toBe(2);
});

test('the same take slot is replaced, not duplicated, and keeps what it replaces', async () => {
  const vault = createTakeVault();
  await vault.put(take());
  await vault.put(take({ duration: 9, replacesOriginalId: 11, replacesRetakeId: 22 }));
  const rows = await vault.list({ userId: 7, contextId: 'draft-a' });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ duration: 9, replacesOriginalId: 11, replacesRetakeId: 22 });
});

test('another account signing in removes the previous accounts\' takes; clear removes everything', async () => {
  const vault = createTakeVault();
  await vault.put(take({ userId: 7 }));
  await vault.put(take({ userId: 8 }));
  await vault.removeOthers(8);
  expect(await vault.count(7)).toBe(0);
  expect(await vault.count(8)).toBe(1);
  await vault.clear();
  expect(await vault.count(8)).toBe(0);
});

test('old takes expire and invalid entries are never stored', async () => {
  let clock = 0;
  const vault = createTakeVault({ now: () => clock });
  await vault.put(take());
  await vault.put(take({ slot: 'other' }));
  await vault.put(take({ blob: 'not audio' }));
  await vault.put(take({ actId: '' }));
  expect(await vault.count(7)).toBe(1);
  clock = (MAX_AGE_DAYS + 1) * 86400000;
  expect(await vault.list({ userId: 7, contextId: 'draft-a' })).toEqual([]);
  expect(await vault.count(7)).toBe(0);
});

test('when browser storage fails, takes are still kept (in memory)', async () => {
  const broken = { open: () => { const request = {}; setTimeout(() => request.onerror && request.onerror()); return request; } };
  const vault = createTakeVault({ idb: broken });
  await vault.put(take());
  expect(await vault.count(7)).toBe(1);
});

test('keys name the account, draft, script, line and slot', () => {
  expect(takeKey(take())).toBe('7|draft-a|script-1|act_1|original');
});

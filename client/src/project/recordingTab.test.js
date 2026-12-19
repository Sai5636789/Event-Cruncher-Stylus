import { createDraftSession } from './recordingTab';

const id = n => `00000000-0000-4000-8000-00000000000${n}`;
function setup({ drafts = [], url = 'http://localhost:3000/levels/cosmos', stored = null } = {}) {
  const calls = [];
  const store = new Map(stored ? [['ecs_active_draft_v1', stored]] : []);
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key), key: n => [...store.keys()][n], get length() { return store.size; } };
  const state = { list: drafts, replaced: null, assigned: null, href: url };
  const fetch = async (path, options = {}) => {
    calls.push({ path, method: options.method || 'GET', user: options.headers['X-ECS-Workspace-User'] });
    const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
    if (path === '/api/drafts' && !options.method) return reply(200, { drafts: state.list });
    if (path === '/api/drafts' && options.method === 'POST') { const draft = { id: id(9), title: JSON.parse(options.body).title || 'Untitled draft' }; state.list = [draft, ...state.list]; return reply(201, { draft }); }
    if (options.method === 'DELETE') return reply(200, { deleted: true });
    return reply(404, { error: 'no' });
  };
  const location = { get href() { return state.href; }, assign: href => { state.assigned = href; } };
  const history = { state: null, replaceState: (_, __, href) => { state.replaced = href; state.href = href; } };
  const session = createDraftSession({ fetch, storage, location, history });
  return { session, calls, state, store };
}
test('opens the draft named in the link, and puts it in the address bar', async () => {
  const ctx = setup({ drafts: [{ id: id(1), title: 'A' }, { id: id(2), title: 'B' }], url: `http://localhost:3000/levels/cosmos?draft=${id(2)}` });
  const result = await ctx.session.prepare(7);
  expect(result.current).toBe(id(2));
  expect(ctx.session.get()).toBe(id(2));
  expect(ctx.calls[0]).toMatchObject({ path: '/api/drafts', user: '7' });
  expect(ctx.state.replaced).toContain(`draft=${id(2)}`);
});

test('a new tab with no link resumes this tab\'s draft, else the most recent one', async () => {
  const drafts = [{ id: id(1), title: 'Newest' }, { id: id(2), title: 'Older' }];
  expect((await setup({ drafts }).session.prepare(1)).current).toBe(id(1));
  expect((await setup({ drafts, stored: id(2) }).session.prepare(1)).current).toBe(id(2));
});

test('a link to a draft that is not in this account falls back instead of opening it', async () => {
  const ctx = setup({ drafts: [{ id: id(1), title: 'Mine' }], url: `http://localhost:3000/?draft=${id(5)}` });
  expect((await ctx.session.prepare(1)).current).toBe(id(1));
  expect(ctx.state.replaced).toContain(`draft=${id(1)}`);
  expect(ctx.state.replaced).not.toContain(id(5));
});

test('a brand new account gets its first draft created', async () => {
  const ctx = setup();
  const result = await ctx.session.prepare(1);
  expect(ctx.calls.map(call => call.method)).toEqual(['GET', 'POST']);
  expect(result.current).toBe(id(9));
  expect(result.drafts).toHaveLength(1);
});

test('switching drafts navigates to its link; deleting one leaves it', async () => {
  const ctx = setup({ drafts: [{ id: id(1), title: 'A' }] });
  await ctx.session.prepare(1);
  ctx.session.open(id(2));
  expect(ctx.state.assigned).toContain(`draft=${id(2)}`);
  expect(() => ctx.session.open('not-a-draft')).toThrow();
  await ctx.session.remove(id(1));
  expect(ctx.state.assigned).not.toContain('draft=');
  expect(ctx.store.get('ecs_active_draft_v1')).toBeUndefined();
});

test('a failed list is reported and can be retried', async () => {
  let fail = true;
  const session = createDraftSession({ fetch: async () => (fail ? { ok: false, status: 503, json: async () => ({ error: 'down' }) } : { ok: true, status: 200, json: async () => ({ drafts: [{ id: id(1), title: 'A' }] }) }),
    storage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { href: 'http://localhost:3000/' }, history: { replaceState() {} } });
  await expect(session.prepare(1)).rejects.toThrow('down');
  fail = false;
  expect((await session.prepare(1)).current).toBe(id(1));
});

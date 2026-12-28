// An expired university login pauses the Recording Space (work kept); a sign-out or another account locks it.
const DRAFT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const json = (status, body, extra = {}) => ({ ok: status >= 200 && status < 300, status, type: 'basic', json: async () => body,
  clone() { return this; }, ...extra });

let session;
let calls;
let answer;
async function openAs(userId = 7, authMode = 'shibboleth') {
  jest.resetModules();
  localStorage.clear(); sessionStorage.clear();
  calls = [];
  answer = null;
  global.fetch = jest.fn(async (url, options = {}) => {
    calls.push({ url, options });
    const path = new URL(url, 'http://localhost').pathname;
    if (answer) { const next = answer(path, options); if (next) return next; }
    if (path === '/api/workspace' && options.method === 'POST') return json(200, { userId, authMode, logoutUrl: '/Shibboleth.sso/Logout' });
    if (path === '/api/drafts') return json(200, { drafts: [{ id: DRAFT, title: 'Draft' }] });
    if (path === '/api/workspace/recording') return json(200, { userId, contextId: DRAFT, data: { scriptId: 'script-1', speechActs: [] }, revision: 1 });
    if (path === '/api/workspace/session') return json(200, { userId });
    return json(404, {});
  });
  session = require('./workspaceSession');
  await session.openWorkspace();
  expect(session.getWorkspaceSession()).toMatchObject({ userId, locked: false });
}

test('"login required" from ECS pauses the page instead of signing out, and work is not cleared', async () => {
  await openAs();
  answer = path => path === '/api/tdp/recordings' && json(401, { code: 'WORKSPACE_LOGIN_REQUIRED' });
  const response = await session.workspaceFetch('http://localhost:4000/api/tdp/recordings', { method: 'POST' });
  expect(response.status).toBe(401);
  expect(session.getWorkspaceSession()).toMatchObject({ loginExpired: true, locked: false });
  expect(session.getWorkspaceSession().data).toBeTruthy();
});

test('a redirect to the university login is recognised as an expired login', async () => {
  await openAs();
  answer = path => path === '/api/tdp/recordings' && json(0, {}, { ok: false, type: 'opaqueredirect' });
  await expect(session.workspaceFetch('http://localhost:4000/api/tdp/recordings')).rejects.toMatchObject({ code: 'LOGIN_EXPIRED' });
  expect(session.getWorkspaceSession()).toMatchObject({ loginExpired: true, locked: false });
  expect(calls[calls.length - 1].options.redirect).toBe('manual');
});

test('when the same person has signed in again, the page carries on and announces it', async () => {
  await openAs();
  answer = path => path === '/api/tdp/recordings' && json(401, { code: 'WORKSPACE_LOGIN_REQUIRED' });
  await session.workspaceFetch('http://localhost:4000/api/tdp/recordings');
  const restored = jest.fn();
  window.addEventListener(session.LOGIN_RESTORED_EVENT, restored);
  answer = path => path === '/api/workspace/session' && json(401, { code: 'WORKSPACE_LOGIN_REQUIRED' });
  expect(await session.probeLogin()).toBe(false);
  expect(session.getWorkspaceSession().loginExpired).toBe(true);
  answer = null;
  expect(await session.probeLogin()).toBe(true);
  expect(session.getWorkspaceSession()).toMatchObject({ loginExpired: false, locked: false });
  expect(restored).toHaveBeenCalledTimes(1);
  window.removeEventListener(session.LOGIN_RESTORED_EVENT, restored);
});

test('if someone else signs in, the page locks', async () => {
  await openAs(7);
  answer = path => path === '/api/tdp/recordings' && json(401, { code: 'WORKSPACE_LOGIN_REQUIRED' });
  await session.workspaceFetch('http://localhost:4000/api/tdp/recordings');
  answer = path => path === '/api/workspace/session' && json(200, { userId: 99 });
  expect(await session.probeLogin()).toBe(false);
  expect(session.getWorkspaceSession()).toMatchObject({ locked: true, loginExpired: false, data: null });
});

test('a signed-out session (not an expired one) still locks the page', async () => {
  await openAs();
  answer = path => path === '/api/tdp/recordings' && json(401, { code: 'WORKSPACE_LOGGED_OUT' });
  await session.workspaceFetch('http://localhost:4000/api/tdp/recordings');
  expect(session.getWorkspaceSession()).toMatchObject({ locked: true });
});

test('sign out everywhere asks the server to end every session', async () => {
  await openAs(7, 'dev'); // dev mode: logout does not navigate to the Shibboleth handler (jsdom cannot)
  answer = path => path === '/api/workspace/logout' && json(200, { loggedOut: true, everywhere: true });
  await session.logoutWorkspace({ everywhere: true });
  const logout = calls.find(call => call.url.endsWith('/api/workspace/logout'));
  expect(JSON.parse(logout.options.body)).toEqual({ everywhere: true });
  expect(session.getWorkspaceSession()).toMatchObject({ signedOut: true, everywhere: true });
});

test('a plain log out (a click event as the argument) ends only this session', async () => {
  await openAs(7, 'dev');
  answer = path => path === '/api/workspace/logout' && json(200, { loggedOut: true });
  await session.logoutWorkspace({ type: 'click' });
  const logout = calls.find(call => call.url.endsWith('/api/workspace/logout'));
  expect(JSON.parse(logout.options.body)).toEqual({});
});

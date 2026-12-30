// An expired login reloads the page to sign in (once a minute; otherwise it pauses); a sign-out or another account locks it.
const json = (status, body, extra = {}) => ({ ok: status >= 200 && status < 300, status, type: 'basic', json: async () => body,
  clone() { return this; }, ...extra });

let mod;
let calls;
let answer;
const realLocation = window.location;
afterAll(() => { window.location = realLocation; });
beforeEach(() => {
  jest.resetModules();
  localStorage.clear(); sessionStorage.clear();
  calls = [];
  answer = () => json(200, { userId: 7 });
  window.fetch = jest.fn(async (url, options = {}) => { calls.push({ url, options }); return answer(url, options); });
  delete window.location;
  window.location = { ...realLocation, reload: jest.fn() };
  mod = require('./workspaceFetch');
  mod.setWorkspaceIdentity(7, 'shibboleth', '/Shibboleth.sso/Logout');
});

test('"login required" goes to sign in by reloading, without locking or clearing the page', async () => {
  answer = () => json(401, { code: 'WORKSPACE_LOGIN_REQUIRED' });
  await mod.workspaceFetch('/api/avdata/7');
  expect(window.location.reload).toHaveBeenCalledTimes(1);
  expect(mod.getWorkspaceIdentity()).toMatchObject({ loginExpired: true, locked: false });
  expect(calls[0].options.redirect).toBe('manual');
});

test('when the login ends, the page goes to sign in by itself, with no click', async () => {
  jest.useFakeTimers();
  try {
    mod.watchLoginEnd(Date.now() + 5000);
    answer = () => json(401, { code: 'WORKSPACE_LOGIN_REQUIRED' });
    jest.advanceTimersByTime(4000);
    expect(calls).toHaveLength(0);
    jest.advanceTimersByTime(2500);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(calls.map(c => c.url)).toEqual(['/api/workspace/session']);
    jest.useRealTimers();
    for (let i = 0; i < 20 && !window.location.reload.mock.calls.length; i++) await new Promise(r => setTimeout(r, 5));
    expect(window.location.reload).toHaveBeenCalledTimes(1);
  } finally { jest.useRealTimers(); }
});

test('going to sign in happens at most once a minute, so a sign-in that does not take cannot loop', async () => {
  answer = () => json(401, { code: 'WORKSPACE_LOGIN_REQUIRED' });
  await mod.workspaceFetch('/api/avdata/7');
  await mod.workspaceFetch('/api/avdata/7');
  expect(window.location.reload).toHaveBeenCalledTimes(1);
  expect(mod.goToSignIn(Date.now() + 61000)).toBe(true);
  expect(window.location.reload).toHaveBeenCalledTimes(2);
});

test('a redirect to the university login counts as an expired login', async () => {
  answer = () => json(0, {}, { ok: false, type: 'opaqueredirect' });
  await expect(mod.workspaceFetch('/api/avdata/7')).rejects.toMatchObject({ code: 'LOGIN_EXPIRED' });
  expect(mod.getWorkspaceIdentity()).toMatchObject({ loginExpired: true, locked: false });
});

test('the same person signing in again resumes the page; a different person locks it', async () => {
  answer = () => json(401, { code: 'WORKSPACE_LOGIN_REQUIRED' });
  await mod.workspaceFetch('/api/avdata/7');
  const restored = jest.fn();
  window.addEventListener(mod.LOGIN_RESTORED_EVENT, restored);
  answer = () => json(200, { userId: 7 });
  expect(await mod.probeLogin()).toBe(true);
  expect(mod.getWorkspaceIdentity()).toMatchObject({ loginExpired: false, locked: false });
  expect(restored).toHaveBeenCalledTimes(1);
  window.removeEventListener(mod.LOGIN_RESTORED_EVENT, restored);

  answer = () => json(401, { code: 'WORKSPACE_LOGIN_REQUIRED' });
  await mod.workspaceFetch('/api/avdata/7');
  answer = () => json(200, { userId: 8 });
  expect(await mod.probeLogin()).toBe(false);
  expect(mod.getWorkspaceIdentity().locked).toBe(true);
});

test('a session that was signed out still locks the page', async () => {
  answer = () => json(401, { code: 'WORKSPACE_LOGGED_OUT' });
  await mod.workspaceFetch('/api/avdata/7');
  expect(mod.getWorkspaceIdentity().locked).toBe(true);
});

test('while the login is expired the page is not hidden by the identity check', async () => {
  answer = () => json(401, { code: 'WORKSPACE_LOGIN_REQUIRED' });
  await mod.workspaceFetch('/api/avdata/7');
  mod.concealWorkspace();
  expect(mod.getWorkspaceIdentity().checking).toBe(false);
});

test('sign out everywhere sends { everywhere: true }; a plain log out (click event) does not', async () => {
  const { requestWorkspaceLogout } = require('./workspacePrivacy');
  answer = () => json(200, { loggedOut: true });
  await requestWorkspaceLogout('/api/workspace/logout', 7, true);
  expect(JSON.parse(calls[0].options.body)).toEqual({ everywhere: true });
  await requestWorkspaceLogout('/api/workspace/logout', 7);
  expect(JSON.parse(calls[1].options.body)).toEqual({});
  expect(mod.signInAgainUrl('shibboleth')).toBe('/signed-in.html');
  expect(mod.signInAgainUrl('dev')).toBe('http://localhost:3003/');
});

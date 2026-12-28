import { confirmLogout, signInAgainUrl } from './WorkspaceSessionBoundary';

const vaultWith = n => ({ count: jest.fn().mockResolvedValue(n) });

test('logging out with unsaved recordings asks first, because they would be deleted from this computer', async () => {
  const confirm = jest.fn().mockReturnValue(false);
  expect(await confirmLogout({ userId: 7 }, false, { vault: vaultWith(2), confirm })).toBe(false);
  expect(confirm.mock.calls[0][0]).toMatch(/2 recordings are not saved/);
  confirm.mockReturnValue(true);
  expect(await confirmLogout({ userId: 7 }, false, { vault: vaultWith(1), confirm })).toBe(true);
});

test('with nothing unsaved a plain log out needs no question; sign out everywhere always confirms', async () => {
  const confirm = jest.fn().mockReturnValue(true);
  expect(await confirmLogout({ userId: 7 }, false, { vault: vaultWith(0), confirm })).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  expect(await confirmLogout({ userId: 7 }, true, { vault: vaultWith(0), confirm })).toBe(true);
  expect(confirm.mock.calls[0][0]).toMatch(/Sign out everywhere/);
});

test('"Sign in again" opens a page of this site (the university login runs on the way)', () => {
  expect(signInAgainUrl('shibboleth', 'https://ecs.example.edu/')).toBe('https://ecs.example.edu/signed-in.html');
  expect(signInAgainUrl('dev', 'http://localhost:3000')).toBe('http://localhost:3000/');
  // Locally the sign-in is the landing page on port 3003.
  expect(signInAgainUrl('dev')).toBe('http://localhost:3003/');
});

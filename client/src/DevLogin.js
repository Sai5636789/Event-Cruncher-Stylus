import React, { useState } from 'react';

// Local development only: the server refuses this endpoint unless it runs in dev mode. Production signs in through
// the university (Shibboleth), so this form never appears there.
export default function DevLogin({ message, onSignedIn }) {
  const [username, setUsername] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/dev/login', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not sign in.');
      onSignedIn();
    } catch (reason) { setError(reason.message); setBusy(false); }
  }
  return <main className="ecs-workspace-logout-card">
    <h1>Sign in</h1>
    <p>{message || 'Development sign-in. Use the same name on any browser or device to reach the same drafts.'}</p>
    <form onSubmit={submit}>
      <label>Username{' '}
        <input value={username} onChange={event => setUsername(event.target.value)} autoFocus autoComplete="username" maxLength={64} required />
      </label>{' '}
      <button type="submit" disabled={busy || !username.trim()}>Sign in</button>
    </form>
    {error && <p role="alert">{error}</p>}
  </main>;
}

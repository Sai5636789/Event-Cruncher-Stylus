const workspacePath = '/levels/cosmos';
export const whatWorkspacePath = workspacePath + '?face=what';

// The fragment stays in the browser until the student explicitly imports it.
export function transferToken(hash) {
  const value = new URLSearchParams(hash.slice(1)).get('speech-acts');
  return /^[a-f0-9]{64}$/.test(value || '') ? value : null;
}

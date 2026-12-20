import { getWorkspaceSession, updateWorkspaceData, subscribeWorkspace } from './workspaceSession';
const normalize = text => text.toLocaleLowerCase('de').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss');
export function loadSavedSentences() { return getWorkspaceSession().data?.savedSentences || []; }

export function saveSentence(text, assignment = '') {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Build a sentence before saving.');
  const saved = loadSavedSentences();
  const existing = saved.find(item => item.text.toLocaleLowerCase('de') === trimmed.toLocaleLowerCase('de'));
  if (existing) return { duplicate: true, sentence: existing };
  const sentence = { id: `sentence_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    text: trimmed, assignment, savedAt: new Date().toISOString() };
  updateWorkspaceData({ savedSentences: [sentence, ...saved] });
  return { duplicate: false, sentence };
}

export function searchSentences(sentences, query) {
  const words = normalize(query).trim().split(/\s+/).filter(Boolean);
  return sentences.filter(item => words.every(word => normalize(`${item.text} ${item.assignment || ''}`).includes(word)));
}

export function appendSentences(bank, sentences) {
  const existing = new Set(bank.split('\n').map(line => line.trim()).filter(Boolean));
  const additions = [];
  for (const sentence of sentences) {
    const text = sentence.text.trim();
    if (text && !existing.has(text)) { additions.push(text); existing.add(text); }
  }
  return { text: additions.length ? bank + (bank && !bank.endsWith('\n') ? '\n' : '') + additions.join('\n') : bank,
    addedCount: additions.length };
}

export function subscribeSavedSentences(callback) {
  let previous = loadSavedSentences();
  return subscribeWorkspace(() => {
    const current = loadSavedSentences();
    if (current !== previous) { previous = current; callback(); }
  });
}

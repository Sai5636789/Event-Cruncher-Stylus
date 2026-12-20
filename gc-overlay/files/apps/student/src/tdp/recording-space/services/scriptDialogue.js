// A speaker starts a turn; subsequent lines belong to that speaker.
export function parseScript(text, previous = []) {
  const turns = [];
  for (const line of text.split('\n')) {
    const match = line.match(/^([^:\n]+):\s*(.*)$/);
    if (match) {
      turns.push({ speaker: match[1].trim(), text: match[2] });
    } else if (turns.length) {
      turns[turns.length - 1].text += '\n' + line;
    } else if (line.trim()) {
      throw new Error('Start each speaker turn with a name and colon, for example Anna: Guten Morgen!');
    }
  }
  const used = new Set();
  return turns.map((turn, index) => {
    turn.text = turn.text.trim();
    if (!turn.speaker || !turn.text) throw new Error('Each speaker turn needs a name and dialogue.');
    const match = previous.find(act => !used.has(act.id) && act.speaker === turn.speaker && act.text === turn.text)
      || (previous[index] && !used.has(previous[index].id) ? previous[index] : null);
    if (match) used.add(match.id);
    return { ...turn, id: match ? match.id : `act_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 8)}`,
      category: match ? match.category : 'Dialogue' };
  });
}

export function formatScript(acts) {
  return acts.map(act => `${act.speaker}: ${act.text}`).join('\n\n');
}

import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import DeckEditor, { changesOf, slideTarget } from './DeckEditor';
import { shownVersions } from './VersionList';
import { describeEntry, versionSummary, who } from './changeLog';
import { skitLogSection, worksheetReport } from '../review/reportBuilders';

const script = {
  title: 'Neu in Gainesville',
  cast: [{ id: 'h', name: 'Hans' }, { id: 'a', name: 'Alice' }, { id: 'f', name: 'Florian' }],
  scenes: [{ id: 's1', title: 'Auf der Terrasse', narration: 'Hans sitzt auf der Terrasse.', background: 'a sunny terrace', pose: 'sitting', onStage: ['h', 'a', 'f'], entering: ['a'],
    lines: [
      { id: 'l1', speakerId: 'h', text: 'Hallo! Was machst du heute?', stageDirection: 'winkt', thoughtWords: 'Heute?', thoughtPicture: '', reactions: [{ speakerId: 'a', icon: 'question' }] },
      { id: 'l2', speakerId: 'a', text: 'Ich habe Bratwurst gegessen.', stageDirection: '', thoughtWords: '', thoughtPicture: '', reactions: [] },
    ] }],
};
const slides = [{ key: 'title', kind: 'title', picture: 'p0' }, { key: 'narr_s1', kind: 'narration', picture: 'p1' }, { key: 'l1', kind: 'line', picture: 'p2' }, { key: 'l2', kind: 'line', picture: 'p3' }];
const state = (overrides = {}) => ({ project: { id: 'proj', version: 3, reviewedVersion: 3 }, script, build: { total: 4, ready: 4, done: true, pptx: 'deck3', images: { configured: true, pending: 0, failed: 0 }, slides }, ...overrides });
const versions = { current: 3, approved: 3, versions: [
  { version: 3, editorId: 7, editedAt: '2026-12-30T10:00:00Z', title: 'Neu in Gainesville', actions: { edit: 2 }, pptx: 'deck3', approved: true },
  { version: 2, editorId: 7, editedAt: '2026-12-30T09:00:00Z', title: 'Neu in Gainesville', actions: { approve: 1 }, pptx: null, approved: true },
  { version: 1, editorId: 7, editedAt: '2026-12-30T08:00:00Z', title: 'Neu in Gainesville', actions: { spin: 1 }, pptx: 'deck1', approved: false },
], you: 7 };
const log = { you: 7, entries: [
  { id: 3, version: 3, editorId: 7, action: 'edit', slide: 'Slide 3 · Hans', field: 'text', before: 'Hallo!', after: 'Hallo du!', note: 'freundlicher', at: '2026-12-30T10:00:00Z' },
  { id: 2, version: 2, editorId: 7, action: 'approve', at: '2026-12-30T09:00:00Z' },
  { id: 1, version: 1, editorId: 9, action: 'spin', after: 'Neu in Gainesville', at: '2026-12-30T08:00:00Z' },
] };
function setup({ save = async () => state({ project: { id: 'proj', version: 4, reviewedVersion: 4 } }), building = false } = {}) {
  const api = jest.fn(async (path, body) => {
    if (path.endsWith('/versions')) return versions;
    if (path.endsWith('/log')) return log;
    if (path.includes('/slides/') || path.endsWith('/revert') || path.endsWith('/delete')) return save(path, body);
    throw new Error('unexpected ' + path);
  });
  const onState = jest.fn();
  render(<DeckEditor state={state()} api={api} assetUrl={id => `/asset/${id}`} onState={onState} building={building} failed={false} onContinue={() => {}} />);
  return { api, onState };
}
const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next slide' }));

test('only the fields that really changed are sent; spaces and the order of ticked boxes do not count', () => {
  const target = slideTarget(script, 'l1');
  const start = { text: 'Hallo!', onStage: ['h', 'a'], entering: [], reactions: { a: 'question' }, pose: 'sitting' };
  expect(changesOf(script, start, { ...start, text: ' Hallo! ' })).toEqual({});
  expect(changesOf(script, start, { ...start, onStage: ['a', 'h'] })).toEqual({});
  expect(changesOf(script, start, { ...start, onStage: ['f', 'a', 'h'] })).toEqual({ onStage: ['h', 'a', 'f'] });
  expect(changesOf(script, start, { ...start, reactions: { a: '', f: 'laugh' } })).toEqual({ reactions: [{ speakerId: 'f', icon: 'laugh' }] });
  expect(changesOf(script, start, { ...start, reactions: { a: 'question', f: '' } })).toEqual({});
  expect(changesOf(script, start, { ...start, pose: 'standing', text: 'Hallo du!' })).toEqual({ pose: 'standing', text: 'Hallo du!' });
  expect(target.kind).toBe('line');
  expect(slideTarget(script, 'narr_s1').kind).toBe('narration');
  expect(slideTarget(script, 'title').kind).toBe('title');
  expect(slideTarget(script, 'gone')).toBeNull();
});

test('the form follows the slide shown: title, narration with the scene, then a line with its reactions', async () => {
  setup();
  expect(screen.getByRole('heading', { name: 'Slide 1 · title' })).toBeInTheDocument();
  expect(screen.getByLabelText('Title')).toHaveValue('Neu in Gainesville');
  next();
  expect(screen.getByRole('heading', { name: 'Slide 2 · narration' })).toBeInTheDocument();
  expect(screen.getByLabelText(/Narration/)).toHaveValue('Hans sitzt auf der Terrasse.');
  expect(screen.queryByLabelText('Spoken text')).not.toBeInTheDocument();
  next();
  expect(screen.getByRole('heading', { name: 'Slide 3 · Hans' })).toBeInTheDocument();
  expect(screen.getByLabelText('Spoken text')).toHaveValue('Hallo! Was machst du heute?');
  const reactions = within(screen.getByRole('group', { name: 'Reactions' }));
  expect(reactions.getByLabelText('Alice')).toHaveValue('question');
  expect(reactions.getByLabelText('Florian')).toHaveValue('');
  expect(reactions.queryByLabelText('Hans')).not.toBeInTheDocument();      // the speaker cannot react to their own line
  // Speakers and those who react stay on stage; Florian only watches and can leave.
  const stage = within(screen.getByRole('group', { name: 'On stage' }));
  expect(stage.getByLabelText('Hans')).toBeDisabled();
  expect(stage.getByLabelText('Alice')).toBeDisabled();
  expect(stage.getByLabelText('Florian')).toBeEnabled();
  expect(await screen.findByText(/v3/, { selector: 'strong' })).toBeInTheDocument();
});

test('saving sends only the changes with the reason, and the player waits on the slide until then', async () => {
  const { api, onState } = setup();
  next(); next();
  const save = screen.getByRole('button', { name: 'Save changes' });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Spoken text'), { target: { value: 'Hallo! Was machst du morgen?' } });
  fireEvent.change(within(screen.getByRole('group', { name: 'Reactions' })).getByLabelText('Florian'), { target: { value: 'laugh' } });
  fireEvent.change(screen.getByLabelText(/Why did you change it/), { target: { value: 'morgen passt besser' } });
  expect(save).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Next slide' })).toBeDisabled();
  expect(screen.getByText(/save or undo the changes on this slide first/)).toBeInTheDocument();
  fireEvent.click(save);
  await waitFor(() => expect(onState).toHaveBeenCalled());
  expect(api).toHaveBeenCalledWith('/projects/proj/slides/l1', { version: 3, note: 'morgen passt besser',
    changes: { text: 'Hallo! Was machst du morgen?', reactions: [{ speakerId: 'a', icon: 'question' }, { speakerId: 'f', icon: 'laugh' }] } });
});

test('background and sitting or standing change this slide only, unless Apply to all slides is ticked', async () => {
  const { api } = setup();
  next(); next();
  expect(screen.getByText(/Only this slide changes/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Sitting or standing'), { target: { value: 'standing' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/projects/proj/slides/l1', { version: 3, note: '', changes: { pose: 'standing' } }));
});

test('Apply to all slides sends applyToAll, and with nothing changed it puts this slide\'s look on every slide', async () => {
  const { api } = setup();
  next(); next();
  const all = screen.getByRole('checkbox', { name: 'Apply to all slides' });
  fireEvent.click(all);
  expect(screen.getByText(/go on every slide of the skit/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/projects/proj/slides/l1', { version: 3, note: '', applyToAll: true, changes: { background: 'a sunny terrace', pose: 'sitting' } }));
});

test('a slide with its own look starts from it', () => {
  const own = { ...script, scenes: [{ ...script.scenes[0], slideLooks: { l1: { pose: 'standing', background: 'a rainy terrace' } } }] };
  render(<DeckEditor state={state({ script: own })} api={jest.fn(async () => ({ entries: [], you: 7, versions: [] }))} assetUrl={id => id} onState={() => {}} building={false} failed={false} onContinue={() => {}} />);
  next(); next();
  expect(screen.getByLabelText('Sitting or standing')).toHaveValue('standing');
  expect(screen.getByLabelText(/Background/)).toHaveValue('a rainy terrace');
});

test('a refused save shows why and keeps what the student typed; Undo puts the slide back', async () => {
  setup({ save: async () => { throw new Error('Hans speaks in this scene, so they stay on stage.'); } });
  next();
  fireEvent.change(screen.getByLabelText(/Background/), { target: { value: 'a rainy terrace' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Hans speaks in this scene');
  expect(screen.getByLabelText(/Background/)).toHaveValue('a rainy terrace');
  fireEvent.click(screen.getByRole('button', { name: 'Undo changes' }));
  expect(screen.getByLabelText(/Background/)).toHaveValue('a sunny terrace');
  expect(screen.getByRole('button', { name: 'Next slide' })).toBeEnabled();
});

test('walk-ins can only be chosen among those on stage', () => {
  setup();
  next();
  const stage = within(screen.getByRole('group', { name: 'On stage' }));
  expect(within(screen.getByRole('group', { name: 'Walks in' })).getByLabelText('Florian')).toBeInTheDocument();
  fireEvent.click(stage.getByLabelText('Florian'));
  expect(within(screen.getByRole('group', { name: 'Walks in' })).queryByLabelText('Florian')).not.toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Walks in' })).getByLabelText('Alice')).toBeChecked();
});

test('the versions list their PowerPoints; going to a version asks first and then says which version is in use', async () => {
  const confirm = jest.spyOn(window, 'confirm');
  const { api, onState } = setup();
  await screen.findByText(/2 slide changes/);
  const items = within(screen.getByRole('list', { name: 'Versions' })).getAllByRole('listitem');
  expect(items.map(li => /· approved ·/.test(li.textContent) ? 'approved' : 'draft')).toEqual(['approved', 'approved', 'draft']);
  expect(items[0]).toHaveTextContent('You');
  expect(screen.getAllByRole('link', { name: 'PowerPoint' }).map(a => a.getAttribute('href'))).toEqual(['/asset/deck3', '/asset/deck1']);
  const go = screen.getAllByRole('button', { name: 'Go to this version' });
  expect(go).toHaveLength(2);                              // not for the version in use
  confirm.mockReturnValueOnce(false);
  fireEvent.click(go[1]);
  expect(api).not.toHaveBeenCalledWith('/projects/proj/revert', expect.anything());
  confirm.mockReturnValueOnce(true);
  fireEvent.click(go[1]);
  // Version 1 was never approved, so it comes back as a draft.
  expect(await screen.findByText('You are now using version 1. It is a draft: approve it to make its PowerPoint.')).toBeInTheDocument();
  expect(api).toHaveBeenCalledWith('/projects/proj/revert', { version: 3, to: 1 });
  expect(onState).toHaveBeenCalled();
  confirm.mockRestore();
});

test('a refused step is shown right in the version list, where the student clicked', async () => {
  jest.spyOn(window, 'confirm').mockReturnValue(true);
  setup({ save: async () => { throw new Error('That version is no longer saved.'); } });
  fireEvent.click((await screen.findAllByRole('button', { name: 'Go to this version' }))[0]);
  expect(await screen.findByRole('alert')).toHaveTextContent('That version is no longer saved.');
  window.confirm.mockRestore();
});

test('deleting a version asks first, cannot be offered for the version in use, and refreshes the list', async () => {
  const confirm = jest.spyOn(window, 'confirm');
  const { api, onState } = setup();
  const del = await screen.findAllByRole('button', { name: 'Delete this version' });
  expect(del).toHaveLength(2);
  confirm.mockReturnValueOnce(false);
  fireEvent.click(del[0]);
  expect(api).not.toHaveBeenCalledWith('/projects/proj/versions/2/delete', expect.anything());
  confirm.mockReturnValueOnce(true);
  fireEvent.click(del[0]);
  expect(await screen.findByText('Version 2 was deleted.')).toBeInTheDocument();
  expect(api).toHaveBeenCalledWith('/projects/proj/versions/2/delete', { version: 3 });
  expect(onState).toHaveBeenCalled();
  expect(api.mock.calls.filter(([path]) => path.endsWith('/versions')).length).toBeGreaterThanOrEqual(2);
  confirm.mockRestore();
});

test('the change log shows who did what, newest first, with the reason', async () => {
  setup();
  const logItems = within(await screen.findByRole('list', { name: 'Change log' })).getAllByRole('listitem');
  expect(logItems.map(li => li.textContent)).toEqual([
    expect.stringMatching(/You · v3.*Slide 3 · Hans: spoken text “Hallo!” → “Hallo du!” — freundlicher/),
    expect.stringMatching(/You · v2.*Approved the skit/),
    expect.stringMatching(/Workspace 9 · v1.*New draft from Spin: “Neu in Gainesville”/),
  ]);
  expect(screen.getByRole('button', { name: 'Download the change log' })).toBeInTheDocument();
});

test('log wording, version summaries and the report section (with the student text escaped)', () => {
  expect(describeEntry({ action: 'revert', before: 'version 4', after: 'version 1' })).toBe('Went to version 1 (from version 4)');
  expect(describeEntry({ action: 'delete', before: 'version 2', after: 'Neu in Gainesville' })).toBe('Deleted version 2 (“Neu in Gainesville”)');
  expect(describeEntry({ action: 'script', slide: 'Slide 4 · Alice', field: 'comment', before: '(empty)', after: 'Brezel' })).toBe('Slide 4 · Alice (Review draft): comment “(empty)” → “Brezel”');
  expect(describeEntry({ action: 'edit', slide: 'Slide 2 · narration', field: 'onStage', before: 'Hans, Alice', after: 'Hans' })).toBe('Slide 2 · narration: on stage “Hans, Alice” → “Hans”');
  expect(versionSummary({ edit: 1, approve: 1 })).toBe('1 slide change');   // approval is shown next to the version number
  expect(versionSummary({ script: 3 })).toBe('3 changes in Review draft');
  expect(versionSummary({})).toBe('saved');
  expect(who({ editorId: 7 }, 7)).toBe('You');
  expect(who({ editorId: 8 }, 7)).toBe('Workspace 8');
  const html = skitLogSection({ entries: [{ ...log.entries[0], after: '<script>alert(1)</script>', note: '<b>x</b>' }, log.entries[2]] });
  expect(html).toContain('Workspace 7: 1 change · Workspace 9: 1 change');
  expect(html).not.toContain('<script>'); expect(html).toContain('&lt;script&gt;');
  expect(html).not.toContain('<b>x</b>');
  expect(skitLogSection({ entries: [] })).toBe('');
  const report = worksheetReport({ assignment: { name: 'A' }, counts: { done: 0, partial: 0, missing: 0, wrong: 0, links: 0, mass: 0, knocks: 0 }, items: [] }, [], new Date('2026-12-30T00:00:00Z'), log);
  expect(report).toContain('<h2>Skit changes</h2>');
  expect(worksheetReport({ assignment: { name: 'A' }, counts: { done: 0, partial: 0, missing: 0, wrong: 0, links: 0, mass: 0, knocks: 0 }, items: [] }, [], new Date())).not.toContain('Skit changes');
});

test('every slide has its own walk-in: a later line starts with nobody ticked, and the save is sent for that slide', async () => {
  const { api } = setup({ save: async () => state() });
  next(); next(); next();   // slide 4, the second line: it has no walk-in of its own yet
  const walks = within(screen.getByRole('group', { name: 'Walks in' }));
  expect(walks.getByLabelText('Alice')).not.toBeChecked();
  fireEvent.click(walks.getByLabelText('Hans'));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/projects/proj/slides/l2', { version: 3, note: '', changes: { entering: ['h'] } }));
  // The save stays on version 3, so the versions and the log are loaded again by the editor itself.
  await waitFor(() => expect(api.mock.calls.filter(([path]) => path.endsWith('/log')).length).toBe(2));
});

test('the Versions list shows the newest three (and the one in use); Show all opens the rest', () => {
  const list = [9, 8, 7, 6, 5, 4].map(version => ({ version }));
  expect(shownVersions(list, 9, false).map(v => v.version)).toEqual([9, 8, 7]);
  expect(shownVersions(list, 4, false).map(v => v.version)).toEqual([9, 8, 7, 4]);
  expect(shownVersions(list, 9, true)).toHaveLength(6);
});

test('a long Versions list can be opened and closed again', async () => {
  const many = { ...versions, versions: [6, 5, 4, 3, 2, 1].map(version => ({ ...versions.versions[0], version, pptx: null })) };
  const api = jest.fn(async path => (path.endsWith('/versions') ? many : log));
  render(<DeckEditor state={state()} api={api} assetUrl={id => `/asset/${id}`} onState={() => {}} building={false} failed={false} onContinue={() => {}} />);
  const list = await screen.findByRole('list', { name: 'Versions' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(4);   // v6, v5, v4 and v3, the one in use
  fireEvent.click(screen.getByRole('button', { name: 'Show all 6 versions' }));
  expect(within(list).getAllByRole('listitem')).toHaveLength(6);
  fireEvent.click(screen.getByRole('button', { name: 'Show fewer versions' }));
  expect(within(list).getAllByRole('listitem')).toHaveLength(4);
});

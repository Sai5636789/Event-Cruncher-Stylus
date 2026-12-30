import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import VideoMaker, { progressText } from './VideoMaker';
import DeckEditor from './DeckEditor';

const project = { id: 'proj', version: 3, reviewedVersion: 3 };
const progress = (overrides = {}) => ({ video: null, slides: 4, done: 0, voicesToMake: 0, fromTakes: 1, lines: 2, failed: 0, ...overrides });
const status = (overrides = {}) => ({ version: 3, approved: true, slidesReady: true, recording: true, allRecorded: false, speech: true, recordings: { recorded: 1, outdated: 0, missing: 1, total: 2 }, mine: progress(), draft: progress({ voices: 'draft', fromTakes: 0 }), ...overrides });

test('progress wording: draft voices first, then the slides, then the join', () => {
  expect(progressText(progress({ voicesToMake: 1 }))).toBe('Making a draft voice for lines without a recording… (0 of 4 slides ready)');
  expect(progressText(progress({ voicesToMake: 3, done: 1 }))).toMatch(/3 draft voices/);
  expect(progressText(progress({ done: 2 }))).toBe('Making the video: 2 of 4 slides ready…');
  expect(progressText(progress({ done: 4 }))).toBe('Joining the slides into one video…');
});

test('Create MP4 with my recordings keeps asking until the video is ready, then shows the player and Download', async () => {
  let made = false;
  const steps = [progress({ done: 2 }), progress({ done: 4 }), progress({ done: 4, video: 'vid1' })];
  const api = jest.fn(async (path, body) => {
    if (body === undefined) return made ? status({ mine: progress({ done: 4, video: 'vid1' }) }) : status();
    const step = steps.shift(); if (step.video) made = true; return step;
  });
  const onMade = jest.fn();
  render(<VideoMaker project={project} api={api} assetUrl={id => `/asset/${id}?tab=t`} slidesDone onMade={onMade} />);
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  expect(await screen.findByRole('radio', { name: /Your recordings \(1 line will use the draft voice\)/ })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Create MP4' }));
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/^1 line has no up-to-date recording and will use the draft voice/));
  confirm.mockRestore();
  expect(await screen.findByText('Your video is ready.')).toBeInTheDocument();
  expect(api.mock.calls.filter(([, body]) => body).map(([, body]) => body)).toEqual([{ version: 3, voices: 'mine' }, { version: 3, voices: 'mine' }, { version: 3, voices: 'mine' }]);
  expect(screen.getByRole('link', { name: 'Download the MP4' })).toHaveAttribute('href', '/asset/vid1?tab=t');
  expect(screen.getByLabelText('Your skit video')).toHaveAttribute('src', '/asset/vid1?tab=t&preview=1');
  expect(screen.queryByRole('button', { name: 'Create MP4' })).not.toBeInTheDocument();
  expect(onMade).toHaveBeenCalled();
});

test('Stop ends the steps and says the slides made so far are kept', async () => {
  const api = jest.fn(async (path, body, method, signal) => {
    if (body === undefined) return status();
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  });
  render(<VideoMaker project={project} api={api} assetUrl={id => `/asset/${id}`} slidesDone />);
  fireEvent.click(await screen.findByRole('radio', { name: /Draft voices \(preview\)/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Create MP4' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
  expect(await screen.findByText(/Stopped. The slides made so far are kept/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Create MP4' })).toBeEnabled();
});

test('with recording off only the draft voices are offered; a refusal is shown; nothing before the PowerPoint is finished', async () => {
  const api = jest.fn(async (path, body) => {
    if (body === undefined) return status({ recording: false });
    throw new Error('Your instructor has turned off the MP4 video for this course.');
  });
  render(<VideoMaker project={project} api={api} assetUrl={id => `/asset/${id}`} slidesDone />);
  expect(await screen.findByRole('radio', { name: 'Draft voices' })).toBeChecked();
  expect(screen.queryByRole('radio', { name: /Your recordings/ })).not.toBeInTheDocument();
  expect(screen.queryByText(/Record your lines/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Create MP4' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/turned off the MP4 video/);
  expect(api).toHaveBeenLastCalledWith('/projects/proj/video');
});

test('before the PowerPoint is finished, Create MP4 waits', async () => {
  render(<VideoMaker project={project} api={jest.fn(async () => status({ slidesReady: false }))} assetUrl={id => id} slidesDone={false} />);
  expect(await screen.findByText(/PowerPoint: the video can be made when the PowerPoint is finished/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Create MP4' })).toBeDisabled();
});

test('the PowerPoint window shows the video only when the course has MP4 on, and the versions link their videos', async () => {
  const script = { title: 'T', cast: [{ id: 'h', name: 'Hans' }], scenes: [{ id: 's1', title: 'S', narration: '', onStage: ['h'], entering: [], lines: [{ id: 'l1', speakerId: 'h', text: 'Hallo', stageDirection: '', thoughtWords: '', thoughtPicture: '', reactions: [] }] }] };
  const build = { total: 2, ready: 2, done: true, pptx: 'deck3', images: { configured: true, pending: 0, failed: 0 }, slides: [{ key: 'title', kind: 'title', picture: 'p0' }, { key: 'l1', kind: 'line', picture: 'p1' }] };
  const api = jest.fn(async path => {
    if (path.endsWith('/versions')) return { current: 3, approved: 3, you: 7, outputs: { pptx: true, mp4: true }, versions: [{ version: 3, editorId: 7, editedAt: '2026-12-30T10:00:00Z', actions: {}, pptx: 'deck3', approved: true, videos: [{ voices: 'mine', id: 'vm' }, { voices: 'draft', id: 'vd' }] }] };
    if (path.endsWith('/log')) return { you: 7, entries: [] };
    if (path.endsWith('/video')) return status();
    throw new Error('unexpected ' + path);
  });
  const props = { api, assetUrl: id => `/asset/${id}`, onState: () => {}, building: false, failed: false, onContinue: () => {} };
  const { unmount } = render(<DeckEditor state={{ project, script, build, outputs: { pptx: true, mp4: false } }} {...props} />);
  await screen.findByText(/No changes yet/);
  expect(screen.queryByText('MP4 video')).not.toBeInTheDocument();
  unmount();
  render(<DeckEditor state={{ project, script, build, outputs: { pptx: true, mp4: true } }} {...props} />);
  expect(await screen.findByRole('button', { name: 'Create MP4' })).toBeInTheDocument();
  const list = await screen.findByRole('list', { name: 'Versions' });
  await waitFor(() => expect(within(list).getByRole('link', { name: 'MP4 (your recordings)' })).toHaveAttribute('href', '/asset/vm'));
  expect(within(list).getByRole('link', { name: 'MP4 (draft voices)' })).toHaveAttribute('href', '/asset/vd');
});

test('the steps: PowerPoint, Record your lines (with its count and button), Create MP4; out-of-date recordings are pointed out', async () => {
  const onRecord = jest.fn();
  const { rerender } = render(<VideoMaker project={project} api={jest.fn(async () => status({ recordings: { recorded: 17, outdated: 3, missing: 0, total: 20 } }))} assetUrl={id => id} slidesDone onRecord={onRecord} recordKey={0} />);
  const steps = within(await screen.findByRole('list', { name: 'Steps to the video' })).getAllByRole('listitem');
  expect(steps.map(li => li.textContent)).toEqual(['✓ PowerPoint', 'Record your lines: 17 of 20 lines recorded Record your lines', 'Create MP4']);
  expect(screen.getByText('3 recordings are out of date: the words changed after recording. Record them again.')).toBeInTheDocument();
  fireEvent.click(within(steps[1]).getByRole('button', { name: 'Record your lines' }));
  expect(onRecord).toHaveBeenCalled();
  // Back from recording: the panel asks again, and every line now has an up-to-date recording.
  const api = jest.fn(async () => status({ recordings: { recorded: 20, outdated: 0, missing: 0, total: 20 } }));
  rerender(<VideoMaker project={project} api={api} assetUrl={id => id} slidesDone onRecord={onRecord} recordKey={1} />);
  expect(await screen.findByText('✓ Record your lines: 20 of 20 lines recorded')).toBeInTheDocument();
  expect(screen.queryByText(/out of date/)).not.toBeInTheDocument();
  expect(screen.getByRole('radio', { name: 'Your recordings' })).toBeChecked();
});

test('a warning before a video with missing recordings: Cancel makes nothing', async () => {
  const api = jest.fn(async () => status({ recordings: { recorded: 5, outdated: 0, missing: 15, total: 20 } }));
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  render(<VideoMaker project={project} api={api} assetUrl={id => id} slidesDone />);
  fireEvent.click(await screen.findByRole('button', { name: 'Create MP4' }));
  expect(confirm).toHaveBeenCalledWith('15 lines have no up-to-date recording and will use the draft voice. Make the video anyway?\n\nChoose Cancel to record them first.');
  expect(api.mock.calls.some(([, body]) => body)).toBe(false);
  confirm.mockRestore();
});

test('when the course asks for every line, the video with my recordings waits for them; the draft-voice preview stays open', async () => {
  render(<VideoMaker project={project} api={jest.fn(async () => status({ allRecorded: true, recordings: { recorded: 18, outdated: 1, missing: 1, total: 20 } }))} assetUrl={id => id} slidesDone />);
  expect(await screen.findByText(/asks for a recording of every line before the video: 2 lines still need one/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Create MP4' })).toBeDisabled();
  fireEvent.click(screen.getByRole('radio', { name: /Draft voices \(preview\)/ }));
  expect(screen.getByRole('button', { name: 'Create MP4' })).toBeEnabled();
  expect(screen.queryByText(/asks for a recording of every line/)).not.toBeInTheDocument();
});

test('many videos at once: the step waits its turn with its place shown, and waits for the shared voice service without failing', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  const busy = Object.assign(new Error('The server is making many slides and videos right now. You are number 3 in line; it carries on by itself.'), { busyDelay: 1, position: 3 });
  const answers = [busy, progress({ done: 3, voicesToMake: 1, voiceQueue: 5 }), progress({ done: 4, video: 'vid9' })];
  const api = jest.fn(async (path, body) => {
    if (body === undefined) return answers.length ? status() : status({ mine: progress({ done: 4, video: 'vid9' }) });
    const next = answers.shift(); if (next instanceof Error) throw next; return next;
  });
  render(<VideoMaker project={project} api={api} assetUrl={id => `/asset/${id}`} slidesDone />);
  fireEvent.click(await screen.findByRole('button', { name: 'Create MP4' }));
  expect(await screen.findByText(/You are number 3 in line/)).toBeInTheDocument();
  expect(await screen.findByText(/Waiting for the voice service: you are number 5 in line/, {}, { timeout: 3000 })).toBeInTheDocument();
  expect(await screen.findByText('Your video is ready.', {}, { timeout: 5000 })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  confirm.mockRestore();
});

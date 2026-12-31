import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import DraftBar from './DraftBar';
import { renameDraft, createDraft, openDraft } from './recordingTab';

jest.mock('./recordingTab', () => ({ createDraft: jest.fn(async () => ({ id: 'd3' })), openDraft: jest.fn(), renameDraft: jest.fn(async () => ({ renamed: true })) }));
jest.mock('./workspaceFetch', () => ({ workspaceFetch: async path => ({ ok: true, json: async () => (path === '/api/assignments'
  ? { assignments: [{ id: 'c1', name: 'German Skits', type: 2 }, { id: 'c2', name: 'MEM3510', type: 1 }], course: 'c1', otherCourses: [{ id: 'c2', name: 'MEM3510' }] } : { request: null }) }) }));
beforeEach(() => { createDraft.mockResolvedValue({ id: 'd3' }); renameDraft.mockResolvedValue({ renamed: true }); });

const course = { id: 'c1', name: 'German Skits' };
const drafts = [{ id: 'd1', title: 'Untitled draft 1', course }, { id: 'd2', title: 'Untitled draft 2', course }];
// The page's own top bar (as in Cosmos): logo on the left, the hamburger menu on the right.
function Page({ children }) {
  return <><header className="topbar"><a className="topbar-left" href="/start">logo</a><div className="topbar-right"><nav className="menu-dropdown" role="menu" aria-label="Page menu"><a className="menu-item" href="/start">Start</a></nav></div></header>{children}</>;
}

test('the draft name is plain text: double-click renames it, Enter saves and the name changes', async () => {
  render(<DraftBar drafts={drafts} current="d2" />);
  const name = await screen.findByRole('button', { name: /Draft: Untitled draft 2/ });
  expect(screen.queryByText('Draft')).not.toBeInTheDocument();
  fireEvent.doubleClick(name);
  const box = screen.getByRole('textbox', { name: 'Draft name' });
  expect(box).toHaveValue('Untitled draft 2');
  fireEvent.change(box, { target: { value: '  Mein Sketch ' } });
  fireEvent.submit(box);
  fireEvent.blur(box);
  await waitFor(() => expect(renameDraft).toHaveBeenCalledWith('d2', 'Mein Sketch'));
  expect(renameDraft).toHaveBeenCalledTimes(1);
  expect(await screen.findByRole('button', { name: /Draft: Mein Sketch/ })).toBeInTheDocument();
});

test('Esc cancels the rename, clicking away saves it, and Enter on the name starts it from the keyboard', async () => {
  render(<DraftBar drafts={drafts} current="d1" />);
  const name = await screen.findByRole('button', { name: /Draft: Untitled draft 1/ });
  fireEvent.keyDown(name, { key: 'Enter' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Draft name' }), { target: { value: 'Nein' } });
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Draft name' }), { key: 'Escape' });
  expect(renameDraft).not.toHaveBeenCalled();
  fireEvent.doubleClick(screen.getByRole('button', { name: /Draft: Untitled draft 1/ }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Draft name' }), { target: { value: 'Ja' } });
  fireEvent.blur(screen.getByRole('textbox', { name: 'Draft name' }));
  await waitFor(() => expect(renameDraft).toHaveBeenCalledWith('d1', 'Ja'));
});

test('▾ lists the drafts and opens the one clicked; ＋ starts a new draft', async () => {
  render(<DraftBar drafts={drafts} current="d1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Switch draft' }));
  const list = screen.getByRole('menu', { name: 'Your drafts' });
  fireEvent.click(within(list).getByRole('menuitem', { name: 'Untitled draft 2' }));
  expect(openDraft).toHaveBeenCalledWith('d2');
  expect(screen.queryByRole('menu', { name: 'Your drafts' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'New draft' }));
  await waitFor(() => expect(createDraft).toHaveBeenCalled());
});

test('with the page top bar: the course name sits beside the logo, Change course is in the menu, and the output type is never shown', async () => {
  render(<Page><DraftBar drafts={drafts} current="d1" /></Page>);
  const bar = screen.getByRole('banner');
  expect(await within(bar).findByText('German Skits')).toBeInTheDocument();
  const menu = screen.getByRole('menu', { name: 'Page menu' });
  expect(within(menu).getByRole('menuitem', { name: 'Change course' })).toBeInTheDocument();
  const drafts_ = screen.getByRole('region', { name: 'Your drafts and course' });
  expect(within(drafts_).queryByText(/German Skits|Course:/)).not.toBeInTheDocument();
  expect(within(drafts_).queryByRole('button', { name: 'Change course' })).not.toBeInTheDocument();
  expect(screen.queryByText(/PowerPoint|Narrative/)).not.toBeInTheDocument();
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Change course' }));
  expect(screen.getByLabelText(/Move to/)).toBeInTheDocument();
});

test('without a top bar the course name and Change course stay in the draft bar', async () => {
  render(<DraftBar drafts={drafts} current="d1" />);
  expect(await screen.findByText('German Skits')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Change course' })).toBeInTheDocument();
});

import { render, screen, fireEvent } from '@testing-library/react';
import SkitPlayer from './SkitPlayer';

const build = (overrides = {}) => ({
  total: 3, ready: 1, done: false, pptx: null,
  images: { configured: false, pending: 0, failed: 0 },
  slides: [
    { key: 'title', kind: 'title', picture: 'p1' },
    { key: 'narr', kind: 'narration', picture: null },
    { key: 'line_1', kind: 'line', picture: null },
  ],
  ...overrides,
});

test('shows the slides that are ready while the rest are still being made', () => {
  render(<SkitPlayer build={build()} assetUrl={id => `/asset/${id}`} building onContinue={() => {}} />);
  expect(screen.getByRole('img', { name: 'Slide 1 of 3' })).toHaveAttribute('src', '/asset/p1');
  expect(screen.getByText(/Making the slides: 1 of 3 ready/)).toBeInTheDocument();
  expect(screen.getByText(/drawn stand-ins until the image service is set up/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next slide' }));
  expect(screen.getByText('Making slide 2…')).toBeInTheDocument();
  expect(screen.queryByText('Download PowerPoint')).not.toBeInTheDocument();
});

test('offers the PowerPoint once it is finished, and no MP4', () => {
  const onContinue = jest.fn();
  const done = build({ ready: 3, done: true, pptx: 'deck', images: { configured: true, pending: 0, failed: 1 }, slides: build().slides.map(s => ({ ...s, picture: 'p-' + s.key })) });
  render(<SkitPlayer build={done} assetUrl={id => `/asset/${id}`} building={false} failed onContinue={onContinue} />);
  expect(screen.getByText('The PowerPoint is ready.', { exact: false })).toBeInTheDocument();
  expect(screen.getByText('Download PowerPoint')).toHaveAttribute('href', '/asset/deck');
  expect(screen.queryByText(/MP4/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try the failed pictures again' }));
  expect(onContinue).toHaveBeenCalledWith(true);
});

test('tells the editor which slide is shown, and holds still while that slide has unsaved changes', () => {
  const onShow = jest.fn();
  const ready = build({ ready: 3, slides: build().slides.map(s => ({ ...s, picture: 'p-' + s.key })) });
  const { rerender } = render(<SkitPlayer build={ready} assetUrl={id => `/asset/${id}`} building={false} onContinue={() => {}} onShow={onShow} />);
  expect(onShow).toHaveBeenLastCalledWith(0);
  fireEvent.click(screen.getByRole('button', { name: 'Next slide' }));
  expect(onShow).toHaveBeenLastCalledWith(1);
  rerender(<SkitPlayer build={ready} assetUrl={id => `/asset/${id}`} building={false} onContinue={() => {}} onShow={onShow} locked="save first" />);
  expect(screen.getByRole('button', { name: 'Next slide' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Previous slide' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Play skit' })).toBeDisabled();
  expect(screen.getByText(/Slide 2 of 3 · save first/)).toBeInTheDocument();
  // A slide that disappears (its narration was cleared) moves the player to the last slide there is.
  rerender(<SkitPlayer build={{ ...ready, total: 1, slides: ready.slides.slice(0, 1) }} assetUrl={id => `/asset/${id}`} building={false} onContinue={() => {}} onShow={onShow} />);
  expect(onShow).toHaveBeenLastCalledWith(0);
});

test('a slide where characters walk in shows the scene without them and the walkers sliding in from the left', () => {
  const slides = [{ key: 'narr', kind: 'narration', picture: 'p1', walk: { frame: 'f1', sprite: 's1', from: 0.42 } }];
  const { container } = render(<SkitPlayer build={build({ total: 1, ready: 1, slides })} assetUrl={id => `/asset/${id}`} building={false} onContinue={() => {}} />);
  expect(screen.getByRole('img', { name: 'Slide 1 of 1' })).toHaveAttribute('src', '/asset/f1');
  // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
  const walkers = container.querySelector('.skit-player-walkers');
  expect(walkers).toHaveAttribute('src', '/asset/s1');
  expect(walkers.style.getPropertyValue('--walk-from')).toBe('-42%');
});

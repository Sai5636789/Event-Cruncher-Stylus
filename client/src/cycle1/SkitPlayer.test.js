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

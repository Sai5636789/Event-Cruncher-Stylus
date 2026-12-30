import { render, screen, fireEvent } from '@testing-library/react';
import HoodCard from './HoodCard';

test('starts collapsed with only the title, and opens and closes with the triangle', () => {
  render(<HoodCard title="Corpus Space"><h2>Corpus Space</h2><textarea aria-label="Source" defaultValue="Kapitel 7" /></HoodCard>);
  const button = screen.getByRole('button', { name: 'Expand Corpus Space' });
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('heading', { name: 'Corpus Space' })).toBeVisible();
  expect(screen.queryByRole('textbox', { name: 'Source' })).toBeNull();

  fireEvent.click(button);
  expect(screen.getByRole('textbox', { name: 'Source' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Collapse Corpus Space' }));
  // Collapsing only hides the content: what was typed is kept.
  expect(screen.getByRole('textbox', { name: 'Source', hidden: true })).toHaveValue('Kapitel 7');
});

test('the title of a collapsed card opens it too, and a card can start open', () => {
  const { unmount } = render(<HoodCard title="Prompt Instructions"><p>Skit generation instructions</p></HoodCard>);
  fireEvent.click(screen.getByRole('heading', { name: 'Prompt Instructions' }));
  expect(screen.getByText('Skit generation instructions')).toBeVisible();
  unmount();
  render(<HoodCard title="Saved worksheet preview" startOpen><p>No visible criteria.</p></HoodCard>);
  expect(screen.getByText('No visible criteria.')).toBeVisible();
});

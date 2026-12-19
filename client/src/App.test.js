import { render, screen } from '@testing-library/react';
import App from './App';

// The 3D levels and dashboards load WebGL and ESM-only packages that jsdom cannot run.
// Sign-in is exercised against the real server; here it only needs to wrap the page.
jest.mock('./WorkspaceAccess', () => ({ children }) => <div data-testid="signed-in-gate">{children}</div>);
jest.mock('./DisplayPage', () => () => <p>display page</p>);
jest.mock('./levels/BinaryLevel', () => () => <p>binary level</p>);
jest.mock('./levels/TetrahedralLevel', () => () => <p>tetrahedral level</p>);
jest.mock('./levels/Cosmos', () => () => <p>cosmos level</p>);
jest.mock('./levels/CubicLevel', () => () => <p>cubic level</p>);
jest.mock('./levels/Navigator', () => () => <p>navigator level</p>);
jest.mock('./project/UnderTheHood', () => () => <p>admin dashboard</p>);

test('the root URL shows the True Digital Poiesis landing page', () => {
  window.history.pushState({}, '', '/');
  render(<App />);
  expect(screen.getByRole('heading', { name: 'True Digital Poiesis' })).toBeInTheDocument();
});

test('the landing page is behind the sign-in, so one login opens both apps', () => {
  window.history.pushState({}, '', '/');
  render(<App />);
  expect(screen.getByTestId('signed-in-gate')).toContainElement(screen.getByRole('heading', { name: 'True Digital Poiesis' }));
});

test('legacy /ecs URLs redirect to the canonical start page', () => {
  window.history.pushState({}, '', '/ecs');
  render(<App />);
  expect(screen.getByText('display page')).toBeInTheDocument();
  expect(window.location.pathname).toBe('/start');
});

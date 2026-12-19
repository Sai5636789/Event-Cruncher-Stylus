import { safeReturnUrl } from './TDPLandingPage';

test('only Grammar Cruncher addresses are accepted as a place to return to after sign-in', () => {
  const gc = 'http://localhost:8080';
  expect(safeReturnUrl('http://localhost:8080/', gc)).toBe('http://localhost:8080/');
  expect(safeReturnUrl('http://localhost:8080/recording?draft=1', gc)).toContain('/recording?draft=1');
  expect(safeReturnUrl('https://evil.example/', gc)).toBeNull();
  expect(safeReturnUrl('http://localhost:8080.evil.example/', gc)).toBeNull();
  expect(safeReturnUrl('http://localhost:3000/', gc)).toBeNull();
  expect(safeReturnUrl('javascript:alert(1)', gc)).toBeNull();
  expect(safeReturnUrl(null, gc)).toBeNull();
});

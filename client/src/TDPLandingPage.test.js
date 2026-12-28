import { safeReturnUrl } from './TDPLandingPage';

test('only Grammar Cruncher addresses are accepted as a place to return to after sign-in', () => {
  const gc = 'http://localhost:3001';
  expect(safeReturnUrl('http://localhost:3001/', gc)).toBe('http://localhost:3001/');
  expect(safeReturnUrl('http://localhost:3001/recording?draft=1', gc)).toContain('/recording?draft=1');
  expect(safeReturnUrl('https://evil.example/', gc)).toBeNull();
  expect(safeReturnUrl('http://localhost:3001.evil.example/', gc)).toBeNull();
  expect(safeReturnUrl('http://localhost:3000/', gc)).toBeNull();
  expect(safeReturnUrl('javascript:alert(1)', gc)).toBeNull();
  expect(safeReturnUrl(null, gc)).toBeNull();
});

test('in production Grammar Cruncher shares the ECS address, and only /grammar/ pages are a place to return to', () => {
  const origin = window.location.origin;
  expect(safeReturnUrl(`${origin}/grammar/`, '/grammar/')).toBe(`${origin}/grammar/`);
  expect(safeReturnUrl(`${origin}/grammar/assignment?draft=1`, '/grammar/')).toContain('/grammar/assignment?draft=1');
  expect(safeReturnUrl(`${origin}/grammar`, '/grammar/')).toBe(`${origin}/grammar`);
  expect(safeReturnUrl(`${origin}/grammarx/`, '/grammar/')).toBeNull();
  expect(safeReturnUrl(`${origin}/admin`, '/grammar/')).toBeNull();
  expect(safeReturnUrl('https://evil.example/grammar/', '/grammar/')).toBeNull();
  expect(safeReturnUrl('/grammar/', '/grammar/')).toBeNull();
});

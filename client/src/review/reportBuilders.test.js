import { entriesReport, worksheetReport } from './reportBuilders';

const when = new Date('2027-01-12T10:00:00Z');
test('the worksheet report shows the student\'s decisions and escapes everything written by people or the AI', () => {
  const html = worksheetReport({ assignment: { name: '<b>Skit</b>' }, counts: { done: 0, partial: 0, missing: 0, wrong: 1, links: 0, mass: 1, knocks: 1 },
    items: [{ id: 'who:a', face: 'who', text: 'Name <script>x</script>', verdict: 'wrong', engineVerdict: 'done', overridden: true, note: 'Der Text "sagt" so', finding: 'a & b', effect: 'mass+knock' }] },
  [{ face: 'who', kind: 'link', subject: 'http://x.org', problem: 'It uses http.' }], when);
  expect(html).not.toContain('<script>x');
  expect(html).not.toContain('<b>Skit');
  expect(html).toContain('Your decision: Wrong (Engine 2 said Done).');
  expect(html).toContain('Der Text &quot;sagt&quot; so');
  expect(html).toContain('2027-01-12 10:00 UTC');
  expect(html).toContain('Links and images');
});
test('the entries report lists tags, proposals, effects and only real web links as links', () => {
  const data = { assignment: { name: 'MEM' }, counts: { links: 1, mass: 0.5, knocks: 0 }, disagreements: ['e1'], gaps: [{ text: 'Q?', message: 'One side.' }],
    questions: [{ id: 'c:who', text: 'Who disagrees?' }], tags: { P: 'One side', U: 'Nothing to check' },
    entries: [{ id: 'e1', text: 'Die Brücke', q: 'c:who', verdict: 'P', room: 'Who eye', effect: 'one-side', proposal: { q: null, verdict: 'U', reason: 'No source.' },
      corpus: { found: true, evidence: 'Accounts differ.', sources: [{ label: 'Doc', url: 'https://example.org/d' }, { label: 'Bad', url: ['java', 'script:alert(1)'].join('') }] } }] };
  const html = entriesReport(data, when);
  expect(html).toContain('Who disagrees? — One side');
  expect(html).toContain('Engine 2 proposed: None of the questions — Nothing to check');
  expect(html).toContain('(not settled)');
  expect(html).toContain('<a href="https://example.org/d"');
  expect(html).not.toContain('script:alert');
  expect(html).toContain('only one side of a contested question is shown (a gap)');
});

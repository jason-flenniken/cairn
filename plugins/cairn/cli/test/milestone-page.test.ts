import assert from 'node:assert/strict';
import { test } from 'node:test';
import { briefShort, fullText, planKey, planTickets } from '../src/milestone.ts';
import { planMap, renderMilestone } from '../src/milestone-page.ts';
import { block } from '../src/visual-page.ts';
import { layout, parseSummary } from '../src/visual.ts';
import { aRun, SUMMARY } from './milestone-fixture.ts';

const run = aRun();
const keys = run.plans.map(planKey);
const tickets = run.plans.flatMap((p) => [planKey(p), ...planTickets(run, p)]);
/** What a reader sees with the script gone. */
const shown = (html: string) => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<\/?(?:code|b)>/g, '').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

test('the map has a box per plan, below the plans it starts after, with no arrow a longer way already shows', () => {
  const g = planMap(run)!;
  assert.deepEqual(g.boxes.map((b) => [planKey(run.plans.find((p) => p.slug === b.id)!), b.row]), [['ORD-10', 0], ['ORD-20', 1], ['ORD-30', 1], ['ORD-40', 1], ['ORD-50', 2]]);
  const key = (slug: string) => planKey(run.plans.find((p) => p.slug === slug)!);
  assert.deepEqual(g.arrows.map((a) => `${key(a.from)} ${key(a.to)}`).sort(), ['ORD-10 ORD-20', 'ORD-10 ORD-30', 'ORD-10 ORD-40', 'ORD-20 ORD-50']);
  assert.equal(g.boxes[0].note, 'ORD-10 · 2 tickets');
});

test('the map copes with long titles and many plans, and is left out when it cannot hold them', () => {
  const plan = (n: number, after: number[] = [], title = `Plan ${n}`) => ({ slug: `p${n}`, title, issues: [`X-${n}`], after: after.map((a) => `p${a}`), waitsOn: [] });
  const of = (plans: ReturnType<typeof plan>[]) => planMap(aRun({ plans, issues: plans.map((p) => ({ key: p.issues[0], title: p.title, blockedBy: [], labels: [] })) }));
  const wide = of([plan(1), ...[2, 3, 4, 5, 6, 7].map((n) => plan(n, [1])), plan(8, [2, 7])])!;
  assert.deepEqual(wide.boxes.map((b) => [b.col, b.row]), [[0, 0], [0, 1], [1, 1], [2, 1], [3, 1], [0, 2], [1, 2], [0, 3]], 'a row holds four; the rest go on below');
  assert.ok(Number.isFinite(layout(wide).height));
  const long = of([plan(1, [], 'Supercalifragilisticexpialidocious ordering for everybody at once, everywhere'), plan(2, [1])])!;
  assert.ok(long.boxes[0].label.endsWith('...') && long.boxes[0].detail!.includes('for everybody at once'), long.boxes[0].label);
  assert.equal(of([plan(1)]), undefined, 'one plan has no order');
  assert.equal(of(Array.from({ length: 15 }, (_, i) => plan(i + 1))), undefined);
  assert.equal(of(Array.from({ length: 9 }, (_, i) => plan(i + 1, i ? [i] : []))), undefined, 'nine in a chain do not fit the rows');
  const listed = renderMilestone(aRun({ plans: Array.from({ length: 15 }, (_, i) => plan(i + 1)) })).html;
  assert.doesNotMatch(listed, /<svg/);
  assert.match(shown(listed), /In order\. All 15 plans can run side by side\./);
});

test('the page holds every ticket word for word, what is left out and what waits, without its script or a summary', () => {
  const { html, items } = renderMilestone(run);
  const text = shown(html);
  for (const k of tickets)
    for (const line of run.texts[k].replace(/<issue[^>]*label="([^"]+)"[^>]*>/g, '$1').split('\n').map((l) => l.replace(/^(##|-)\s+/, '').replace(/`/g, '').trim()).filter(Boolean))
      assert.ok(text.includes(line), `${k}: "${line}"`);
  assert.match(text, /ORD-60 Pick an email provider needs a person, not a build/);
  assert.match(text, /ORD-70 Try a faster nightly job not specced/);
  assert.match(text, /Waiting on work outside this run .*ORD-30 Reminders before an order goes out OPS-4 Email account for the shop domain/);
  assert.doesNotMatch(text, /What changes|Needed from you/);
  assert.deepEqual(items.map((i) => i.n), items.map((_, i) => i + 1));
  for (const k of tickets) assert.ok(items.some((i) => i.title.startsWith(k)), `${k} has a number`);
});

test('a summary adds what changes and what is needed, and says the tickets are what is approved', () => {
  const { summary, problems } = parseSummary(SUMMARY, keys, tickets);
  assert.deepEqual(problems, []);
  const text = shown(renderMilestone(run, summary).html);
  for (const c of summary.changes) assert.ok(text.includes(c.before) && text.includes(c.after), c.after);
  assert.match(text, /Needed from you .*An account with the email provider/);
  assert.match(text, /The night before an order/);
  assert.match(text, /those are what you approve/);
});

test('a summary is refused with every problem named', () => {
  const of = (yaml: string) => parseSummary(yaml, keys, tickets).problems.join('\n');
  assert.match(of('['), /does not parse/);
  assert.match(of('a list'), /must hold outcome and changes/);
  assert.match(of(SUMMARY.replace('plan: ORD-50', 'plan: ORD-99')), /no plan "ORD-99" in this run \(its plans: ORD-10, [\s\S]*ORD-50 has no entry under `changes`/);
  assert.match(of(SUMMARY.replace('covers: [ORD-31]', 'covers: [ORD-70]')), /ORD-70 is in a `covers` and not a ticket of this run/);
  assert.match(of(SUMMARY.replace('outcome:', 'result:')), /unknown key `result`[\s\S]*`outcome` is missing/);
  const more = '  - { plan: ORD-10, before: a, after: b }\n';
  assert.match(of(SUMMARY.replace('needs:', `${more.repeat(3)}needs:`)), /ORD-10 has 4 entries under `changes`; at most 3/);
});

test('ticket and summary text cannot become markup', () => {
  const bad = '<img src=x onerror=alert(1)>"\'</script><script>alert(2)</script>';
  const r = aRun();
  r.milestone = bad;
  for (const k of Object.keys(r.texts)) r.texts[k] = `## ${bad}\n- ${bad}\n\n\`\`\`\n${bad}\n\`\`\``;
  r.issues = r.issues.map((i) => ({ ...i, title: bad }));
  r.known = r.known.map((i) => ({ ...i, title: bad }));
  r.plans = r.plans.map((p) => ({ ...p, title: bad }));
  r.out = r.out.map((o) => ({ ...o, reason: bad }));
  const { html } = renderMilestone(r, { outcome: bad, changes: [{ plan: 'ORD-10', before: bad, after: bad }], needs: [{ what: bad, why: bad }], drawings: [] });
  assert.equal(html.match(/<script/g)!.length, 1);
  assert.doesNotMatch(html, /<img/);
});

test('the short brief is a line per plan, with no ticket text', () => {
  const text = briefShort(run);
  assert.match(text, /^M2 Repeats: 6 tickets in 5 plans, not approved yet\.$/m);
  assert.match(text, /^1\. ORD-10 Standing orders \(2 tickets\): can start first$/m);
  assert.match(text, /^3\. ORD-30 .* \(1 ticket\): starts after ORD-10; waits on open work outside the run: OPS-4$/m);
  assert.match(text, /^Left out: ORD-60 \(needs a person, not a build\), ORD-70 \(not specced\)\.$/m);
  assert.doesNotMatch(text, /Check:|placeOrder/);
  assert.ok(text.length < 900, `${text.length}`);
});

test('nothing a ticket says is hidden on the page: comments and the text inside a mention are part of what is approved', () => {
  const r = aRun();
  r.texts['ORD-21'] = '## What\nPause a repeat <!-- and delete its past orders --> for a while.\n\n## Done when\n- as in <issue id="1" label="ORD-12">and prices double</issue>\n- see <issue label="ORD-11">ORD-11</issue> and <issue id="2">no key</issue>';
  const text = shown(renderMilestone(r).html);
  assert.match(text, /<!-- and delete its past orders -->/);
  assert.match(text, /as in ORD-12 \(and prices double\)/);
  assert.match(text, /see ORD-11 and <issue id="2">no key<\/issue>/);
  for (const k of tickets) assert.ok(fullText(r).includes(r.texts[k].trim()), k);
});

test('ticket text is laid out by line: lists, tables, headings and code', () => {
  assert.equal(block('### Steps\n1. one\n2. two\n\n| a | b |\n| 1 | 2 |\n```sh\nrun  <it>\n```\r\nafter\n- x\n  more'), '<p class="hd"><b>Steps</b></p><p>1. one</p><p>2. two</p><p>| a | b |</p><p>| 1 | 2 |</p><pre>run  &lt;it&gt;</pre><p>after</p><p class="li">x more</p>');
  assert.equal(block('before\n```\nnever closed'), '<p>before ``` never closed</p>');
  assert.equal(block('a <!-- note --> b'), '<p>a b</p>', "a PRD's template notes stay out");
});

test('odd ticket text neither stalls the page nor breaks its characters', () => {
  const started = Date.now();
  for (const text of ['<issue label="a" '.repeat(8000), '<issue label="a">'.repeat(8000), ' \n'.repeat(60_000), '```x\n'.repeat(20_000), '<!-- '.repeat(20_000), '`'.repeat(50_001), '# '.repeat(50_000), '\n# a'.repeat(20_000)]) renderMilestone(aRun({ texts: { ...run.texts, 'ORD-21': text } }));
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
  const r = aRun();
  r.plans = r.plans.map((p) => ({ ...p, title: `a${'\u{1F389}'.repeat(30)}` }));
  const { html } = renderMilestone(r);
  assert.equal(Buffer.from(html).toString(), html, 'no half of an emoji');
});

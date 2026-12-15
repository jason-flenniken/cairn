import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseVisual } from '../src/visual.ts';
import { parseBuilt } from '../src/visual-built.ts';
import { renderVisual, type AsBuilt } from '../src/visual-page.ts';
import { BUILT, DATA, PRD } from './visual-fixture.ts';

const { visual } = parseVisual(DATA, PRD);
const approved = renderVisual(visual, PRD);
const expected = approved.items.filter((i) => i.expect);
const after = (yaml = BUILT, extra: Partial<AsBuilt> = {}): AsBuilt => ({ built: parseBuilt(yaml, approved.items, []).built, at: '2026-12-20', approvedAt: '2026-12-15', calls: [], notDone: [], added: [], ...extra });
const shown = (html: string) => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');

test('what the plan set out to do is to be judged: changes, boxes that are new, changed or show a requirement, choices, the approved option', () => {
  assert.ok(expected.length >= 4);
  for (const i of expected) assert.doesNotMatch(i.where, /Assumed|Not in this plan/);
  assert.ok(!expected.some((i) => i.title === 'Orders API' || i.title === 'Place nothing'), 'what was there already and what lost are not');
  assert.ok(expected.some((i) => i.title === 'Removed: Order page to Orders, direct writes'), 'what the plan takes away is judged too');
  for (const id of ['FR-01', 'FR-02', 'FR-03']) assert.ok(expected.some((i) => i.covers.includes(id)), `${id} is judged somewhere`);
  assert.deepEqual(parseBuilt(BUILT, approved.items, []).problems, []);
});

test('a file that leaves a part out, judges one twice, or names one that is not there is refused, all at once', () => {
  const of = (yaml: string, undone: string[] = []) => parseBuilt(yaml, approved.items, undone).problems.join('\n');
  const [a, b] = expected;
  const all = expected.map((i) => i.n);
  assert.match(of(`summary: x\nbuilt: [${all.slice(1).join(', ')}]`), new RegExp(`not judged: ${a.n} \\(`));
  assert.match(of(`summary: x\nbuilt: [${all.join(', ')}, 999]\nmissing:\n  - { n: ${b.n}, why: "no time" }`), new RegExp(`no number 999 on the page[\\s\\S]*${b.n} \\(.*\\) is judged twice`));
  assert.match(of(`summary: x\nbuilt: [${all.slice(1).join(', ')}]\nchanged:\n  - { n: ${a.n}, now: "hourly" }`), /changed #1: `why` is missing/);
  assert.match(of(`built: ${a.n}`), /`summary` is missing[\s\S]*must be a list of numbers/);
  assert.match(of('['), /does not parse/);
  assert.match(of('- a'), /must hold summary/);
  assert.match(of(`summary: x\nbuilt: ["${a.n}"]`), /there is no number/, 'a number in quotes is not one');
});

test('a part is not built when no finished task built what it shows', () => {
  const part = expected.find((i) => i.covers.length)!;
  const all = `summary: x\nbuilt: [${expected.map((i) => i.n).join(', ')}]`;
  assert.match(parseBuilt(all, approved.items, part.covers).problems.join('\n'), new RegExp(`${part.n} \\(.*\\) is listed as built, and no finished task built ${part.covers[0]}`));
  const honest = `summary: x\nbuilt: [${expected.filter((i) => !i.covers.length || !i.covers.every((c) => part.covers.includes(c))).map((i) => i.n).join(', ')}]\nmissing:\n${expected.filter((i) => i.covers.length && i.covers.every((c) => part.covers.includes(c))).map((i) => `  - { n: ${i.n}, why: "set aside" }`).join('\n')}`;
  assert.deepEqual(parseBuilt(honest, approved.items, part.covers).problems, []);
});

test('the page keeps every approved number and says, without its script, what became of each part', () => {
  const { html, items } = renderVisual(visual, PRD, after(BUILT, { calls: ['Assumed: a CSV -> yes'], notDone: ['Task "Pause" was set aside'], added: ['FR-09'] }));
  assert.deepEqual(items.slice(0, approved.items.length).map((i) => [i.n, i.title]), approved.items.map((i) => [i.n, i.title]));
  const text = shown(html);
  assert.match(text, /What was built It repeats, and the job runs hourly\./);
  assert.match(text, /Built differently: The job runs hourly Shops in other zones got theirs late/);
  assert.match(text, /Not built No time left/);
  assert.match(text, /Removed: Order page to Orders, direct writes Removed as planned/);
  assert.match(text, /Not done .*Task "Pause" was set aside .*Added after you approved this page .*FR-09 .*Calls made for you .*a CSV/);
  assert.match(text, /Approved 2026-12-15\. Updated once after the build, 2026-12-20\./);
  const orders = approved.items.find((i) => i.title === 'Orders API')!;
  assert.ok(!orders.expect && !/was-/.test(html.split(`data-n="${orders.n}"`)[0].split('<g ').at(-1)!), 'what was there already is not marked');
  assert.doesNotMatch(html, /<section[^>]*data-option/, 'nothing is left to pick');
  assert.match(html, /<body data-reply="send back">/);
  assert.match(approved.html, /<body data-reply="revise">/);
  assert.doesNotMatch(shown(approved.html), /Built as planned|What was built/);
});

test('when all of it was built the page says so, and the words on it cannot become markup', () => {
  const all = renderVisual(visual, PRD, after(`summary: "As planned"\nbuilt: [${expected.map((i) => i.n).join(', ')}]`)).html;
  assert.match(shown(all), /was built as planned\./);
  const bad = '<img src=x onerror=alert(1)>';
  const { built } = parseBuilt(BUILT, approved.items, []);
  built.summary = bad;
  for (const o of built.by.values()) Object.assign(o, { as: 'changed', now: bad, why: bad });
  const { html } = renderVisual(visual, PRD, after(BUILT, { built, calls: [bad], notDone: [bad], added: [bad] }));
  assert.doesNotMatch(html, /<img/);
  assert.equal(html.match(/<script/g)!.length, 1);
});

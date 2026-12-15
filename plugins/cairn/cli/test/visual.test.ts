import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { labelRect, layout, parseVisual, requirementIds, wrapLabel, type Graph } from '../src/visual.ts';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sections } from '../src/sections.ts';
import { pluginRoot } from '../src/util.ts';
import { entries, renderVisual } from '../src/visual-page.ts';
import { DATA, PRD } from './visual-fixture.ts';

const problems = (data: string, prd = PRD) => parseVisual(data, prd).problems;
const only = (data: string, pattern: RegExp, prd = PRD) => {
  const p = problems(data, prd);
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], pattern);
};
const swap = (from: string, to: string, text = DATA) => {
  assert.ok(text.includes(from), `the fixture has ${from}`);
  return text.replace(from, to);
};

test('the fixture passes every check', () => assert.deepEqual(problems(DATA), []));

test('a requirement nowhere on the page is refused, and so is one the PRD lacks', () => {
  only(swap(', covers: [FR-03]', ''), /^FR-03 is in prd\.md and nowhere on the page/);
  only(swap('covers: [FR-03]', 'covers: [FR-03, FR-09]'), /^FR-09 is on the page and not in prd\.md/);
});

test('a requirement another one mentions is not counted as its own', () => {
  assert.deepEqual(requirementIds('## Requirements\n- **FR-01** a, as in FR-07\n- **FR-02** b\n'), ['FR-01', 'FR-02']);
  assert.deepEqual(requirementIds('## Requirements\n- FR-01: plain\n'), ['FR-01']);
});

test('a drawing that cannot be drawn is refused, naming the box', () => {
  only(swap('to: month,', 'to: mont,'), /there is no box "mont"/);
  only(swap('{ id: week, at: [0, 2]', '{ id: week, at: [2, 2]'), /boxes "week" and "month" share the place \[2, 2\]/);
  only(swap('label: Weekly repeat', 'label: A weekly repeat that goes on for far too long to fit'), /box "week": the label .* does not fit/);
  only(swap('note: "a placed order"', 'note: "an order that was placed a while ago"'), /box "order": the note .* does not fit/);
  only(swap('at: [2, 0], label: Ended', 'at: [4, 0], label: Ended'), /reaches past column 3/);
  only(swap('at: [2, 0], label: Ended', 'at: [2, 8], label: Ended'), /at most 8 rows/);
  for (const span of ['100000000', '9007199254740992', '0', '1.5', '"2"', '[2]']) only(swap('label: Ended', `label: Ended, span: ${span}`), /`span` must be a whole number of columns, 1 to 4/);
  only(swap('{ from: order, to: often }', '{ from: order, to: order }'), /two different boxes/);
  only(swap('label: monthly }', 'label: every month on a set day }'), /`label` is 24 characters; at most 16/);
  only(swap('label: Ended', 'label: Ended, mark: removed'), /`mark` must be new or changed/);
});

test('a drawing with too many boxes is refused', () => {
  const boxes = Array.from({ length: 15 }, (_, i) => `{ id: b${i}, at: [${i % 4}, ${Math.floor(i / 4)}], label: B${i} }`).join(', ');
  only(`${DATA}\n`.replace('changes:', 'changes:').replace(/ {4}boxes:\n {6}- \{ id: on[\s\S]*?(?= {2}- kind: system)/, `    boxes: [${boxes}]\n`).replace('covers: [FR-01] }\ndrawings', 'covers: [FR-01, FR-03] }\ndrawings'), /15 boxes; at most 14/);
});

test('a misspelled key is refused instead of dropped', () => only(swap('detail: Weekly or monthly.', 'details: Weekly or monthly.'), /unknown key `details`/));

test('the recommended option has to be what the PRD says', () => {
  only(swap('label: Place the rest', 'label: Send half of it'), /prd\.md does not say "Send half of it"/);
  only(swap('        recommended: true\n', ''), /mark exactly one option/);
});

test('missing parts and broken YAML are named, never thrown', () => {
  assert.ok(problems('title: x').some((p) => /`changes` is empty/.test(p)));
  assert.ok(problems('title: x').some((p) => /`drawings` is empty/.test(p)));
  assert.match(problems('a: [1')[0], /does not parse/);
  assert.match(problems('- 1')[0], /must hold/);
  assert.ok(problems('drawings: [{ kind: flow, title: t, boxes: [{}], arrows: [{}] }]').length > 0);
  assert.ok(problems('drawings: 3\nchanges: { a: 1 }').some((p) => /`drawings` must be a list/.test(p)));
});

test('labels wrap on spaces, or do not fit', () => {
  assert.deepEqual(wrapLabel('Keep, edit or drop each one', 21), ['Keep, edit or drop', 'each one']);
  assert.equal(wrapLabel('Incomprehensibilities_everywhere', 21), undefined);
});

/** Every box an arrow's line passes through, other than the two it joins. */
function crossed(g: Graph): string[] {
  const at = layout(g);
  const hit: string[] = [];
  for (const l of at.lines)
    for (const b of g.boxes) {
      const [x0, y0, x1, y1] = [at.x(b) + 1, at.y(b) + 1, at.x(b) + at.w(b) - 1, at.y(b) + 69];
      for (let i = 1; i < l.points.length; i++) {
        const [p, q] = [l.points[i - 1], l.points[i]];
        assert.ok(p[0] === q[0] || p[1] === q[1], `${l.arrow.from} to ${l.arrow.to} turns only at right angles`);
        if (Math.max(p[0], q[0]) > x0 && Math.min(p[0], q[0]) < x1 && Math.max(p[1], q[1]) > y0 && Math.min(p[1], q[1]) < y1) hit.push(`${l.arrow.from} to ${l.arrow.to} crosses ${b.id}`);
      }
      for (const [x, y] of l.points) assert.ok(x >= 0 && x <= at.width && y >= 0 && y <= at.height, `${l.arrow.from} to ${l.arrow.to} stays inside the drawing`);
    }
  return hit;
}
const box = (id: string, col: number, row: number, span = 1, question = false) => ({ id, col, row, span, label: id, question, covers: [] });

test('no arrow crosses a box, wherever the boxes sit', () => {
  const { visual } = parseVisual(DATA, PRD);
  for (const g of visual.drawings) assert.deepEqual(crossed(g), [], g.title);
  // Every pair joined both ways, over grids with gaps, wide boxes and questions: a fixed seed keeps it repeatable.
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let round = 0; round < 150; round++) {
    const boxes: ReturnType<typeof box>[] = [];
    for (let row = 0; row < 5; row++)
      for (let col = 0; col < 4; ) {
        const span = Math.min(4 - col, rnd(5) === 0 ? 2 + rnd(2) : 1);
        if (rnd(10) < 6) boxes.push(box(`${col}-${row}`, col, row, span, rnd(5) === 0));
        col += span;
      }
    if (boxes.length < 2) continue;
    const arrows = boxes.flatMap((a) => boxes.filter((b) => b !== a && rnd(3) === 0).map((b) => ({ from: a.id, to: b.id, removed: rnd(4) === 0 })));
    assert.deepEqual(crossed({ boxes, arrows }), [], `round ${round}`);
  }
});

/** What a label touches: boxes, other labels, and lines. */
function touched(g: Graph): string[] {
  const at = layout(g);
  const labels = at.lines.filter((l) => l.label).map((l) => ({ name: l.arrow.label!, r: labelRect(l.arrow.label!, l.label!) }));
  const meets = (r: number[], x0: number, y0: number, x1: number, y1: number) => r[0] < x1 && r[2] > x0 && r[1] < y1 && r[3] > y0;
  return labels.flatMap(({ name, r }) => [
    ...g.boxes.filter((b) => meets(r, at.x(b), at.y(b), at.x(b) + at.w(b), at.y(b) + 70)).map((b) => `"${name}" on box ${b.id}`),
    ...labels.filter((o) => o.r !== r && meets(r, o.r[0], o.r[1], o.r[2], o.r[3])).map((o) => `"${name}" on "${o.name}"`),
    ...at.lines.flatMap((l) => l.points.slice(1).filter((q, i) => meets(r, Math.min(q[0], l.points[i][0]), Math.min(q[1], l.points[i][1]), Math.max(q[0], l.points[i][0]), Math.max(q[1], l.points[i][1]))).map(() => `"${name}" on the line from ${l.arrow.from} to ${l.arrow.to}`)),
  ]);
}

test('labels stay clear of boxes, lines and each other, also where many arrows share one gap', () => {
  for (const g of parseVisual(DATA, PRD).visual.drawings) assert.deepEqual(touched(g), [], g.title);
  // The first drawing an agent made in a trial: five arrows between the lower two rows.
  const at = (id: string, col: number, row: number) => box(id, col, row);
  const to = (from: string, dest: string, label?: string) => ({ from, to: dest, label, removed: false });
  assert.deepEqual(
    touched({
      boxes: [at('pane', 0, 0), at('hook', 1, 0), at('disc', 2, 0), at('rec', 0, 1), at('cli', 1, 1), at('rm', 2, 1), at('cl', 0, 2), at('rc', 1, 2), at('ov', 2, 2)],
      arrows: [to('rec', 'cl', 'writes'), to('cl', 'cli'), to('rc', 'cli', 'fallback'), to('cli', 'ov', 'generates'), to('cli', 'pane', 'records --json'), to('cli', 'hook'), to('ov', 'disc', 'older work')],
    }),
    [],
  );
});

test('the page holds every word and drawing without its script', () => {
  const { visual } = parseVisual(DATA, PRD);
  const { html, items } = renderVisual(visual, PRD);
  const still = html.replace(/<script>[\s\S]*<\/script>/, '');
  assert.equal(still.match(/<svg /g)?.length, 4);
  for (const text of ['Standing orders', 'Nightly job', 'Places each due repeat once.', 'A flag on the order', 'Place nothing', '2 am local time. It is one setting', 'Changing prices automatically', 'one order per date, also after a restart', 'A nightly job reads due repeats']) assert.ok(still.includes(text), text);
  assert.deepEqual(items.map((i) => i.n), items.map((_, i) => i + 1));
  for (const i of items) assert.ok(still.includes(`data-n="${i.n}"`), `item ${i.n} is on the page`);
  assert.ok(items.some((i) => i.title === 'Nightly job' && i.covers[0] === 'FR-02'));
});

test('text from the PRD or a ticket never becomes markup or a script', () => {
  const bad = '<img src=x onerror=alert(1)>"\'</script><script>alert(2)</script>';
  const prd = PRD.replace('Place the rest. Easy', `Place the rest. ${bad} Easy`).replace('one order per date', `${bad} \`${bad}\` one order per date`);
  const data = DATA.replace('detail: Weekly or monthly.', `detail: ${JSON.stringify(bad)}`).replace('label: pause }', 'label: "<b>x</b>" }');
  const { visual, problems: p } = parseVisual(data, prd);
  assert.deepEqual(p, []);
  const { html } = renderVisual(visual, prd);
  assert.equal(html.match(/<script/g)?.length, 1);
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<b>x</b>'));
  assert.ok(!/="[^"]*<\/?(?:script|img)/.test(html), 'attributes are escaped');
});

test('the page allows its own script only, and loads nothing', () => {
  const { html } = renderVisual(parseVisual(DATA, PRD).visual, PRD);
  const script = html.match(/<script>([\s\S]*)<\/script>/)![1];
  assert.ok(html.includes(`script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'`));
  assert.match(html, /default-src 'none'/);
  assert.ok(!/https?:\/\//.test(html), 'no address on the page');
  assert.ok(!/innerHTML|eval\(|document\.write/.test(script));
});

test('a section becomes entries with nothing left out', () => {
  assert.deepEqual(entries('- a\n  more\n\n- b\n  - c\n<!-- - no -->'), ['a more', 'b c']);
  assert.deepEqual(entries('**SAV-1.** One\nline\n\nTwo\n- three\n\n  still three\n### Four\nfive'), ['**SAV-1.** One line', 'Two', 'three still three', 'Four', 'five']);
});

test('the page leaves out no word of the requirements, non-goals or assumptions, for every PRD this repo has', () => {
  const plans = join(pluginRoot(), '../../docs/cairn/plans');
  const words = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\*\*|`/g, '').match(/[\p{L}\p{N}]+/gu) ?? [];
  const decode = (s: string) => s.replace(/<style>[\s\S]*?<\/style>|<script>[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  let seen = 0;
  for (const d of readdirSync(plans)) {
    let prd: string;
    try {
      prd = readFileSync(join(plans, d, 'prd.md'), 'utf8');
    } catch {
      continue;
    }
    seen++;
    const page = new Map<string, number>();
    for (const w of words(decode(renderVisual(parseVisual(DATA, PRD).visual, prd).html))) page.set(w, (page.get(w) ?? 0) + 1);
    const sec = sections(prd);
    const want = new Map<string, number>();
    for (const name of ['requirements', 'non-goals', 'assumptions']) for (const w of words(sec.get(name) ?? '')) want.set(w, (want.get(w) ?? 0) + 1);
    const lost = [...want].filter(([w, n]) => w !== 'Assumed' && (page.get(w) ?? 0) < n).map(([w]) => w);
    assert.deepEqual(lost, [], d);
  }
  assert.ok(seen > 5, 'the repo has PRDs to try');
});

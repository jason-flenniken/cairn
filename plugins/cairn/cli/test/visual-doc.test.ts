import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pluginRoot } from '../src/util.ts';
import { parseBuilt } from '../src/visual-built.ts';
import { parseSummary, parseVisual } from '../src/visual.ts';

const read = (p: string) => readFileSync(join(pluginRoot(), p), 'utf8');

test('the example the visual-writer copies from passes the checks it will meet', () => {
  const agent = read('agents/visual-writer.md');
  const yaml = agent.match(/```yaml\n([\s\S]*?)```/)![1];
  const prd = '## Requirements\n- **FR-01** a\n- **FR-02** b\n## Assumptions\n- Assumed: What happens when an item is out of stock? -> Place the rest. Easy to change\n';
  assert.deepEqual(parseVisual(yaml, prd).problems, []);
  assert.match(agent, /^model: sonnet$/m);
  assert.match(agent, /^tools: Read, Grep, Glob, Bash, Write, ToolSearch, Artifact, mcp__claude-artifacts__publish_files, mcp__claude-artifacts__get_artifact, mcp__claude-artifacts__list_files$/m, 'it can make a private copy, and not delete or share one');
});

test('the visual brief is asked for, never on by itself', () => {
  const start = read('procedures/new.md');
  assert.match(start, /Do you want a visual brief to approve from\?/);
  assert.match(start, /- No: approve from the PRD's text, as usual\. First and marked "\(Recommended\)", unless the plan is foundational/);
  assert.match(start, /Add `--visual` when the user wants the visual brief/);
  assert.match(read('procedures/prd.md'), /## 2c\. Draw it \(only with the visual brief on\)\nSkip this step when `visual\.on` is false/);
  assert.match(read('procedures/discover.md'), /With the visual brief off, do no research here/);
  assert.match(read('agents/prd-writer.md'), /Without the visual brief, write no Approach section/);
});

test('the user can ask for it at the approval, and a page that fails twice never blocks it', () => {
  const prd = read('procedures/prd.md');
  assert.match(prd, /"show me visually"/);
  assert.match(prd, /cairn visual on && cairn step drafting/);
  assert.match(prd, /When that one fails too, run `cd <plan worktree> && cairn visual off/);
});

test('the plan follows the approved approach, and the pull request shows where it left it', () => {
  assert.match(read('agents/plan-writer.md'), /Departs from the approach: /);
  assert.match(read('procedures/plan.md'), /cairn decide "Departs from the approach: /);
});

test('a milestone brief: the page always comes, the summary is asked for, and neither holds up the approval', () => {
  const agent = read('agents/visual-writer.md');
  const yaml = agent.match(/## For a milestone run[\s\S]*?```yaml\n([\s\S]*?)```/)![1];
  assert.deepEqual(parseSummary(yaml, ['SAV-43'], ['SAV-43', 'SAV-44']).problems, []);
  const run = read('procedures/milestone.md');
  assert.match(run, /Do you want a written summary on the brief's page\?/);
  assert.match(run, /- No: the page with the order and the tickets\. First and marked "\(Recommended\)"/);
  assert.match(run, /the summary never holds up the approval/);
  assert.match(run, /"show the full text", run `cairn milestone status <slug> --full`/);
  assert.match(run, /The tickets are what they approve/);
});

test('after the build: the part is judged at ship beside the record, and neither it nor the copy holds anything up', () => {
  const agent = read('agents/visual-writer.md');
  const yaml = agent.match(/## After the build[\s\S]*?```yaml\n([\s\S]*?)```/)![1];
  const items = [1, 2, 3, 4, 7].map((n) => ({ n, where: 'x', title: 'x', covers: [], expect: true as const }));
  assert.deepEqual(parseBuilt(yaml, items, []).problems, []);
  assert.match(agent, /Without that line, never publish anything/);
  const ship = read('procedures/ship.md');
  assert.match(ship, /in the same message as the recorder, dispatch one `visual-writer`[\s\S]*the page stays as it was approved, and nothing waits on it/);
  assert.match(read('procedures/learn.md'), /private copy is out of date, follow `references\/visual-copy\.md` now/);
  const copy = read('references/visual-copy.md');
  assert.match(copy, /Without the setting, never publish a page/);
  assert.match(copy, /never change who can open the copy/);
  assert.match(copy, /update that same page, never make a second/);
  for (const p of ['prd', 'milestone']) assert.match(read(`procedures/${p}.md`), /references\/visual-copy\.md/);
});

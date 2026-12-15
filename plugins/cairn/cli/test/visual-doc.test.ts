import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pluginRoot } from '../src/util.ts';
import { parseSummary, parseVisual } from '../src/visual.ts';

const read = (p: string) => readFileSync(join(pluginRoot(), p), 'utf8');

test('the example the visual-writer copies from passes the checks it will meet', () => {
  const agent = read('agents/visual-writer.md');
  const yaml = agent.match(/```yaml\n([\s\S]*?)```/)![1];
  const prd = '## Requirements\n- **FR-01** a\n- **FR-02** b\n## Assumptions\n- Assumed: What happens when an item is out of stock? -> Place the rest. Easy to change\n';
  assert.deepEqual(parseVisual(yaml, prd).problems, []);
  assert.match(agent, /^model: sonnet$/m);
  assert.match(agent, /^tools: Read, Grep, Glob, Bash, Write$/m);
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

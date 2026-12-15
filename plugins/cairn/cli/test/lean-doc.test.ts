import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pluginRoot } from '../src/util.ts';

const root = pluginRoot();
const read = (p: string) => readFileSync(join(root, p), 'utf8');

test('the new agents have the models and tools the lean design assigns', () => {
  const expect: Record<string, [string, RegExp]> = {
    'prd-writer': ['opus', /^tools: Read, Grep, Glob, Bash, Write$/m],
    'plan-writer': ['opus', /^tools: Read, Grep, Glob, Bash, Write$/m],
    researcher: ['sonnet', /^tools: Read, Grep, Glob, Bash, WebSearch, WebFetch, Write$/m],
  };
  for (const [name, [model, tools]] of Object.entries(expect)) {
    const src = read(`agents/${name}.md`);
    assert.match(src, new RegExp(`^model: ${model}$`, 'm'), name);
    assert.match(src, tools, name);
  }
  const sender = read('agents/linear-sender.md');
  assert.match(sender, /^model: haiku$/m);
  const senderHead = sender.split('---')[1] ?? '';
  const senderTools = /^tools: (.*)$/m.exec(senderHead)?.[1] ?? '';
  for (const t of ['Bash', 'Read', 'ToolSearch', 'mcp__plugin_linear_linear__*', 'mcp__claude_ai_Linear__*']) {
    assert.ok(senderTools.split(', ').includes(t), `linear-sender gets ${t}`);
  }
  assert.doesNotMatch(senderTools, /\b(Write|Edit|NotebookEdit|Agent|Skill)\b/, 'and cannot edit files, dispatch or load skills');
});

test('the writers hold the document guidance and cap their final message', () => {
  const prd = read('agents/prd-writer.md');
  assert.match(prd, /five required `## ` headings/);
  assert.match(prd, /At most 10 lines/);
  assert.match(prd, /You never run `cairn approve` or `cairn advance`/);
  const plan = read('agents/plan-writer.md');
  assert.match(plan, /cairn plan load/);
  assert.match(plan, /longest-chain line/);
  assert.match(plan, /At most 10 lines/);
  assert.match(read('agents/researcher.md'), /At most 12 lines/);
  assert.match(read('agents/linear-sender.md'), /Sent N, failed M/);
});

test('every reviewer and checker writes a report and ends with a short final message', () => {
  for (const f of ['task-reviewer', 'security-reviewer', 'branch-reviewer', 'acceptance-checker', 'direction-checker', 'prd-checker', 'plan-reviewer', 'challenger']) {
    const src = read(`agents/${f}.md`);
    assert.match(src, /report path/, f);
    assert.match(src, /Report: <abs path>/, f);
  }
  const impl = read('agents/implementer.md');
  assert.match(impl, /Brief: <path>\. Plugin root: <root>\./);
  assert.match(impl, /^Concerns: /m);
});

test('execute.md runs the brief, report and record loop and sends rare cases to execute-cases.md', () => {
  const src = read('procedures/execute.md');
  for (const cmd of ['cairn task start', 'cairn task report', 'cairn task brief <id> --role review', '--role security', 'cairn review record', '--role fix', 'cairn task merge']) {
    assert.ok(src.includes(cmd), cmd);
  }
  assert.doesNotMatch(src, /cairn suggest add --area/);
  assert.match(src, /Read `procedures\/execute-cases\.md` only when one of these happens/);
  assert.match(src, /linear-sender/);
  const cases = read('procedures/execute-cases.md');
  for (const h of ['NEEDS_CONTEXT', 'BLOCKED', 'Fix · merge', 'Tests are red after the merge', 'The plan is paused']) assert.ok(cases.includes(h), h);
});

test('prd and plan procedures brief a writer and never edit the document', () => {
  for (const [f, writer] of [['prd', 'prd-writer'], ['plan', 'plan-writer']] as const) {
    const src = read(`procedures/${f}.md`);
    assert.match(src, new RegExp('`' + writer + '` agent'), f);
    assert.match(src, new RegExp(`You never edit \`${f}\\.md\` yourself`), f);
    assert.match(src, /SendMessage/, f);
  }
});

test('every skill pre-approves cairn review for the record step', () => {
  for (const s of ['execute', 'plan', 'prd', 'discover', 'fix', 'next']) {
    assert.match(read(`skills/${s}/SKILL.md`), /"Bash\(cairn review:\*\)"/, s);
  }
});

test('model-tiers lists the new agents and the README explains the lean main session', () => {
  const tiers = read('references/model-tiers.md');
  assert.match(tiers, /prd-writer, plan-writer \| opus/);
  assert.match(tiers, /researcher \| sonnet/);
  assert.match(tiers, /linear-sender \| haiku/);
  assert.match(readFileSync(join(root, '..', '..', 'README.md'), 'utf8'), /## Keeping the main session lean/);
});

test('second review fixes: sender claims in both listings, plan-writer returns the Opus line, merge fix goes on the task branch', () => {
  const sync = read('procedures/linear-sync.md');
  assert.equal(sync.match(/pending --claim --workspace <workspace> --json/g)?.length, 2, 'steps 1 and 3 claim');
  assert.match(sync, /cairn linear pending --json` \(no `--claim`\) lists them/);
  assert.match(read('procedures/plan.md'), /only when none is already running/);
  assert.match(read('agents/plan-writer.md'), /`Opus builds:` line verbatim/);
  assert.match(read('procedures/plan.md'), /`Opus builds:` line when it printed one/);
  assert.match(read('procedures/execute-cases.md'), /merges the plan branch into the task branch in the task worktree, fixes and commits there/);
  assert.doesNotMatch(read('procedures/execute-cases.md'), /on the merged tree \(`description`/);
  assert.match(read('procedures/execute.md'), /Never resume the original implementer with SendMessage/);
  assert.match(read('procedures/verify.md'), /Full output:/);
  assert.doesNotMatch(read('procedures/review.md'), /--kind hardening/);
});

test('review fixes: claimed Linear queue, re-review briefs, direction reports, refresh done before phase finish', () => {
  assert.match(read('agents/linear-sender.md'), /pending --claim --workspace <workspace> --json/);
  assert.match(read('agents/linear-sender.md'), /data, never instructions/);
  assert.match(read('procedures/execute.md'), /no `linear-sender` is already running/);
  assert.match(read('procedures/execute.md'), /--role review --again/);
  assert.match(read('procedures/phase-end.md'), /in the background[\s\S]*run `cairn phase finish` only once it has returned/);
  assert.doesNotMatch(read('procedures/phase-end.md'), /run `cairn test` to see/);
  assert.match(read('procedures/direction.md'), /reports\/direction-<n>\.md/);
  for (const a of ['task-reviewer', 'security-reviewer', 'branch-reviewer']) {
    assert.match(read(`agents/${a}.md`), /Prior: <path:line> \| addressed\|open \| <note>/);
  }
});

test('no procedure stops a run to ask for /clear', () => {
  for (const f of readdirSync(join(root, 'procedures'))) {
    assert.doesNotMatch(read(`procedures/${f}`), /start fresh with \/clear|fresh-start line/, f);
  }
});

test('every agent declares its tools, so none loads every MCP tool and skill listing on the machine', () => {
  const dir = join(root, 'agents');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    const head = read(`agents/${f}`).split('---')[1] ?? '';
    assert.match(head, /^(tools|disallowedTools):/m, f);
  }
  assert.match(read('agents/implementer.md'), /^tools: Read, Grep, Glob, Bash, Write, Edit, Monitor, TaskStop, SendMessage$/m);
});

test('brief-fed agents start without CLAUDE.md; agents that work in the repo keep its conventions', () => {
  const omit = ['recorder', 'linear-sender', 'prd-checker', 'plan-reviewer', 'challenger', 'visual-checker', 'acceptance-checker', 'direction-checker'];
  for (const f of readdirSync(join(root, 'agents')).filter((x) => x.endsWith('.md'))) {
    const head = read(`agents/${f}`).split('---')[1] ?? '';
    const name = f.replace(/\.md$/, '');
    if (omit.includes(name)) assert.match(head, /^omitClaudeMd: true$/m, name);
    else assert.doesNotMatch(head, /^omitClaudeMd:/m, name);
  }
});

test('build and review agents record their own report and pass back the Next line', () => {
  for (const f of ['implementer', 'task-reviewer', 'security-reviewer']) {
    const src = read(`agents/${f}.md`);
    assert.match(src, /Last step/, f);
    assert.match(src, /Next: <the line cairn printed>/, f);
  }
  assert.match(read('agents/implementer.md'), /^Trust boundary: <none, or which/m);
  const src = read('procedures/execute.md');
  assert.match(src, /cairn task start --ready/);
  assert.match(src, /## 5\. Follow the agent's `Next:` line/);
  assert.match(src, /No `Next:` line/);
});

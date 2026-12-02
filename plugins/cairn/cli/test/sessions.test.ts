import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isAlive, readLines, readSession, tailLines, toolPhrase } from '../src/sessions.ts';

const line = (o: unknown) => JSON.stringify(o);
const use = (id: string, name: string, input: unknown) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const result = (id: string) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } });

test('toolPhrase: the tool and what it touches, in a few words', () => {
  assert.equal(toolPhrase('Edit', { file_path: '/a/b/card.ts' }), 'Edit card.ts');
  assert.equal(toolPhrase('Bash', { command: 'npm   test\n  --watch' }), 'Bash npm test --watch');
  assert.equal(toolPhrase('Agent', { description: 'Build the card form' }), 'Agent Build the card form');
  assert.equal(toolPhrase('TodoWrite', { todos: [] }), 'TodoWrite');
  assert.equal(toolPhrase('Bash', null), 'Bash');
});

test('readLines: the last tool call, busy until its result comes, and the last cost; garbage is skipped', () => {
  const busy = readLines([use('a', 'Read', { file_path: '/x/a.ts' }), result('a'), 'not json', '{"type":', use('b', 'Bash', { command: 'npm test' }), line({ type: 'cost-state', totalCostUSD: 0.5 })]);
  assert.deepEqual(busy, { activity: 'Bash npm test', isBusy: true, usd: 0.5 });
  assert.deepEqual(readLines([use('b', 'Bash', { command: 'npm test' }), result('b')]), { activity: 'Bash npm test', isBusy: false });
  assert.deepEqual(readLines([]), { isBusy: false });
});

test('tailLines: only the end of a big file, starting at a whole line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-tail-'));
  try {
    const f = join(dir, 't.jsonl');
    writeFileSync(f, `${Array.from({ length: 5000 }, (_, i) => line({ i })).join('\n')}\n`);
    const lines = tailLines(f, 1024).filter(Boolean);
    assert.ok(lines.length < 200);
    assert.deepEqual(JSON.parse(lines.at(-1)!), { i: 4999 });
    assert.doesNotThrow(() => JSON.parse(lines[0]!), 'the cut first line is dropped');
    assert.deepEqual(tailLines(join(dir, 'missing')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readSession: no transcript yet is no detail, not an error; a dead pid is not alive', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-cfg-'));
  const prior = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    const v = readSession({ plan: 'p', n: 1, sessionId: 'none', pid: 2 ** 22 + 7, startedAt: '', log: '' });
    assert.deepEqual(v, { alive: false, isBusy: false, agents: [] });
    assert.equal(isAlive({ pid: process.pid }), true);
    assert.equal(isAlive({ pid: 0 }), false);
  } finally {
    if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prior;
    rmSync(dir, { recursive: true, force: true });
  }
});

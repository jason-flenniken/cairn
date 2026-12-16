import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isAlive, readAgentLines, readAgents, readLines, readSession, tailLines, toolPhrase } from '../src/sessions.ts';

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

// ---------- A plan's agents in full ----------

const at = (min: number) => new Date(Date.parse('2026-12-16T14:00:00.000Z') + min * 60_000).toISOString();
const ask = (min: number, text: string) => line({ type: 'user', timestamp: at(min), message: { role: 'user', content: text } });
const says = (min: number, id: string, content: unknown[], out: number) => line({ type: 'assistant', timestamp: at(min), message: { id, model: 'claude-sonnet-5-5', usage: { input_tokens: 10, output_tokens: out }, content } });
const call = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
const answers = (min: number, id: string) => line({ type: 'user', timestamp: at(min), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id }] } });

test('readAgentLines: timed from its prompt, not from older lines it was handed; its brief; each message counted once', () => {
  const read = readAgentLines([
    line({ type: 'attachment', timestamp: at(-60), attachment: {} }),
    ask(0, 'Read your brief: /repo/.cairn/work/shop/briefs/cart-api-build.md. Then build it.'),
    // One message on two lines, its usage growing.
    says(1, 'm1', [{ type: 'text', text: 'Looking.' }], 5),
    says(1, 'm1', [call('a', 'Read', { file_path: '/repo/src/cart/api.ts' })], 30),
    answers(2, 'a'),
    'not json "type":"user"',
    says(3, 'm2', [call('b', 'Bash', { command: 'TOKEN=x npm test -- --grep secret' })], 20),
  ]);
  assert.equal(read.startedAt, Date.parse(at(0)));
  assert.equal(read.lastAt, Date.parse(at(3)));
  assert.equal(read.brief, 'cart-api-build');
  assert.equal(read.model, 'claude-sonnet-5-5');
  assert.equal(read.steps, 1, 'a step is a call that ended');
  assert.equal(read.tokens, 70);
  assert.ok(read.usd !== undefined && read.usd > 0);
  assert.equal(read.lastCall, 'Read cart/api.ts');
  assert.equal(read.call, 'Bash npm test', 'a command shows without its arguments');
});

test('readAgentLines: a call whose result never came is over once the agent goes on', () => {
  const read = readAgentLines([ask(0, 'Go'), says(1, 'm1', [call('a', 'Bash', { command: 'git status' })], 1), says(2, 'm2', [{ type: 'text', text: 'Moving on.' }], 1)]);
  assert.equal(read.call, undefined);
});

test('readAgentLines: handing its report back is not a step, nor its last call', () => {
  const read = readAgentLines([ask(0, 'Go'), says(1, 'm1', [call('a', 'Bash', { command: 'npm test' })], 1), answers(2, 'a'), says(3, 'm2', [call('b', 'SubagentHandback', {})], 1), answers(3, 'b')]);
  assert.deepEqual([read.steps, read.call, read.lastCall], [1, undefined, 'Bash npm test']);
});

test('readAgents: in the order they started; one still open in a dead session failed; a broken one is left out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-agents-'));
  const prior = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    const subs = join(dir, 'projects', 'p', 's1', 'subagents');
    mkdirSync(subs, { recursive: true });
    writeFileSync(join(dir, 'projects', 'p', 's1.jsonl'), '');
    const put = (id: string, meta: unknown, lines: string[]) => {
      writeFileSync(join(subs, `agent-${id}.meta.json`), typeof meta === 'string' ? meta : line(meta));
      writeFileSync(join(subs, `agent-${id}.jsonl`), lines.join('\n'));
    };
    put('a', { description: 'Fix · whole branch', agentType: 'cairn:implementer' }, [ask(10, 'Go'), says(11, 'm1', [call('x', 'Edit', { file_path: '/r/src/pay.ts' })], 1)]);
    put('b', { description: 'Review · whole branch', agentType: 'cairn:branch-reviewer', finished: true }, [ask(0, 'Go'), says(4, 'm1', [{ type: 'text', text: 'PASS' }], 1)]);
    put('c', '{"descr', [ask(0, 'Go')]);
    put('d', { description: 'Not asked yet' }, []);
    const live = readAgents({ sessionId: 's1', pid: process.pid });
    assert.deepEqual(live.map((x) => [x.number, x.agentId, x.status]), [[1, 'b', 'done'], [2, 'a', 'working']]);
    assert.equal(live[0]!.durationMs, 4 * 60_000);
    assert.equal(live[1]!.call, 'Edit src/pay.ts');
    const dead = readAgents({ sessionId: 's1', pid: 2 ** 22 + 7 })[1]!;
    assert.deepEqual([dead.status, dead.call, dead.lastCall, dead.durationMs], ['failed', undefined, 'Edit src/pay.ts', 60_000]);
    assert.deepEqual(readAgents({ sessionId: 'none', pid: process.pid }), []);
  } finally {
    if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prior;
    rmSync(dir, { recursive: true, force: true });
  }
});

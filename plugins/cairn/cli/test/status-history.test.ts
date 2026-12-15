import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, mock, test } from 'node:test';
import { run } from '../src/main.ts';
import { readingOnce, git } from '../src/git.ts';
import { loadState, saveState } from '../src/state.ts';
import type { Phase, Task } from '../src/types.ts';
import { pd } from './plandir.ts';

const MIN = 60_000;
let repo: string;
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const task = (id: string, over: Partial<Task> = {}): Task => ({ id, name: id, covers: [], blockedBy: [], scope: [], complexity: 'standard', status: 'pending', fixRound: 0, ...over });
type Row = { state: { slug: string }; maxParallel?: number; reviewed?: string[] };
const status = () => run(['status', '--all'], repo).data as { plans: Row[]; history?: Record<string, { plans: number; tasks: Record<string, number[]> }> };

before(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-status-history-')));
  g(repo, 'init', '-q', '-b', 'main');
  mkdirSync(join(repo, '.cairn'), { recursive: true });
  writeFileSync(join(repo, '.cairn/config.json'), JSON.stringify({ test: 'true', maxParallel: 2 }));
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'init');
});
after(() => rmSync(repo, { recursive: true, force: true }));

/** Starts a plan and writes its state as given. */
function newPlan(slug: string, change: (s: ReturnType<typeof loadState>) => void) {
  const wt = run(['new', slug, '--level', 'standard', '--no-proofs', '--title', slug], repo).data!.worktree as string;
  const s = loadState(pd(wt, slug));
  change(s);
  saveState(pd(wt, slug), s);
}

function finished(slug: string, day: number) {
  newPlan(slug, (s) => {
    const t0 = Date.parse('2026-11-01T09:00:00.000Z') + day * 24 * 60 * MIN;
    const at = (m: number) => new Date(t0 + m * MIN).toISOString();
    s.created = at(0);
    s.stage = 'closed';
    s.stageHistory = [['execute', 0], ['verify', 30], ['review', 40], ['ship', 50], ['learn', 55], ['closed', 56]].map(([stage, m]) => ({ stage, at: at(m as number) })) as typeof s.stageHistory;
    s.phases = [{ id: 'p', name: 'p', status: 'done', tasks: [task('a', { status: 'done', startedAt: at(0), doneAt: at(12) }), task('b', { status: 'done', startedAt: at(12), doneAt: at(30) })] } as Phase];
  });
}

test('status --all: the history comes once enough plans finished, for the open plans\' levels, with each open plan\'s limits', () => {
  newPlan('open-plan', (s) => {
    s.stage = 'execute';
    s.phases = [{ id: 'p', name: 'p', status: 'in_progress', tasks: [task('plain'), task('risky-one', { risky: true, riskReason: 'money' }), task('big', { complexity: 'complex' })] } as Phase];
  });
  for (let i = 0; i < 4; i++) finished(`done-${i}`, i);
  assert.equal(status().history, undefined, 'four finished plans are too few');
  finished('done-4', 4);
  const all = status();
  assert.deepEqual(Object.keys(all.history!), ['standard']);
  assert.equal(all.history!.standard!.plans, 5);
  assert.deepEqual(all.history!.standard!.tasks.standard, [...Array(5).fill(12 * MIN), ...Array(5).fill(18 * MIN)]);
  const open = all.plans.find((p) => p.state.slug === 'open-plan')!;
  assert.equal(open.maxParallel, 2);
  assert.deepEqual(open.reviewed, ['risky-one', 'big'], 'at Standard only risky and complex tasks get their own review');
  assert.equal(all.plans.find((p) => p.state.slug === 'done-0')!.reviewed, undefined);
});

test('a config that does not parse leaves the list of plans readable', () => {
  const file = join(repo, '.cairn/config.json');
  const good = readFileSync(file, 'utf8');
  writeFileSync(file, '<<<<<<< HEAD\n{}');
  try {
    assert.ok(status().plans.length >= 6);
    assert.ok(status().history);
  } finally {
    writeFileSync(file, good);
  }
});

test('one plan whose own config does not parse says so on its row; the others still list', () => {
  const wt = (run(['status', '--all'], repo).data!.plans as { state: { slug: string }; worktree: string }[]).find((p) => p.state.slug === 'open-plan')!.worktree;
  const file = join(wt, '.cairn/config.json');
  const good = readFileSync(file, 'utf8');
  writeFileSync(file, '<<<<<<< HEAD\n{}');
  try {
    const rows = status().plans as (Row & { readyError?: string })[];
    assert.ok(rows.length >= 6);
    assert.match(rows.find((p) => p.state.slug === 'open-plan')!.readyError!, /not valid JSON/);
    assert.equal(rows.find((p) => p.state.slug === 'done-0')!.readyError, undefined);
  } finally {
    writeFileSync(file, good);
  }
});

test('readingOnce asks git each question once, and only while it runs', () => {
  const head = () => git(['rev-parse', 'HEAD'], repo);
  const first = head();
  readingOnce(() => {
    assert.equal(head(), first);
    g(repo, 'commit', '-q', '--allow-empty', '-m', 'meanwhile');
    assert.equal(head(), first, 'the answer already given');
  });
  assert.notEqual(head(), first, 'nothing is remembered afterwards');
});

test('status --all: closed plans carry only what the list shows, so a long history stays far under what the pane can read', () => {
  const line = { at: '2026-11-01T09:00:00.000Z', event: 'task report', detail: 'x'.repeat(1000) };
  for (let i = 0; i < 5; i++) {
    const { worktree } = (run(['status', '--all'], repo).data!.plans as { state: { slug: string }; worktree: string }[]).find((p) => p.state.slug === `done-${i}`)!;
    const s = loadState(pd(worktree, `done-${i}`));
    s.log = Array(1000).fill(line);
    saveState(pd(worktree, `done-${i}`), s);
  }
  const closed = (all = status()) => all.plans.filter((p) => p.state.slug.startsWith('done-')).map((p) => p.state as unknown as { log?: unknown[]; phases: { tasks: unknown[] }[] });
  assert.equal(closed()[0]!.log!.length, 1000, 'a plan closed today keeps its history');
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 48 * 60 * MIN });
  try {
    assert.ok(JSON.stringify(run(['status', '--all', '--full'], repo).data).length > 4 * 1024 * 1024, 'the fixture is past the limit');
    const all = status();
    assert.ok(JSON.stringify(all).length < 50_000);
    assert.ok(closed(all).every((s) => s.log === undefined));
    assert.deepEqual(closed(all)[0]!.phases[0]!.tasks[0], { id: 'a', name: 'a', status: 'done' });
    assert.ok((all.plans.find((p) => p.state.slug === 'open-plan')!.state as unknown as { log?: unknown }).log, 'an open plan keeps its log');
    assert.ok(all.history, 'the times still come from the full plans');
  } finally {
    mock.timers.reset();
  }
});

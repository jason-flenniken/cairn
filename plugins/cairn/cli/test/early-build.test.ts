import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { run } from '../src/main.ts';
import { ticketChains } from '../src/ready.ts';
import type { Phase } from '../src/types.ts';
import { Refusal } from '../src/util.ts';
import { pd } from './plandir.ts';

let repo: string;
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const write = (p: string, s: string) => {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, s);
};
const commit = (cwd: string, msg: string) => {
  g(cwd, 'add', '-A');
  g(cwd, 'commit', '-q', '-m', msg);
};
const ok = (cwd: string, ...argv: string[]) => run(argv, cwd);
const refused = (cwd: string, pattern: RegExp, ...argv: string[]) =>
  assert.throws(() => run(argv, cwd), (e: unknown) => e instanceof Refusal && pattern.test(e.message));
function asUser<T>(fn: () => T): T {
  const secret = randomBytes(16).toString('hex');
  mkdirSync(join(repo, '.git/cairn'), { recursive: true });
  writeFileSync(join(repo, '.git/cairn', `approver-${createHash('sha256').update(secret).digest('hex')}`), '1', { mode: 0o600 });
  process.env.CAIRN_APPROVER = secret;
  try {
    return fn();
  } finally {
    delete process.env.CAIRN_APPROVER;
  }
}
const byUser = (cwd: string, ...argv: string[]) => asUser(() => ok(cwd, ...argv));

const PRD = `# Shop PRD
## Problem
p
## Solution
s
## Requirements
- **FR-01** total. Check: total shown
- **FR-02** cart looks right. Check: cart screenshot matches
## Non-goals
- crypto
## Open questions
- [x] none
`;

const plan = (totalScope = 'src/total*') => `## Goal
g
## Architecture
a
## Phases
\`\`\`yaml cairn-tasks
phases:
  - id: core
    name: Core
    tasks:
      - { id: total, name: Total, covers: [FR-01], scope: ["${totalScope}"], ticket: Shop }
      - { id: cart, name: Cart, covers: [FR-02], scope: ["src/cart*"], ticket: Shop, blocked_by: [total] }
\`\`\`
`;

const PROOFS = `# Proofs
\`\`\`yaml cairn-proofs
proofs:
  - id: total
    covers: [FR-01]
    run: sh proofs/total.sh
    files: [proofs/total.sh]
  - id: cart
    covers: [FR-02]
    run: sh proofs/cart.sh
    files: [proofs/cart.sh]
    shots: [cart]
    look: the cart lists one item with its price
\`\`\`
`;

before(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-early-')));
  g(repo, 'init', '-q', '-b', 'main');
  write(join(repo, 'README.md'), 'hi\n');
  write(join(repo, '.cairn/config.json'), JSON.stringify({ test: 'true', maxParallel: 3 }));
  commit(repo, 'init');
});
after(() => rmSync(repo, { recursive: true, force: true }));

test('tasks start once the plan is loaded, merge only after the lock, and a fix in Check reruns only the proofs it was for', () => {
  const wt = ok(repo, 'new', 'shop', '--level', 'standard', '--title', 'Shop', '--proofs').data!.worktree as string;
  const dir = pd(wt, 'shop');
  const state = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  const task = (id: string) => state().phases[0].tasks.find((t: { id: string }) => t.id === id);
  ok(wt, 'decide', 'q', 'a');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), PRD);
  byUser(wt, 'approve', 'prd');
  ok(wt, 'advance');

  // The plan alone is enough: the first task starts in the Plan stage while the proofs are still being written.
  write(join(dir, 'plan.md'), plan());
  const planOnly = ok(wt, 'plan', 'load', '--plan-only');
  assert.match(planOnly.message, /Chained steps: Shop is 2 tasks in a row \(total → cart\)\. Fold them into one task/);
  assert.deepEqual(planOnly.data!.chained, [{ ticket: 'Shop', tasks: ['total', 'cart'] }]);
  assert.match(planOnly.message, /--plan-only\)\. Next: start the first tasks now/);
  const started = ok(wt, 'task', 'start', '--ready');
  assert.match(started.message, /Start: total /);
  assert.equal(state().stage, 'plan');
  assert.equal(task('total').earlyStart, true);
  assert.equal(task('cart').status, 'pending', 'a blocked task waits as in the build');
  const taskWt = task('total').worktree as string;
  const early = readFileSync(ok(wt, 'task', 'brief', 'total').data!.path as string, 'utf8');
  assert.match(early, /## Proofs this task answers for\n\nNot written yet/);

  // The proofs land and are loaded with the plan; the brief now lists them.
  write(join(wt, 'proofs/total.sh'), 'test -f src/total.txt\n');
  write(join(wt, 'proofs/cart.sh'), 'test -f src/cart.txt && cp src/cart.txt "$CAIRN_SHOTS/cart.png"\n');
  write(join(dir, 'proofs.md'), PROOFS);
  commit(wt, 'proofs');
  assert.match(ok(wt, 'plan', 'load').message, /start the first tasks now/);

  // The builder finishes first: nothing merges before the proofs are seen failing and locked.
  write(join(taskWt, 'src/total.txt'), '42\n');
  commit(taskWt, 'total');
  refused(wt, /can't merge yet: the proofs are not locked/, 'task', 'merge', 'total');

  // A reload may not move a task that is already being built.
  write(join(dir, 'plan.md'), plan('src/sum*'));
  refused(wt, /changes the scope or blockers of tasks that already started: total/, 'plan', 'load');
  write(join(dir, 'plan.md'), plan());
  ok(wt, 'plan', 'load');
  assert.equal(task('total').earlyStart, true, 'a reload keeps the mark');

  // The proof-writer fixes a proof, the proofs are seen failing, and the lock brings the fixed file to the builder.
  write(join(wt, 'proofs/total.sh'), 'test -f src/total.txt # fixed\n');
  commit(wt, 'proof fix');
  assert.match(ok(wt, 'prove').message, /0 of 2 pass/);
  const locked = ok(wt, 'advance');
  assert.equal(state().stage, 'execute');
  assert.match(locked.message, /Already building: total\./);
  assert.match(locked.message, /briefs now list the locked proofs: tell each builder still running \(total\) to read its brief again/);
  assert.match(readFileSync(join(taskWt, 'proofs/total.sh'), 'utf8'), /# fixed/);
  const relocked = readFileSync(join(wt, '.cairn/work/shop/briefs/total-build.md'), 'utf8');
  assert.match(relocked, /\*\*total\*\* \(FR-01\): `sh proofs\/total\.sh`/, 'the lock rewrote the early brief with its proofs');
  assert.doesNotMatch(relocked, /Not written yet/);
  // It started before its proofs existed: they run in its worktree before it may land.
  assert.equal(task('total').proofsLater, true);
  refused(wt, /started before its proofs were written and has not run them/, 'task', 'merge', 'total');
  assert.match(ok(taskWt, 'prove', '--here', '--task', 'total').message, /1 of 1 pass/);
  assert.equal(task('total').proofsLater, undefined);
  ok(wt, 'task', 'merge', 'total');

  const cartWt = ok(wt, 'task', 'start', 'cart').data!.worktree as string;
  assert.equal(task('cart').earlyStart, undefined);
  write(join(cartWt, 'src/cart.txt'), 'png\n');
  commit(cartWt, 'cart');
  ok(wt, 'task', 'merge', 'cart');
  ok(wt, 'phase', 'finish');
  assert.equal(state().stage, 'verify');
  assert.equal(state().buildEnd, g(wt, 'rev-parse', 'HEAD~1'), 'the commit the build ended on, before cairn recorded the move');

  // A proof that has not passed since the build ended still blocks.
  ok(wt, 'test');
  ok(wt, 'evidence', 'verify', 'pass', '--note', 'green');
  refused(wt, /proofs do not show the end state: total is red/, 'advance');

  // One proof is red in Check. The fix reruns that one; the other, green since the build ended, is left alone.
  g(wt, 'rm', '-q', 'src/cart.txt');
  commit(wt, 'a break');
  assert.match(ok(wt, 'prove').message, /1 of 2 pass/);
  write(join(wt, 'src/cart.txt'), 'png\n');
  commit(wt, 'the fix');
  const rerun = ok(wt, 'prove', '--failed');
  assert.match(rerun.message, /1 of 1 pass/);
  assert.match(rerun.message, /total {2}not failing, not re-run/);
  ok(wt, 'test');
  ok(wt, 'evidence', 'verify', 'pass', '--note', 'green');
  refused(wt, /cart is unjudged/, 'advance');
  ok(wt, 'prove', 'judge', 'cart', 'pass');
  assert.match(ok(wt, 'prove', 'list').message, /total {2}stale: the code changed since it ran/);
  ok(wt, 'advance');
  assert.equal(state().stage, 'review');

  // Ship's one full run still sees it: --unproven picks the stale proof up.
  assert.match(ok(wt, 'prove', '--unproven').message, /1 of 1 pass/);
});

test('ticketChains: steps of one ticket in a row are reported, side-by-side ones are not', () => {
  const t = (id: string, key: string, blockedBy: string[] = []) => ({ id, name: id, covers: [], blockedBy, scope: [`src/${id}/**`], complexity: 'standard', status: 'pending', fixRound: 0, issue: key });
  const phases = [{ id: 'p', name: 'P', status: 'pending', tasks: [t('a1', 'A'), t('a2', 'A', ['a1']), t('a3', 'A', ['a2']), t('b1', 'B'), t('b2', 'B'), t('c1', 'C', ['a3'])] }] as unknown as Phase[];
  assert.deepEqual(ticketChains(phases), [{ ticket: 'A', tasks: ['a1', 'a2', 'a3'] }]);
});

import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { after, before, test } from 'node:test';
import { bashVerdict } from '../../hooks/mod/guard-rules.ts';
import { parseProofs } from '../src/endproofs.ts';
import { commitPath } from '../src/git.ts';
import { run } from '../src/main.ts';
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
const refusedByUser = (cwd: string, pattern: RegExp, ...argv: string[]) => asUser(() => refused(cwd, pattern, ...argv));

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

const PLAN = `## Goal
g
## Architecture
a
## Phases
\`\`\`yaml cairn-tasks
phases:
  - id: core
    name: Core
    tasks:
      - { id: total, name: Total, covers: [FR-01], scope: ["src/total*"] }
      - { id: cart, name: Cart, covers: [FR-02], scope: ["src/cart*"] }
\`\`\`
`;

const proofsMd = (withCart = true) => `# Proofs
\`\`\`yaml cairn-proofs
proofs:
  - id: total
    covers: [FR-01]
    run: sh proofs/total.sh
    files: [proofs/total.sh]
${withCart ? `  - id: cart
    covers: [FR-02]
    run: sh proofs/cart.sh
    files: [proofs/cart.sh]
    shots: [cart]
    look: the cart lists one item with its price
` : ''}\`\`\`
`;

before(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-proofs-')));
  g(repo, 'init', '-q', '-b', 'main');
  write(join(repo, 'README.md'), 'hi\n');
  write(join(repo, '.cairn/config.json'), JSON.stringify({ test: 'true', maxParallel: 3 }));
  commit(repo, 'init');
});
after(() => rmSync(repo, { recursive: true, force: true }));

test('a Standard plan raised to Polished after its plan loaded, before any task started, needs its proofs before the build', () => {
  const wt = ok(repo, 'new', 'raised', '--level', 'standard', '--title', 'Raised').data!.worktree as string;
  const dir = pd(wt, 'raised');
  const state = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  assert.equal(state().endProofs, undefined);
  ok(wt, 'decide', 'q', 'a');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), PRD);
  byUser(wt, 'approve', 'prd');
  ok(wt, 'advance');
  write(join(dir, 'plan.md'), PLAN);
  ok(wt, 'plan', 'load');
  assert.match(byUser(wt, 'level', 'polished').message, /Proofs are on/);
  assert.equal(state().endProofs.required, true);
  refused(wt, /proofs\.md does not exist/, 'plan', 'load');
  refused(wt, /proofs/, 'advance');
});

test('proofs: required before the build, seen red, locked at the advance, add-only, and green before check and ship', () => {
  const wt = ok(repo, 'new', 'shop', '--level', 'standard', '--title', 'Shop', '--proofs').data!.worktree as string;
  const dir = pd(wt, 'shop');
  const state = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  assert.equal(state().endProofs.required, true);
  ok(wt, 'decide', 'q', 'a');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), PRD);
  byUser(wt, 'approve', 'prd');
  ok(wt, 'advance');
  write(join(dir, 'plan.md'), PLAN);

  // No proofs, or proofs that leave a requirement uncovered, do not load.
  refused(wt, /proofs\.md does not exist/, 'plan', 'load');
  write(join(dir, 'proofs.md'), proofsMd(false));
  refused(wt, /file proofs\/total\.sh does not exist/, 'plan', 'load');
  write(join(wt, 'proofs/total.sh'), 'test -f src/total.txt\n');
  write(join(wt, 'proofs/cart.sh'), 'test -f src/cart.txt && cp src/cart.txt "$CAIRN_SHOTS/cart.png"\n');
  commit(wt, 'proofs');
  refused(wt, /no proof covers FR-02/, 'plan', 'load');
  write(join(dir, 'proofs.md'), proofsMd());
  ok(wt, 'plan', 'load');

  // A proof has to be seen failing before the build, or it proves nothing.
  refused(wt, /total has not been seen failing/, 'advance');
  write(join(wt, 'proofs/cart.sh'), 'test -f src/cart.txt && cp src/cart.txt "$CAIRN_SHOTS/cart.png" # edited\n');
  const red = ok(wt, 'prove');
  refused(wt, /proof files are not committed on the plan branch: proofs\/cart\.sh/, 'advance');
  commit(wt, 'proof edit');
  assert.match(red.message, /0 of 2 pass/);
  assert.match(red.message, /total {2}FAIL/);
  // A proof already seen failing on these files is not run again before the build; naming it runs it.
  const again = ok(wt, 'prove');
  assert.match(again.message, /nothing to run/);
  assert.match(again.message, /total {2}already seen failing, not re-run/);
  assert.match(ok(wt, 'prove', 'total').message, /0 of 1 pass/);
  // The log and screenshots land in the plan's work folder, which the guards let agents read (not .git/cairn).
  const total = (red.data!.results as { id: string; log: string }[]).find((r) => r.id === 'total')!;
  assert.equal(total.log, join(wt, '.cairn', 'work', 'shop', 'proofs', 'total', 'run.log'));
  assert.equal(bashVerdict(`cat ${total.log}`).deny, undefined, 'the guard lets a session read a red proof\'s log');
  // No stop for the user: the pane and the menu offer nothing, and the advance locks the proofs.
  const row = (ok(repo, 'status', '--all').data!.plans as { state: { slug: string }; ready?: { kind: string } }[]).find((r) => r.state.slug === 'shop');
  assert.equal(row?.ready, undefined, 'status --all offers nothing: the plan needs no approval');
  assert.ok(state().endProofs.list.every((p: { lock?: string }) => !p.lock), 'not locked before the advance');
  ok(wt, 'advance');
  assert.ok(state().endProofs.list.every((p: { lock?: string }) => p.lock), 'every proof is locked at the advance');
  assert.equal(state().approvals.plan.via, 'agent');

  // The build brief names the proofs the task answers for, read-only.
  const taskWt = ok(wt, 'task', 'start', 'total').data!.worktree as string;
  const brief = readFileSync(ok(wt, 'task', 'brief', 'total').data!.path as string, 'utf8');
  assert.match(brief, /## Proofs this task answers for/);
  assert.match(brief, /\*\*total\*\* \(FR-01\): `sh proofs\/total\.sh`/);
  assert.doesNotMatch(brief, /\*\*cart\*\*/);

  // Editing a locked proof file refuses the merge; restoring it lets the merge through.
  write(join(taskWt, 'src/total.txt'), '42\n');
  write(join(taskWt, 'proofs/total.sh'), 'true\n');
  commit(taskWt, 'total, and a weakened proof');
  const here = ok(taskWt, 'prove', '--here', '--task', 'total');
  assert.match(here.message, /not recorded/);
  refused(wt, /changes locked proof files: proofs\/total\.sh/, 'task', 'merge', 'total');
  g(taskWt, 'checkout', 'feature/shop', '--', 'proofs/total.sh');
  commit(taskWt, 'restore the proof');
  ok(wt, 'task', 'merge', 'total');

  const cartWt = ok(wt, 'task', 'start', 'cart').data!.worktree as string;
  write(join(cartWt, 'src/cart.txt'), 'png\n');
  commit(cartWt, 'cart');
  ok(wt, 'task', 'merge', 'cart');
  ok(wt, 'phase', 'finish');
  assert.equal(state().stage, 'verify', 'the last phase finishing moves the plan to check');

  // Check can't be left until every proof is green and the screenshots are judged.
  ok(wt, 'test');
  ok(wt, 'evidence', 'verify', 'pass', '--note', 'green');
  refused(wt, /proofs do not show the end state: total is red/, 'advance');
  assert.match(ok(wt, 'prove').message, /2 of 2 pass/);
  refused(wt, /cart is unjudged/, 'advance');
  ok(wt, 'prove', 'judge', 'cart', 'pass');
  ok(wt, 'advance');
  assert.equal(state().stage, 'review');

  // New code after a run makes the proofs stale.
  write(join(wt, 'src/other.txt'), 'x\n');
  commit(wt, 'more code');
  assert.match(ok(wt, 'prove', 'list').message, /total {2}stale: the code changed since it ran/);

  // Proofs are add-only: an existing id is refused, a new one is locked and listed.
  write(join(wt, 'proofs/empty-cart.sh'), 'true\n');
  commit(wt, 'extra proof');
  refused(wt, /proofs are add-only/, 'prove', 'add', 'total', '--covers', 'FR-01', '--run', 'true', '--files', 'proofs/empty-cart.sh');
  ok(wt, 'prove', 'add', 'empty-cart', '--covers', 'FR-02', '--run', 'sh proofs/empty-cart.sh', '--files', 'proofs/empty-cart.sh', '--note', 'an empty cart was unchecked');
  const added = state().endProofs.list.find((p: { id: string }) => p.id === 'empty-cart');
  assert.ok(added.lock && added.added);
  ok(wt, 'prove');
  ok(wt, 'prove', 'judge', 'cart', 'pass');
  assert.match(ok(wt, 'prove', 'list').message, /3 of 3 green/);
});

test('parseProofs: not provable needs a reason, deferred requirements need no proof, shots need a look', () => {
  const prd = PRD.replace('## Non-goals', '- **FR-03** docs read clearly. Check: a reader agrees\n- **FR-04** later. Check: x\n## Non-goals');
  const plan = `${PLAN}\n## Deferred requirements\n- FR-04: next plan\n`;
  const md = (extra: string) => `\`\`\`yaml cairn-proofs\nproofs:\n  - id: a\n    covers: [FR-01, FR-02]\n    run: "true"\n    files: [README.md]\n${extra}\`\`\`\n`;
  assert.deepEqual(parseProofs(md('') + '## Not provable\n- FR-03: wording is a judgment call\n', prd, plan, repo).problems, []);
  assert.match(parseProofs(md(''), prd, plan, repo).problems.join(), /no proof covers FR-03/);
  assert.match(parseProofs(md('') + '## Not provable\n- FR-03:\n', prd, plan, repo).problems.join(), /FR-03 is listed as not provable with no reason/);
  assert.match(parseProofs(md('    shots: [cart]\n'), prd, plan, repo).problems.join(), /needs `look`/);
  assert.match(parseProofs(md('    expect: fail\n'), prd, plan, repo).problems.join(), /`expect` can only be "pass"/);
  assert.match(parseProofs(md('').replace('README.md', '../etc/passwd'), prd, plan, repo).problems.join(), /must be a path inside the repo/);
});

test('proofs follow the level at the start; --proofs or --no-proofs override it, never the repo default', () => {
  const st = (wt: string, slug: string) => JSON.parse(readFileSync(join(pd(wt, slug), 'state.json'), 'utf8'));
  const mvp = ok(repo, 'new', 'tiny', '--level', 'mvp', '--proofs');
  assert.match(mvp.message, /Proofs: on/);
  assert.equal(mvp.data!.proofs, true);
  assert.equal(st(mvp.data!.worktree as string, 'tiny').endProofs.required, true, 'an MVP plan can opt in');
  const off = ok(repo, 'new', 'plain', '--level', 'standard', '--no-proofs');
  assert.equal(off.data!.proofs, false);
  assert.equal(st(off.data!.worktree as string, 'plain').endProofs, undefined);
  assert.throws(() => ok(repo, 'new', 'both', '--level', 'standard', '--proofs', '--no-proofs'), /not both/);
  assert.equal(ok(repo, 'new', 'fixit', '--track', 'fix', '--proofs').data!.proofs, null, 'a fix plan has no proofs: its repro is the proof');

  write(join(repo, '.cairn/config.json'), JSON.stringify({ test: 'true', maxParallel: 3, proofs: 'on' }));
  commit(repo, 'proofs on by default');
  assert.equal(ok(repo, 'new', 'dflt', '--level', 'standard').data!.proofs, false, 'the repo default no longer answers for the user');
  assert.equal(ok(repo, 'new', 'pol', '--level', 'polished').data!.proofs, true, 'Polished proves its end state');
  assert.equal(ok(repo, 'new', 'optout', '--level', 'polished', '--no-proofs').data!.proofs, false);
});

test('a locked proof that is itself wrong is never retired: a replacement stands beside it and the red one is passed with --not-done', () => {
  const wt = ok(repo, 'new', 'retire', '--level', 'standard', '--title', 'Retire', '--proofs').data!.worktree as string;
  const dir = pd(wt, 'retire');
  const state = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  ok(wt, 'decide', 'q', 'a');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), PRD);
  byUser(wt, 'approve', 'prd');
  ok(wt, 'advance');
  write(join(dir, 'plan.md'), PLAN.replace('{ id: cart, name: Cart, covers: [FR-02], scope: ["src/cart*"] }', '{ id: cart, name: Cart, covers: [FR-02], scope: ["src/cart*"] }'));
  write(join(dir, 'proofs.md'), `# Proofs
\`\`\`yaml cairn-proofs
proofs:
  - id: wrong
    covers: [FR-01, FR-02]
    run: sh proofs/wrong.sh
    files: [proofs/wrong.sh]
  - id: other
    covers: [FR-02]
    run: sh proofs/other.sh
    files: [proofs/other.sh]
\`\`\`
`);
  write(join(wt, 'proofs/wrong.sh'), 'test -f src/never.txt\n');
  write(join(wt, 'proofs/other.sh'), 'test -f src/cart.txt\n');
  commit(wt, 'proofs');
  ok(wt, 'plan', 'load');
  ok(wt, 'prove');
  ok(wt, 'advance');
  for (const t of ['total', 'cart']) {
    const tw = ok(wt, 'task', 'start', t).data!.worktree as string;
    write(join(tw, `src/${t}.txt`), 'x\n');
    commit(tw, t);
    ok(wt, 'task', 'merge', t);
  }
  ok(wt, 'phase', 'finish');
  assert.equal(state().stage, 'verify');
  ok(wt, 'test');
  ok(wt, 'evidence', 'verify', 'pass', '--note', 'green');
  refused(wt, /proofs do not show the end state: wrong is red/, 'advance');

  write(join(wt, 'proofs/fixed.sh'), 'test -f src/total.txt && test -f src/cart.txt\n');
  // The corrected proof is added beside it; the wrong one stays red and blocks the advance until it is passed as not done.
  commit(wt, 'a corrected proof');
  ok(wt, 'prove', 'add', 'fixed', '--covers', 'FR-01,FR-02', '--run', 'sh proofs/fixed.sh', '--files', 'proofs/fixed.sh', '--note', 'wrong checks a file that never exists');
  ok(wt, 'prove');
  // A locked proof is part of the goal: retire is always refused, however it is asked for.
  assert.throws(
    () => ok(wt, 'prove', 'retire', 'wrong', '--replaced-by', 'fixed', '--override', 'the check looks for a file that never exists'),
    (e: unknown) => e instanceof Refusal && /does not retire it/.test(e.message) && e.fixes.some((f) => /--not-done/.test(f)),
  );
  assert.equal(state().endProofs.list.find((p: { id: string }) => p.id === 'wrong').retired, undefined);

  const list = ok(wt, 'prove', 'list').message;
  assert.match(list, /wrong {2}red/);
  assert.match(list, /fixed {2}green/);
  refused(wt, /proofs do not show the end state: wrong is red/, 'advance');
  refused(wt, /proofs do not show the end state: wrong is red/, 'advance', '--call', 'a call does not pass a what check');
  ok(wt, 'advance', '--not-done', 'wrong looks for a file that never exists; fixed checks both requirements correctly');
  assert.equal(state().stage, 'review');
  assert.equal(state().notDone.length, 1);
  assert.match(state().notDone[0].what, /proofs do not show the end state: wrong is red/);
  assert.equal(state().endProofs.list.find((p: { id: string }) => p.id === 'wrong').retired, undefined, 'the wrong proof stays');
  assert.match(ok(wt, 'pr', 'body').message, /## Not done \(\d+\)[\s\S]*Proof: wrong is red/);
});

const SPEED_PRD = `# Speed PRD
## Problem
p
## Solution
s
## Requirements
- **FR-01** one. Check: one
- **FR-02** two. Check: two
## Non-goals
- none
## Open questions
- [x] none
`;
const SPEED_PLAN = `## Goal
g
## Architecture
a
## Phases
\`\`\`yaml cairn-tasks
phases:
  - id: core
    name: Core
    tasks:
      - { id: one, name: One, covers: [FR-01], scope: ["src/one*"] }
      - { id: two, name: Two, covers: [FR-02], scope: ["src/two*"] }
\`\`\`
`;

/** A plan in the plan stage with two proofs written and committed, not yet loaded. `out` is a file the proofs append to. */
function speedPlan(slug: string, extra = ''): { wt: string; dir: string; out: string; state: () => any } {
  const wt = ok(repo, 'new', slug, '--level', 'standard', '--title', slug, '--proofs').data!.worktree as string;
  const dir = pd(wt, slug);
  const out = join(repo, `${slug}.out`);
  ok(wt, 'decide', 'q', 'a');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), SPEED_PRD);
  byUser(wt, 'approve', 'prd');
  ok(wt, 'advance');
  write(join(dir, 'plan.md'), SPEED_PLAN);
  write(join(dir, 'proofs.md'), `# Proofs
\`\`\`yaml cairn-proofs
proofs:
  - id: one
    covers: [FR-01]
    run: sh proofs/one.sh
    files: [proofs/one.sh]
${extra}  - id: two
    covers: [FR-02]
    run: sh proofs/two.sh
    files: [proofs/two.sh]
\`\`\`
`);
  for (const n of ['one', 'two']) write(join(wt, `proofs/${n}.sh`), `echo "${n} red=\${CAIRN_PROOF_RED:-0} port=$CAIRN_PORT" >> ${out}; test -f src/${n}.txt\n`);
  commit(wt, 'proofs');
  return { wt, dir, out, state: () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) };
}
const lines = (f: string) => readFileSync(f, 'utf8').trim().split('\n');

test("a proof run gets its worktree's own port, and short waits only while a new proof is being seen failing", () => {
  const { wt, out } = speedPlan('ports');
  ok(wt, 'plan', 'load');
  ok(wt, 'prove');
  const planRun = lines(out);
  assert.equal(planRun.length, 2);
  assert.ok(planRun.every((l) => / red=1 port=4\d{4}$/.test(l)), 'the red check runs with CAIRN_PROOF_RED and a port');
  const planPort = planRun[0].split('port=')[1];
  ok(wt, 'advance');

  const taskWt = ok(wt, 'task', 'start', 'one').data!.worktree as string;
  ok(taskWt, 'prove', '--here', '--task', 'one');
  ok(taskWt, 'prove', '--here', '--task', 'one');
  const [a, b] = lines(out).slice(2);
  assert.match(a, /^one red=0 port=4\d{4}$/, "the build runs with the proof's real waits");
  assert.equal(a, b, 'the port is the same on every run of one worktree');
  assert.notEqual(a.split('port=')[1], planPort, "a task worktree does not share the plan worktree's port");
  // Each worktree's unrecorded run has its own folder, so two builders never delete each other's log.
  assert.match((ok(taskWt, 'prove', '--here', 'one').data!.results as { log: string }[])[0].log, /proofs\/here-[^/]+-one\/run\.log$/);
});

test('prove --unproven runs only the proofs that are not green', () => {
  const { wt, out } = speedPlan('unproven');
  ok(wt, 'plan', 'load');
  ok(wt, 'prove');
  ok(wt, 'advance');
  for (const t of ['one', 'two']) {
    const tw = ok(wt, 'task', 'start', t).data!.worktree as string;
    write(join(tw, `src/${t}.txt`), 'x\n');
    commit(tw, t);
    ok(wt, 'task', 'merge', t);
  }
  ok(wt, 'phase', 'finish');
  assert.match(ok(wt, 'prove').message, /2 of 2 pass/);
  const before = lines(out).length;
  const none = ok(wt, 'prove', '--unproven');
  assert.match(none.message, /nothing to run/);
  assert.match(none.message, /one {2}green on this code, not re-run/);
  assert.equal(lines(out).length, before);
  // One proof goes red: only that one runs again.
  rmSync(join(wt, 'src/two.txt'));
  commit(wt, 'break two');
  ok(wt, 'prove');
  write(join(wt, 'src/two.txt'), 'x\n');
  commit(wt, 'mend two');
  ok(wt, 'prove', 'one');
  const mark = lines(out).length;
  const retry = ok(wt, 'prove', '--unproven');
  assert.match(retry.message, /1 of 1 pass/);
  assert.deepEqual(lines(out).slice(mark).map((l) => l.split(' ')[0]), ['two']);
});

test('prove add --corrects marks a locked proof as known wrong: left out of runs, named in the brief, still red at the check', () => {
  const { wt, out, state } = speedPlan('replaces');
  // "one" is wrong: it looks for a file the build never writes.
  write(join(wt, 'proofs/one.sh'), `echo "one" >> ${out}; test -f src/never.txt\n`);
  commit(wt, 'a wrong proof');
  ok(wt, 'plan', 'load');
  ok(wt, 'prove');
  ok(wt, 'advance');
  write(join(wt, 'proofs/one-fixed.sh'), `echo "one-fixed" >> ${out}; test -f src/one.txt\n`);
  commit(wt, 'a corrected proof');
  const add = (...more: string[]) => ['prove', 'add', 'one-fixed', '--run', 'sh proofs/one-fixed.sh', '--files', 'proofs/one-fixed.sh', ...more];
  refused(wt, /no proof nope/, ...add('--covers', 'FR-01', '--corrects', 'nope', '--note', 'n'));
  refused(wt, /does not cover FR-01, which one covers/, ...add('--covers', 'FR-02', '--corrects', 'one', '--note', 'n'));
  refused(wt, /say what is wrong with one/, ...add('--covers', 'FR-01', '--corrects', 'one'));
  assert.match(ok(wt, ...add('--covers', 'FR-01', '--corrects', 'one', '--note', 'looks for a file the build never writes')).message, /one stays as it is and stays red/);
  assert.equal(state().endProofs.list.find((p: { id: string }) => p.id === 'one-fixed').added.corrects, 'one');
  assert.equal(state().endProofs.list.find((p: { id: string }) => p.id === 'one').retired, undefined);

  // The builder's brief points at the corrected proof.
  ok(wt, 'task', 'start', 'one');
  const brief = readFileSync(ok(wt, 'task', 'brief', 'one').data!.path as string, 'utf8');
  assert.match(brief, /\*\*one\*\*[^\n]*\n {2}Known wrong: looks for a file the build never writes\. It stays red; \*\*one-fixed\*\* checks the same requirements correctly/);
  assert.match(brief, /once the work looks done/);
  assert.match(brief, /Wrong proof: <old-id>/);

  // A run that names no proof leaves the wrong one out; naming it still runs it.
  const mark = lines(out).length;
  const all = ok(wt, 'prove');
  assert.match(all.message, /one {2}known wrong, replaced by one-fixed: not run/);
  assert.deepEqual(lines(out).slice(mark).map((l) => l.split(' ')[0]).sort(), ['one-fixed', 'two']);
  ok(wt, 'prove', 'one');
  assert.equal(lines(out).pop(), 'one');
  // It is still part of the goal: red, and listed.
  assert.match(ok(wt, 'prove', 'list').message, /one {2}red/);
});

test('a proof is stopped at its time limit and recorded as timed out; a run that names none of its files is warned about at load', () => {
  const { wt, state } = speedPlan('limits', `  - id: slow
    covers: [FR-01]
    run: sleep 20
    files: [proofs/one.sh]
    timeout: 0.02
`);
  const loaded = ok(wt, 'plan', 'load');
  assert.match(loaded.message, /Warning: proof "slow": `run` names none of its files \(proofs\/one\.sh\)/);
  assert.doesNotMatch(loaded.message, /Warning: proof "one"/);
  const started = Date.now();
  const r = ok(wt, 'prove', 'slow');
  assert.ok(Date.now() - started < 15_000, 'the run was stopped');
  assert.match(r.message, /slow {2}FAIL[^\n]*timed out after 0\.02 min/);
  assert.equal(state().endProofs.list.find((p: { id: string }) => p.id === 'slow').last.result, 'fail');
  // A timeout that is not a number of minutes does not load.
  assert.ok(parseProofs('```yaml cairn-proofs\nproofs:\n  - { id: a, covers: [FR-01], run: sh a.sh, files: [README.md], timeout: soon }\n```\n', SPEED_PRD, SPEED_PLAN, repo).problems.some((x) => /`timeout` must be a number of minutes/.test(x)));
});

test('the proof-writer, the builder and the procedures carry the UI proof rules and the faster proof runs', () => {
  const doc = (p: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', p), 'utf8');
  const rules = doc('references/ui-proofs.md');
  for (const want of [/CAIRN_PORT/, /CAIRN_PROOF_RED/, /reuseExistingServer: !!process.env.CAIRN_SERVER/, /getByRole\('link', \{ name: title, exact: true \}\)/, /storageState/, /strict-mode violation/, /Never filter by a bare word/, /networkidle/, /goBack/, /fullPage/, /Never stop a server by name or port/, /click the named button/])
    assert.match(rules, want);
  assert.match(doc('agents/proof-writer.md'), /references\/ui-proofs\.md/);
  const builder = doc('agents/implementer.md');
  assert.match(builder, /Run them once the work looks done/);
  assert.match(builder, /Wrong proof: <old-id>/);
  assert.match(builder, /never stop a process by name or port/);
  assert.match(doc('procedures/execute.md'), /cairn prove add <new-id>[^\n]*--corrects <old-id>/);
  assert.match(doc('procedures/verify.md'), /cairn prove --unproven/);
  assert.match(doc('procedures/ship.md'), /cairn prove --unproven/);
  assert.match(doc('procedures/review.md'), /Do not run the proofs here/);
  assert.match(doc('references/cli.md'), /proofTimeoutMinutes/);
  assert.match(doc('references/cli.md'), /`proofSetup`/);
  assert.match(doc('references/cli.md'), /`proofServer`/);
  for (const p of ['procedures/verify.md', 'procedures/ship.md', 'agents/proof-writer.md']) assert.match(doc(p), /run_in_background: true[^\n]*Never wrap it in `timeout`/, p);
});

test('proof runs of one plan take turns across its worktrees', async () => {
  const { wt, out } = speedPlan('turns');
  for (const n of ['one', 'two']) write(join(wt, `proofs/${n}.sh`), `echo "start ${n}" >> ${out}; sleep 1; echo "end ${n}" >> ${out}; false\n`);
  commit(wt, 'slow proofs');
  ok(wt, 'plan', 'load');
  ok(wt, 'prove');
  ok(wt, 'advance');
  writeFileSync(out, '');
  const wts = ['one', 'two'].map((t) => ok(wt, 'task', 'start', t).data!.worktree as string);
  const main = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main.ts');
  const cli = (cwd: string, id: string) => promisify(execFile)(process.execPath, [main, 'prove', '--here', id], { cwd, env: { ...env, CAIRN_HOST: 'local' } }).catch((e) => e);
  await Promise.all([cli(wts[0], 'one'), cli(wts[1], 'two')]);
  assert.deepEqual(lines(out).map((l) => l.split(' ')[0]), ['start', 'end', 'start', 'end'], 'the second run waited for the first');
});

/** The worktree's config, with extra keys, written where `cairn prove` reads it. */
const withConfig = (wt: string, extra: Record<string, unknown>) =>
  write(join(wt, '.cairn/config.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(wt, '.cairn/config.json'), 'utf8')), ...extra }));
const portOf = (out: string) => Number(lines(out).find((l) => l.includes('port='))!.split('port=')[1]);

test('proofSetup runs once and proofServer starts once for the whole run, is shared, and is stopped after the last proof', () => {
  const { wt, out, dir } = speedPlan('shared-server');
  const serve = `node -e "require('http').createServer((q,s)=>s.end('ok')).listen(+process.env.CAIRN_PORT)"`;
  withConfig(wt, { proofSetup: `echo "setup port=$CAIRN_PORT" >> ${out}`, proofServer: `echo "server" >> ${out}; exec ${serve}` });
  for (const n of ['one', 'two'])
    write(join(wt, `proofs/${n}.sh`), `curl -sf http://localhost:$CAIRN_PORT >/dev/null && echo "${n} server=$CAIRN_SERVER" >> ${out}; test -f src/${n}.txt\n`);
  commit(wt, 'proofs on a shared server');
  // Not opted in: proofs written to start their own server would find the port taken, so none is started.
  assert.match(ok(wt, 'plan', 'load').message, /Warning: the config has proofServer, but proofs\.md does not say `server: shared`/);
  const alone = ok(wt, 'prove', 'one');
  assert.match(alone.message, /proofServer was not started: this plan's proofs\.md does not say `server: shared`/);
  assert.deepEqual(lines(out).map((l) => l.split(' ')[0]), ['setup'], 'setup still runs; no server, so the proof could not reach one');
  writeFileSync(out, '');
  const pmd = join(dir, 'proofs.md');
  writeFileSync(pmd, readFileSync(pmd, 'utf8').replace('proofs:\n', 'server: shared\nproofs:\n'));
  assert.doesNotMatch(ok(wt, 'plan', 'load').message, /server: shared/);
  const r = ok(wt, 'prove', 'one', 'two');
  assert.deepEqual(lines(out).map((l) => l.split(' ')[0]), ['setup', 'server', 'one', 'two'], 'setup and server once, before the proofs');
  assert.ok(lines(out).filter((l) => /^(one|two) /.test(l)).every((l) => l.endsWith('server=1')), 'each proof reached the shared server and was told so');
  assert.match(r.message, /Setup ran once/);
  assert.match(r.message, /One app server on port \d+ for every proof/);
  assert.match(r.message, /one {2}FAIL {2}\d+s/, 'each line says how long the proof took');
  const port = portOf(out);
  assert.equal(execFileSync('sh', ['-c', `lsof -nP -t -iTCP:${port} -sTCP:LISTEN || true`], { encoding: 'utf8' }).trim(), '', 'the server is gone after the run');
});

test('a failing proofSetup stops the run before any proof runs', () => {
  const { wt, out, state } = speedPlan('setup-fails');
  withConfig(wt, { proofSetup: 'echo "the stack is down"; exit 3' });
  ok(wt, 'plan', 'load');
  assert.throws(() => ok(wt, 'prove'), /proof setup \(.*\) failed with exit 3; no proof ran\.\nthe stack is down/);
  assert.throws(() => readFileSync(out, 'utf8'), 'no proof ran');
  assert.equal(state().endProofs.list.find((p: { id: string }) => p.id === 'one').last, undefined);
});

test('a server an earlier run left on the worktree port is stopped before the run', async () => {
  const { wt, out } = speedPlan('stale-port');
  ok(wt, 'plan', 'load');
  ok(wt, 'prove', 'one');
  const port = portOf(out);
  const listen = async (cwd: string) => {
    const c = execFile(process.execPath, ['-e', `require('http').createServer((q,s)=>s.end()).listen(${port})`], { cwd });
    for (let i = 0; i < 50 && !execFileSync('sh', ['-c', `lsof -nP -t -iTCP:${port} -sTCP:LISTEN || true`], { encoding: 'utf8' }).trim(); i++) await new Promise((r) => setTimeout(r, 100));
    return c;
  };
  // A listener from another folder may be another worktree's server on the same port: never stopped, the run refused.
  const other = await listen(tmpdir());
  assert.throws(() => ok(wt, 'prove', 'one'), new RegExp(`port ${port}, this worktree's proof port, is held by pid ${other.pid}, which runs outside this worktree`));
  other.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 300));
  const stale = await listen(wt);
  const r = ok(wt, 'prove', 'one');
  assert.match(r.message, new RegExp(`Freed port ${port}: stopped what an earlier run left on it \\(pid ${stale.pid}\\)`));
  await new Promise((r) => setTimeout(r, 200));
  assert.notEqual(stale.exitCode ?? stale.signalCode, null, 'the leftover server was stopped');
});

test('a run stopped partway keeps the results of the proofs that finished', async () => {
  const { wt, out, state } = speedPlan('stopped-run');
  write(join(wt, 'proofs/two.sh'), `echo "two" >> ${out}; sleep 30\n`);
  commit(wt, 'a slow proof');
  ok(wt, 'plan', 'load');
  const main = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main.ts');
  const child = execFile(process.execPath, [main, 'prove'], { cwd: wt, env: { ...env, CAIRN_HOST: 'local' } });
  for (let i = 0; i < 100 && !readFileSync(out, { encoding: 'utf8', flag: 'a+' }).includes('two'); i++) await new Promise((r) => setTimeout(r, 100));
  child.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 200));
  const one = state().endProofs.list.find((p: { id: string }) => p.id === 'one');
  assert.equal(one.last?.result, 'fail', 'the first proof was saved before the run was stopped');
  assert.ok(one.seenRed, 'and seen failing');
  assert.equal(state().endProofs.list.find((p: { id: string }) => p.id === 'two').last, undefined);
  // The killed run's lock is taken over at once: its owner is gone.
  write(join(wt, 'proofs/two.sh'), `echo "two" >> ${out}; false\n`);
  const t0 = Date.now();
  ok(wt, 'prove', 'two');
  assert.ok(Date.now() - t0 < 10_000, `the next run did not wait out the dead run's lock (${Date.now() - t0} ms)`);
});

test('proofs and plan written side by side: prove load before plan.md, plan load --plan-only, one full load keeps the red runs', () => {
  const wt = ok(repo, 'new', 'side', '--level', 'standard', '--title', 'Side', '--proofs').data!.worktree as string;
  const dir = pd(wt, 'side');
  const state = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  ok(wt, 'decide', 'q', 'a');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), PRD);
  byUser(wt, 'approve', 'prd');
  ok(wt, 'advance');

  // The proof-writer loads its proofs with no plan.md yet; a requirement it leaves uncovered is only a warning.
  write(join(wt, 'proofs/total.sh'), 'test -f src/total.txt\n');
  write(join(wt, 'proofs/cart.sh'), 'test -f src/cart.txt && cp src/cart.txt "$CAIRN_SHOTS/cart.png"\n');
  commit(wt, 'proofs');
  write(join(dir, 'proofs.md'), proofsMd(false));
  const loaded = ok(wt, 'prove', 'load');
  assert.match(loaded.message, /Loaded 1 proofs/);
  assert.match(loaded.message, /Warning: no proof covers FR-02/);
  write(join(dir, 'proofs.md'), '# Proofs\n```yaml cairn-proofs\nproofs: [\n```\n');
  refused(wt, /does not parse/, 'prove', 'load');
  write(join(dir, 'proofs.md'), proofsMd());
  ok(wt, 'prove', 'load');
  assert.match(ok(wt, 'prove').message, /0 of 2 pass/);
  const red = state().endProofs.list.map((p: { seenRed?: string }) => p.seenRed);
  assert.ok(red.every(Boolean), 'both proofs were seen failing before the plan existed');

  // The plan-writer loads its plan alone while proofs.md is mid-edit: the proofs in state are left as they are.
  write(join(dir, 'proofs.md'), '# Proofs\nhalf written');
  write(join(dir, 'plan.md'), PLAN);
  const planOnly = ok(wt, 'plan', 'load', '--plan-only');
  assert.match(planOnly.message, /proofs\.md was not read/);
  assert.deepEqual(state().endProofs.list.map((p: { seenRed?: string }) => p.seenRed), red);
  refused(wt, /proofs\.md changed since it was loaded/, 'advance');
  refused(wt, /no ```yaml cairn-proofs block/, 'plan', 'load');

  // One full load once both are back: the red runs carry over, nothing runs again, and the plan advances.
  write(join(dir, 'proofs.md'), proofsMd());
  ok(wt, 'plan', 'load');
  assert.deepEqual(state().endProofs.list.map((p: { seenRed?: string }) => p.seenRed), red);
  assert.match(ok(wt, 'prove').message, /nothing to run/);
  ok(wt, 'advance');
  assert.equal(state().stage, 'execute');
  refused(wt, /only while the plan is written/, 'prove', 'load');
  refused(wt, /--plan-only is for the first load/, 'plan', 'load', '--plan-only');
});

test('proofs: a plan-only load never stands in for the proofs, and a proof of deferred requirements only is refused', () => {
  const wt = ok(repo, 'new', 'defer', '--level', 'standard', '--title', 'Defer', '--proofs').data!.worktree as string;
  const dir = pd(wt, 'defer');
  ok(wt, 'decide', 'q', 'a');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), PRD);
  byUser(wt, 'approve', 'prd');
  ok(wt, 'advance');
  write(join(dir, 'plan.md'), PLAN);
  ok(wt, 'plan', 'load', '--plan-only');
  refused(wt, /no proofs are loaded/, 'advance');

  const deferring = PLAN.replace('      - { id: cart, name: Cart, covers: [FR-02], scope: ["src/cart*"] }\n', '') + '\n## Deferred requirements\n- FR-02: later\n';
  write(join(dir, 'plan.md'), deferring);
  write(join(wt, 'proofs/total.sh'), 'test -f src/total.txt\n');
  write(join(wt, 'proofs/cart.sh'), 'test -f src/cart.txt\n');
  commit(wt, 'proofs');
  write(join(dir, 'proofs.md'), proofsMd());
  refused(wt, /proof "cart" covers only FR-02, which plan\.md defers/, 'plan', 'load');
  write(join(dir, 'proofs.md'), proofsMd(false));
  ok(wt, 'plan', 'load');
});

test('a commit waits out another git command holding the index, and gives up on a lock that stays', () => {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-lock-')));
  try {
    g(r, 'init', '-q', '-b', 'main');
    write(join(r, 'a.txt'), '1\n');
    commit(r, 'init');
    write(join(r, 'docs/x.md'), 'x\n');
    const lock = join(r, '.git', 'index.lock');
    writeFileSync(lock, '');
    // Another writer's commit: it lets go of the index a moment later.
    spawn('sh', ['-c', `sleep 0.4; rm -f '${lock}'`], { detached: true, stdio: 'ignore' }).unref();
    process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 't';
    process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 't@t';
    assert.equal(commitPath(r, 'docs', 'docs'), true);
    assert.match(g(r, 'log', '-1', '--format=%s'), /^docs$/);
    write(join(r, 'docs/x.md'), 'y\n');
    writeFileSync(lock, '');
    assert.throws(() => commitPath(r, 'docs', 'docs again'), /index\.lock/);
  } finally {
    for (const k of ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) delete process.env[k];
    rmSync(r, { recursive: true, force: true });
  }
});

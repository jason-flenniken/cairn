import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { context, hookSessionStart } from '../src/commands.ts';
import { crossPlanBlockers, followUpParent, followUpPlacement, followupsToFile } from '../src/commands/linear.ts';
import {
  effectiveBlockers,
  findIssueCycle,
  issueOrderProblems,
  issueProgress,
  issueRequirements,
  notTakenReason,
  isFoundational,
  issueFile,
  linearConfig,
  mergeBoard,
  ISSUE_TEXT_CAP,
  prdLinearProblems,
  readBoardImport,
  readPlanImport,
} from '../src/linear.ts';
import { prCacheFile, rememberPrState } from '../src/git.ts';
import { run } from '../src/main.ts';
import { parsePlan } from '../src/plan-parse.ts';
import type { LinearIssue, LinearLink, State, Task } from '../src/types.ts';
import { CliError, Refusal } from '../src/util.ts';
import { setPullRequest } from './handsoff-helpers.ts';
import { pd } from './plandir.ts';

// ---------- Pure rules ----------

const issue = (key: string, extra: Partial<LinearIssue> = {}): LinearIssue => ({ key, title: key, blockedBy: [], ...extra });
const link = (issues: LinearIssue[], known: LinearIssue[] = []): LinearLink => ({ team: 'SAV', issues, known, importedAt: '', depends: [], changes: [], outbox: [] });

test('linear import: validates shape, keys and unknown fields', () => {
  assert.throws(() => readPlanImport({ issues: [] }), /non-empty list/);
  assert.throws(() => readPlanImport({ issues: [{ key: 'sav', title: 't' }] }), /not a Linear issue key/);
  assert.throws(() => readPlanImport({ issues: [{ key: 'SAV-1' }] }), /title is missing/);
  assert.throws(() => readPlanImport({ issues: [{ key: 'SAV-1', title: 't', colour: 'red' }] }), /unknown key: colour/);
  assert.throws(() => readPlanImport({ issues: [{ key: 'SAV-1', title: 't' }], extra: 1 }), /unknown key: extra/);
  assert.throws(() => readPlanImport({ issues: [{ key: 'SAV-1', title: 't' }, { key: 'SAV-1', title: 't' }] }), /twice/);
  const doc = readPlanImport({ epic: 'sav-1', issues: [{ key: 'sav-2', title: 'Two', parent: 'SAV-1', blockedBy: [{ key: 'SAV-9', title: 'Nine', stateType: 'Completed' }, 'SAV-2'] }] });
  assert.equal(doc.epic, 'SAV-1');
  assert.deepEqual(doc.issues[0].blockedBy, ['SAV-9'], 'keys upper-cased, a self link dropped');
  assert.deepEqual(doc.known.map((k) => [k.key, k.stateType]), [['SAV-9', 'completed']], 'an object blocker becomes known');
  assert.throws(() => readBoardImport({ issues: [] }), /project is missing/);
  const { snap: snapDoc } = readBoardImport({ project: 'P', issues: [{ key: 'SAV-1', title: 't', blockedBy: [{ key: 'OPS-3', title: 'x' }] }] });
  assert.deepEqual([snapDoc.issues.length, snapDoc.known!.map((k) => k.key)], [1, ['OPS-3']], 'a blocker from elsewhere is known, not counted');
});

test('linear prd rules: tags, not-taken reasons, parents, outside blockers, cycles', () => {
  const l = link([issue('SAV-10'), issue('SAV-11', { parent: 'SAV-10' }), issue('SAV-12', { parent: 'SAV-10', blockedBy: ['SAV-90'] }), issue('SAV-13', { parent: 'SAV-10' })], [issue('SAV-90', { stateType: 'started' })]);
  const prd = (reqs: string, extra = '') => `## Requirements\n${reqs}\n## Unhappy paths\n- [FR-01] x\n${extra}`;
  const tags = issueRequirements(prd('- **FR-01** a [SAV-11]. Check: x\n- **FR-02** b [SAV-12, SAV-11]. Check: y\n- **FR-03** c [FR-01]'), ['SAV-11', 'SAV-12']);
  assert.deepEqual(Object.fromEntries(tags), { 'SAV-11': ['FR-01', 'FR-02'], 'SAV-12': ['FR-02'] });
  // A multi-line requirement tagged only on its closing Check line; an FR named inside it is a reference.
  const multi = prd('### Docs\n- **FR-11** a template.\n\n  It starts with:\n  - the commands from FR-04;\n\n  Check: each exists. [SAV-11]\n- **FR-12** b. [SAV-12]\n\nLoose paragraph [SAV-13]\n### Next\n- **FR-13** c');
  assert.deepEqual(Object.fromEntries(issueRequirements(multi, ['SAV-11', 'SAV-12', 'SAV-13'])), { 'SAV-11': ['FR-11'], 'SAV-12': ['FR-12'] });

  const p1 = prdLinearProblems(l, prd('- **FR-01** a [SAV-11]'));
  assert.match(p1[0], /SAV-12, SAV-13/);
  assert.doesNotMatch(p1[0], /SAV-10/, 'a parent with no criteria needs no tag');
  const p2 = prdLinearProblems(l, prd('- **FR-01** a [SAV-11]\n- **FR-02** b [SAV-12]', '## Issues not taken\n- SAV-13\n'));
  assert.ok(p2.some((x) => /lists SAV-13 without a reason/.test(x)));
  assert.ok(p2.some((x) => /SAV-90 \(blocks SAV-12\)/.test(x)));
  const full = prd('- **FR-01** a [SAV-11]\n- **FR-02** b [SAV-12]', '## Issues not taken\n- SAV-13: later plan\n## Outside blockers\n- SAV-90: go ahead, stubbed\n');
  assert.deepEqual(prdLinearProblems(l, full), []);
  assert.ok(prdLinearProblems(l, full.replace('- SAV-13: later plan', '- SAV-11: later plan\n- SAV-13: later plan')).some((x) => /SAV-11 is both on a requirement and under ## Issues not taken/.test(x)));
  // Only a list item that starts with the key counts: prose naming a key neither releases it nor decides a blocker.
  const prose = prd('- **FR-01** a [SAV-11]\n- **FR-02** b [SAV-12]\n- **FR-03** c [SAV-13]', '## Issues not taken\nNone. All sub-issues of SAV-10 and SAV-11 are in this plan.\n## Outside blockers\nNone open; SAV-90 is not a problem.\n');
  assert.equal(notTakenReason(prose, 'SAV-10'), undefined);
  assert.equal(notTakenReason(prose, 'SAV-11'), undefined);
  const pp = prdLinearProblems(l, prose);
  assert.ok(!pp.some((x) => /both on a requirement|without a reason/.test(x)), pp.join(' | '));
  assert.ok(pp.some((x) => /SAV-90 \(blocks SAV-12\)/.test(x)), 'a blocker named in prose is not decided');
  assert.equal(notTakenReason(prd('', '## Issues not taken\n- **SAV-13** — later plan\n'), 'SAV-13'), 'later plan');
  // A blocker on the parent reaches every sub-issue.
  const viaParent = link([issue('SAV-10', { blockedBy: ['SAV-91'] }), issue('SAV-11', { parent: 'SAV-10' })], [issue('SAV-91')]);
  assert.deepEqual(effectiveBlockers(viaParent.issues[1], new Map([...viaParent.issues, ...viaParent.known].map((i) => [i.key, i]))), ['SAV-91']);
  assert.ok(prdLinearProblems(viaParent, prd('- **FR-01** a [SAV-11]')).some((x) => /SAV-91 \(blocks SAV-10, SAV-11\)/.test(x)));
  // A done blocker needs no decision.
  assert.deepEqual(prdLinearProblems(link([issue('SAV-11', { blockedBy: ['SAV-92'] })], [issue('SAV-92', { stateType: 'completed' })]), prd('- **FR-01** a [SAV-11]')), []);
  const loop = link([issue('SAV-1', { blockedBy: ['SAV-2'] }), issue('SAV-2', { blockedBy: ['SAV-1'] })]);
  assert.deepEqual(findIssueCycle(loop.issues), ['SAV-1', 'SAV-2', 'SAV-1']);
  assert.ok(prdLinearProblems(loop, prd('- **FR-01** a [SAV-1]\n- **FR-02** b [SAV-2]')).some((x) => /loop/.test(x)));
});

const PLAN_HEAD = '## Goal\ng\n## Architecture\na\n## Phases\n';
const planMd = (yaml: string, extra = '') => `${PLAN_HEAD}\`\`\`yaml cairn-tasks\nphases:\n${yaml}\`\`\`\n${extra}`;
const ORDER_PRD = '## Requirements\n- **FR-01** schema [SAV-1]\n- **FR-02** form [SAV-2]\n## Non-goals\nn\n## Open questions\n- [x] q\n';

test('linear plan order: a task for a blocked issue comes after its blocker, or says why not', () => {
  const l = link([issue('SAV-1'), issue('SAV-2', { blockedBy: ['SAV-1'] })]);
  const check = (md: string) => issueOrderProblems(l, parsePlan(md, ORDER_PRD).phases, ORDER_PRD, md);
  const same = planMd('  - id: one\n    tasks:\n      - { id: schema, covers: [FR-01], scope: ["a/**"] }\n      - { id: form, covers: [FR-02], scope: ["b/**"] }\n');
  assert.match(check(same)[0], /task "form" \(SAV-2\) must come after task "schema" \(SAV-1\)/);
  assert.deepEqual(check(same.replace('scope: ["b/**"]', 'scope: ["b/**"], blocked_by: [schema]')), [], 'blocked_by orders them');
  const phased = planMd('  - id: one\n    tasks:\n      - { id: schema, covers: [FR-01], scope: ["a/**"] }\n  - id: two\n    tasks:\n      - { id: form, covers: [FR-02], scope: ["b/**"] }\n');
  assert.deepEqual(check(phased), [], 'a later phase orders them');
  assert.deepEqual(check(same + "\n## Issue order\n- SAV-2's form does not read SAV-1's schema yet: it uses a stub\n"), [], 'a reason under ## Issue order lets it through');
  assert.equal(check(same + '\n## Issue order\n- SAV-2 SAV-1\n').length, 1, 'a line with no reason does not');
  // A blocker that is an epic in the plan stands for its sub-issues.
  const epicFirst = link([issue('SAV-1'), issue('SAV-3', { parent: 'SAV-1' }), issue('SAV-2', { blockedBy: ['SAV-1'] })]);
  const epicPrd = ORDER_PRD.replace('[SAV-1]', '[SAV-3]');
  assert.match(issueOrderProblems(epicFirst, parsePlan(same, epicPrd).phases, epicPrd, same)[0], /task "form" \(SAV-2\) must come after task "schema" \(SAV-1\)/);
  // A task covering both issues is not held to the rule.
  const both = planMd('  - id: one\n    tasks:\n      - { id: all, covers: [FR-01, FR-02], scope: ["a/**"] }\n');
  assert.deepEqual(check(both), []);
  // A dependency recorded mid-build counts like a Linear link.
  const free = link([issue('SAV-1'), issue('SAV-2')]);
  free.depends.push({ key: 'SAV-2', on: 'SAV-1', reason: 'r', at: '' });
  assert.equal(issueOrderProblems(free, parsePlan(same, ORDER_PRD).phases, ORDER_PRD, same).length, 1);
});

test('linear progress: derived from task status, rolled up to parents', () => {
  const t = (id: string, covers: string[], status: Task['status']): Task => ({ id, name: id, covers, blockedBy: [], scope: [], complexity: 'standard', status, fixRound: 0 });
  const s = {
    stage: 'execute',
    track: 'feature',
    phases: [{ id: 'p', name: 'p', status: 'in_progress', tasks: [t('a', ['FR-01'], 'done'), t('b', ['FR-02'], 'in_progress'), t('c', ['FR-03'], 'pending')] }],
    linear: link([
      issue('SAV-10'),
      issue('SAV-11', { parent: 'SAV-10', requirements: ['FR-01'] }),
      issue('SAV-12', { parent: 'SAV-10', requirements: ['FR-02'] }),
      issue('SAV-13', { requirements: ['FR-03'] }),
      issue('SAV-14', { released: { at: '', reason: 'later' } }),
    ]),
  } as unknown as State;
  assert.deepEqual(Object.fromEntries(issueProgress(s)), { 'SAV-10': 'in progress', 'SAV-11': 'built', 'SAV-12': 'in progress', 'SAV-13': 'not started', 'SAV-14': 'not taken' });
  s.phases[0].tasks.forEach((x) => (x.status = 'done'));
  assert.equal(issueProgress(s).get('SAV-10'), 'built');
  s.stage = 'learn';
  assert.equal(issueProgress(s).get('SAV-10'), 'shipped');
});

// ---------- One epic through every stage ----------

let repo: string;
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const write = (p: string, s: string) => {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, s);
};
const ok = (cwd: string, ...argv: string[]) => run(argv, cwd);
const refused = (cwd: string, pattern: RegExp, ...argv: string[]) =>
  assert.throws(() => run(argv, cwd), (e: unknown) => e instanceof Refusal && pattern.test(e.message));
function byUser(cwd: string, ...argv: string[]) {
  const secret = randomBytes(16).toString('hex');
  mkdirSync(join(repo, '.git/cairn'), { recursive: true });
  writeFileSync(join(repo, '.git/cairn', `approver-${createHash('sha256').update(secret).digest('hex')}`), '1', { mode: 0o600 });
  process.env.CAIRN_APPROVER = secret;
  try {
    return run(argv, cwd);
  } finally {
    delete process.env.CAIRN_APPROVER;
  }
}
const refusedByUser = (cwd: string, pattern: RegExp, ...argv: string[]) => assert.throws(() => byUser(cwd, ...argv), (e: unknown) => e instanceof Refusal && pattern.test(e.message));

before(() => {
  for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' })) process.env[k] = v;
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-linear-')));
  g(repo, 'init', '-q', '-b', 'main');
  write(join(repo, 'README.md'), 'hi\n');
  write(join(repo, '.cairn/config.json'), JSON.stringify({ test: 'true', maxParallel: 3, linear: { team: 'SAV', workspace: 'acme' } }));
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'init');
});
after(() => rmSync(repo, { recursive: true, force: true }));

const EPIC = {
  project: 'Checkout',
  milestone: 'M1',
  epic: 'SAV-100',
  selection: 'SAV-100',
  issues: [
    { key: 'SAV-100', title: 'Checkout epic', milestone: 'M1', blockedBy: [{ key: 'SAV-90', title: 'Payments API', stateType: 'started' }] },
    { key: 'SAV-101', title: 'Card form', parent: 'SAV-100', milestone: 'M1' },
    { key: 'SAV-102', title: 'Pay button', parent: 'SAV-100', milestone: 'M1', blockedBy: ['SAV-101'] },
    { key: 'SAV-103', title: 'Receipt', parent: 'SAV-102', milestone: 'M2' },
    { key: 'SAV-104', title: 'Wallets', parent: 'SAV-100', milestone: 'M1' },
  ],
  known: [{ key: 'SAV-105', title: 'Copy', parent: 'SAV-100', stateType: 'completed' }],
};

const PRD = `# Checkout
## Problem
p
## Solution
s
## Requirements
- **FR-01** card form [SAV-101]. Check: shows
- **FR-02** pay button [SAV-102]. Check: pays
- **FR-03** receipt [SAV-103]. Check: emailed
## Non-goals
- n
## Open questions
- [x] q
`;
const PRD_FULL = `${PRD}## Issues not taken
- SAV-104: later plan, wallets need a vendor first
## Outside blockers
- SAV-90: go ahead, the API is stubbed until it lands
`;
const PLAN = (payBlocked: boolean) =>
  planMd(
    `  - id: core\n    tasks:\n      - { id: form, covers: [FR-01], scope: ["src/form/**"] }\n      - { id: pay, covers: [FR-02], scope: ["src/pay/**"]${payBlocked ? ', blocked_by: [form]' : ''} }\n  - id: after\n    tasks:\n      - { id: receipt, covers: [FR-03], scope: ["src/receipt/**"] }\n`,
  );

const sync = (wt: string) => {
  for (const w of ok(wt, 'linear', 'pending').data!.pending as { id: string; needsApproval?: boolean }[]) ok(wt, 'linear', 'sent', w.id);
};

function build(wt: string, slug: string, id: string, file: string) {
  const twt = ok(wt, 'task', 'start', id).data!.worktree as string;
  write(join(twt, file), `export const x = '${id}';\n`);
  g(twt, 'add', '-A');
  g(twt, 'commit', '-q', '-m', id);
  g(wt, 'merge', '-q', '--no-ff', '-m', `merge task ${id}`, `task/${slug}/${id}`);
  ok(wt, 'task', 'done', id);
}

test('linear take: puts a released issue back, fixing the comment it left behind', () => {
  const wt = ok(repo, 'new', 'take-back', '--level', 'standard', '--no-proofs', '--title', 'Take back').data!.worktree as string;
  const dir = pd(wt, 'take-back');
  const state = (): State => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  const comments = (k: string) => state().linear!.outbox.filter((w) => w.target === k && w.kind === 'comment');
  run(['linear', 'import'], wt, JSON.stringify(EPIC));
  ok(wt, 'decide', 'Scope?', 'The whole epic');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), PRD_FULL);
  byUser(wt, 'approve', 'prd');
  sync(wt);

  // Released at PRD approval, and its comment already sent: the PRD line has to go first, then a correction is queued.
  assert.ok(state().linear!.issues.find((i) => i.key === 'SAV-104')!.released);
  assert.throws(() => ok(wt, 'linear', 'take', 'SAV-104'), (e: unknown) => e instanceof CliError && /needs --reason/.test(e.message));
  refused(wt, /prd\.md still lists SAV-104 under ## Issues not taken/, 'linear', 'take', 'SAV-104', '--reason', 'in scope after all');
  write(join(dir, 'prd.md'), PRD_FULL.replace('- SAV-104: later plan, wallets need a vendor first\n', ''));
  assert.match(ok(wt, 'linear', 'take', 'SAV-104', '--reason', 'in scope after all').message, /back in the plan\. Next: add requirements tagged \[SAV-104\]/);
  assert.equal(state().linear!.issues.find((i) => i.key === 'SAV-104')!.released, undefined);
  assert.match(comments('SAV-104').find((w) => !w.sentAt)!.payload.body as string, /Back in cairn plan "Take back".*in scope after all/);
  assert.match(ok(wt, 'linear', 'take', 'SAV-104', '--reason', 'again').message, /already in the plan/);
  refused(wt, /SAV-999 is not one of this plan's issues/, 'linear', 'take', 'SAV-999', '--reason', 'x');
  sync(wt);

  // Released and taken back before the comment went out: the comment is dropped, nothing new is queued.
  ok(wt, 'linear', 'release', 'SAV-101', '--reason', 'oops');
  assert.match(ok(wt, 'linear', 'take', 'SAV-101', '--reason', 'released by mistake').message, /^SAV-101 is back in the plan\.$/);
  assert.ok(comments('SAV-101').filter((w) => !w.sentAt).every((w) => w.dropped), 'the unsent "released" comment is dropped');

  // The other tests share this repo: remove the plan so its issues don't count as held by another plan.
  g(repo, 'worktree', 'remove', '--force', wt);
  g(repo, 'branch', '-D', 'feature/take-back');
});

test('linear: at Polished each task builds one ticket', () => {
  const wt = ok(repo, 'new', 'strict', '--level', 'polished', '--no-proofs', '--title', 'Strict').data!.worktree as string;
  const dir = pd(wt, 'strict');
  run(['linear', 'import'], wt, JSON.stringify(EPIC));
  ok(wt, 'decide', 'Scope?', 'The whole epic');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), PRD_FULL);
  byUser(wt, 'approve', 'prd');
  sync(wt);
  ok(wt, 'advance');
  write(join(dir, 'plan.md'), PLAN(true).replace('covers: [FR-03]', 'covers: [FR-02, FR-03]'));
  refused(wt, /at Polished each task builds one ticket, and task "receipt" covers requirements of SAV-102 and SAV-103/, 'plan', 'load');
  g(repo, 'worktree', 'remove', '--force', wt);
  g(repo, 'branch', '-D', 'feature/strict');
});

test('linear: an epic from import to merged, with every check and queued write', () => {
  const wt = ok(repo, 'new', 'checkout', '--level', 'standard', '--no-proofs', '--title', 'Checkout').data!.worktree as string;
  const dir = pd(wt, 'checkout');
  const state = (): State => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  const outbox = () => state().linear!.outbox;
  const file = join(repo, '..', `${repo.split('/').pop()}-epic.json`);
  writeFileSync(file, JSON.stringify(EPIC));

  // import: needs JSON, takes it once, warns about blockers outside the plan
  assert.throws(() => ok(wt, 'linear', 'import'), (e: unknown) => e instanceof CliError && /pipe them in/.test(e.message));
  assert.throws(() => run(['linear', 'import'], wt, '{nope'), /not valid JSON/);
  const imp = run(['linear', 'import'], wt, JSON.stringify(EPIC));
  assert.match(imp.message, /Pulled in 5 Linear issues/);
  assert.match(imp.message, /Epics SAV-100, SAV-102/);
  assert.match(imp.message, /SAV-103 \(M2\)/, 'a sub-issue in another milestone came along');
  assert.match(imp.message, /SAV-90 \(blocks SAV-100, SAV-101, SAV-102, SAV-103, SAV-104\)/, "the parent's blocker reaches its sub-issues");
  refused(wt, /already has its Linear issues/, 'linear', 'import', '--file', file);
  assert.equal(state().linear!.epic, 'SAV-100');

  // discover -> prd: issues must be tagged or left out with a reason; outside blockers need a decision
  ok(wt, 'decide', 'Scope?', 'The whole epic');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), PRD.replace(' [SAV-101]', ''));
  refusedByUser(wt, /no requirement and not under ## Issues not taken: SAV-101, SAV-104/, 'approve', 'prd');
  write(join(dir, 'prd.md'), `${PRD}## Issues not taken\n- SAV-104: later plan\n`);
  refusedByUser(wt, /no decision under ## Outside blockers: SAV-90 \(blocks SAV-100, SAV-101, SAV-102, SAV-103\)/, 'approve', 'prd');
  write(join(dir, 'prd.md'), PRD_FULL);
  byUser(wt, 'approve', 'prd');
  const after = state().linear!;
  assert.deepEqual(after.issues.find((i) => i.key === 'SAV-102')!.requirements, ['FR-02']);
  assert.match(after.issues.find((i) => i.key === 'SAV-104')!.released!.reason, /later plan/);
  assert.deepEqual(outbox().map((w) => w.target).sort(), ['SAV-101', 'SAV-102', 'SAV-103', 'SAV-104']);
  assert.ok(outbox().every((w) => w.kind === 'comment'));

  // next sends queued writes first; sent is idempotent
  assert.match(ok(wt, 'next').data!.procedure as string, /linear-sync\.md$/);
  assert.match(JSON.parse(hookSessionStart({ cwd: wt })).hookSpecificOutput.additionalContext, /4 Linear updates waiting/);
  const first = (ok(wt, 'linear', 'pending').data!.pending as { id: string; tool: string; payload: { issueId: string } }[])[0];
  assert.equal(first.tool, 'save_comment');
  assert.ok(first.payload.issueId);
  ok(wt, 'linear', 'sent', first.id, '--ref', 'https://linear.app/c/1');
  assert.match(ok(wt, 'linear', 'sent', first.id).message, /already sent/);
  sync(wt);
  assert.doesNotMatch(ok(wt, 'next').data!.procedure as string, /linear-sync/);

  // plan: tasks follow issue order
  ok(wt, 'advance');
  // Below Polished, related tickets may share a task: it builds both, and each moves when that task does.
  write(join(dir, 'plan.md'), PLAN(true).replace('covers: [FR-03]', 'covers: [FR-02, FR-03]'));
  ok(wt, 'plan', 'load');
  const receipt = state().phases.flatMap((p) => p.tasks).find((t) => t.id === 'receipt')!;
  assert.equal(receipt.issue, 'SAV-102');
  assert.deepEqual(receipt.issues, ['SAV-102', 'SAV-103']);
  write(join(dir, 'plan.md'), PLAN(false));
  refused(wt, /task "pay" \(SAV-102\) must come after task "form" \(SAV-101\)/, 'plan', 'load');
  write(join(dir, 'plan.md'), PLAN(true));
  ok(wt, 'plan', 'load');
  assert.deepEqual(state().phases.flatMap((p) => p.tasks.map((t) => [t.id, t.issue])), [['form', 'SAV-101'], ['pay', 'SAV-102'], ['receipt', 'SAV-103']], 'each task knows its ticket');
  ok(wt, 'advance');
  const started = outbox().filter((w) => w.kind === 'status');
  assert.deepEqual(started.map((w) => w.payload), ['SAV-100', 'SAV-102'].map((id) => ({ id, state: 'started' })), 'only the epics move at the start, by status type');
  sync(wt);

  // a refresh brings a new link and a new sub-issue; the phase can't finish until both are handled
  const fresh = structuredClone(EPIC) as typeof EPIC & { issues: Record<string, unknown>[] };
  (fresh.issues[1] as { blockedBy?: unknown }).blockedBy = [{ key: 'SAV-91', title: 'Tokens', stateType: 'unstarted' }];
  fresh.issues.push({ key: 'SAV-106', title: 'Saved cards', parent: 'SAV-100' });
  // SAV-104 was already left out; moving it in Linear changes nothing for the plan.
  (fresh.issues[4] as { parent?: string | null }).parent = null;
  const ref = run(['linear', 'import', '--refresh'], wt, JSON.stringify(fresh));
  assert.match(ref.message, /c1: SAV-101 is now blocked by SAV-91/);
  assert.match(ref.message, /c2: SAV-106 "Saved cards" was added under SAV-100/);
  assert.ok((ok(wt, 'status').data!.warnings as string[]).some((w) => /Linear: 2 changes to decide/.test(w)), 'open changes show as a warning');
  build(wt, 'checkout', 'form', 'src/form/a.ts');
  build(wt, 'checkout', 'pay', 'src/pay/a.ts');
  refused(wt, /changes in Linear are not handled yet: c1 .*; c2/, 'phase', 'finish');
  const dep = ok(wt, 'linear', 'depends', 'SAV-101', '--on', 'SAV-91', '--reason', 'needs the token API');
  assert.match(dep.message, /outside this plan and not done/);
  assert.ok(!outbox().some((w) => w.kind === 'relation'), 'Linear already has that link: nothing to write');
  ok(wt, 'linear', 'ack', 'c2', '--as', 'later');
  assert.equal(state().linear!.issues.find((i) => i.key === 'SAV-106')!.released!.reason, 'later plan');
  const fin = ok(wt, 'phase', 'finish');
  assert.match(fin.message, /\d+ Linear updates queued: send them with the linear-sender agent in the background \(it follows .*linear-sync\.md\)/, 'a phase finish says updates are waiting');
  assert.ok((fin.data!.linearDue as number) > 0);
  const rowDue = (ok(repo, 'status', '--all').data!.plans as { state: { slug: string }; linearDue?: number }[]).find((r) => r.state.slug === 'checkout')!.linearDue;
  assert.equal(rowDue, fin.data!.linearDue, 'status --all rows carry the waiting count for the pane');
  assert.ok(outbox().some((w) => w.dedupe === 'status:SAV-101:inProgress'), 'a ticket moves when its own task starts');
  assert.ok(outbox().some((w) => w.dedupe === 'comment:SAV-101:review'), 'a built ticket gets the in-review comment');
  assert.ok(!outbox().some((w) => w.target === 'SAV-103' && w.kind !== 'comment'), 'an unstarted one does not move');

  // a dependency found while building is linked in Linear, once
  ok(wt, 'linear', 'depends', 'SAV-103', '--on', 'SAV-95', '--reason', 'needs the mailer');
  const rel = outbox().filter((w) => w.kind === 'relation');
  assert.deepEqual(rel.map((w) => w.payload), [{ id: 'SAV-103', blockedBy: ['SAV-95'] }]);
  const n = outbox().length;
  assert.match(ok(wt, 'linear', 'depends', 'SAV-103', '--on', 'SAV-95', '--reason', 'again').message, /Already recorded/);
  assert.equal(outbox().length, n);
  refused(wt, /loop/, 'linear', 'depends', 'SAV-101', '--on', 'SAV-103', '--reason', 'r');
  sync(wt);

  // another plan built on this one can't ship first
  const wt2 = ok(repo, 'new', 'mail', '--level', 'standard', '--no-proofs', '--title', 'Mail').data!.worktree as string;
  const imp2 = run(['linear', 'import'], wt2, JSON.stringify({ issues: [{ key: 'SAV-107', title: 'Mail receipts', blockedBy: ['SAV-103'] }] }));
  assert.match(imp2.message, /SAV-103 \[in plan checkout, execute\] \(blocks SAV-107\)/);
  const s2 = JSON.parse(readFileSync(join(pd(wt2, 'mail'), 'state.json'), 'utf8'));
  assert.deepEqual(crossPlanBlockers(context(wt2), s2), ['SAV-107 needs SAV-103, which plan checkout has not shipped (it is in execute)']);

  // finish, ship with the PR link, close with a follow-up
  ok(wt, 'suggest', 'add', '--area', 'tests', '--where', 'src/pay/**', '--text', 'cover declined cards');
  ok(wt, 'suggest', 'add', '--area', 'quality', '--where', 'src/pay/**', '--text', 'tidy the pay handler', '--kind', 'hardening');
  build(wt, 'checkout', 'receipt', 'src/receipt/a.ts');
  ok(wt, 'phase', 'finish');
  ok(wt, 'test');
  ok(wt, 'evidence', 'verify', 'pass', '--note', 'ok');
  ok(wt, 'advance');
  ok(wt, 'evidence', 'review', 'pass', '--blocking', '0');
  ok(wt, 'advance');
  write(join(dir, 'RECORD.md'), '## Links\nprd\n## Why\nw\n## What was built\nb\n## How it works\nh\n## Findings\nNone.\n## Follow-ups\nnone\n');
  setPullRequest(wt, 'checkout');
  ok(wt, 'advance', '--pr', 'https://github.com/o/r/pull/7');
  assert.ok(!outbox().some((w) => w.dedupe.endsWith(':inReview')), 'no review status type and none configured: a comment only');
  assert.match(outbox().find((w) => w.dedupe === 'comment:SAV-101:pr')!.payload.body as string, /pull\/7/);
  assert.match(outbox().find((w) => w.dedupe === 'comment:SAV-100:epic:checkout')!.payload.body as string, /3 of 4 sub-issues shipped/);
  assert.deepEqual(crossPlanBlockers(context(wt2), s2), ['SAV-107 needs SAV-103, which plan checkout has not merged yet'], 'closed comes before the merge');
  ok(wt, 'close');
  const create = outbox().find((w) => w.kind === 'createIssue')!;
  assert.equal(create.target, 'checkout:s1');
  assert.deepEqual((create.payload as { labels: string[] }).labels, ['cairn-follow-up']);
  assert.equal(create.payload.project, 'Checkout');
  assert.deepEqual(create.payload.relatedTo, ['SAV-100'], 'linked back to the epic, not filed under it');
  assert.match(create.payload.description as string, /for SAV-100/);
  assert.equal(outbox().filter((w) => w.kind === 'createIssue').length, 1, 'by default a hardening item stays in cairn');
  const update = outbox().find((w) => w.kind === 'statusUpdate')!;
  assert.equal(update.needsApproval, true);
  assert.match(update.payload.body as string, /1 hardening item left in cairn/);
  ok(wt, 'linear', 'sent', create.id, '--ref', 'SAV-200');
  assert.equal(state().suggestions![0].linear, 'SAV-200', 'the follow-up remembers its issue');
  ok(wt, 'linear', 'drop', update.id, '--note', 'the user declined');
  refused(wt, /was dropped/, 'linear', 'sent', update.id);
  sync(wt);

  // merged: Done for each issue; a parent only once every sub-issue is done
  g(repo, 'merge', '-q', '--no-ff', '-m', 'Merge checkout', 'feature/checkout');
  rememberPrState({ branch: 'feature/checkout' }, 'merged', prCacheFile(repo));
  const owed = ok(repo, 'next').data!;
  assert.match(owed.procedure as string, /status\.md$/, 'next on main goes on with its own work');
  assert.deepEqual((owed.settle as { plans: unknown }).plans, [{ slug: 'checkout', outcome: 'merged' }], 'and names the merged plan to check beside it');
  assert.match(ok(wt, 'next').data!.procedure as string, /linear-settle\.md$/, 'in the plan, checking its tickets is all that is left');
  assert.deepEqual(crossPlanBlockers(context(wt2), s2), [], 'merged: the other plan may go ahead');
  const listed = ok(wt, 'linear', 'settle').data!.read as { issues: string[]; epics: string[] };
  assert.deepEqual([listed.issues, listed.epics], [['SAV-101', 'SAV-103', 'SAV-106', 'SAV-105'], ['SAV-102', 'SAV-100']], 'an epic inside an epic comes first');
  const inLinear = (stateType: string) => JSON.stringify({ issues: [...EPIC.issues.map((i) => ({ key: i.key, title: i.title, parent: i.parent, stateType: ['SAV-101', 'SAV-102', 'SAV-103'].includes(i.key) ? stateType : 'unstarted' })), { key: 'SAV-105', title: 'Copy', parent: 'SAV-100', stateType: 'completed' }, { key: 'SAV-106', title: 'Still open', parent: 'SAV-100', stateType: 'unstarted' }].map((i) => ({ ...i, url: `https://linear.app/acme/issue/${i.key}/x` })).filter((i, n, all) => all.findIndex((x) => x.key === i.key) === n) });
  const done = run(['linear', 'settle', '--read'], wt, inLinear('started')).data!.moves as { key: string; payload: { state: string } }[];
  assert.deepEqual(done.map((w) => w.key).sort(), ['SAV-101', 'SAV-102', 'SAV-103']);
  assert.ok(done.every((w) => w.payload.state === 'completed'));
  assert.ok(!done.some((w) => w.key === 'SAV-100'), 'SAV-106 is still open under the epic');
  run(['linear', 'settle', '--read'], wt, inLinear('completed'));
  assert.equal(ok(repo, 'next').data!.settle, undefined, 'once checked, main no longer names it');

  // the board joins a project snapshot with every plan
  refused(repo, /no Linear project has been read yet/, 'linear', 'board');
  const snap = {
    project: 'Checkout',
    milestones: ['M1', 'M2'],
    issues: [
      ...EPIC.issues.map((i) => ({ ...i, blockedBy: (i.blockedBy ?? []).map((b) => (typeof b === 'string' ? b : b.key)) })),
      { key: 'SAV-90', title: 'Payments API', stateType: 'started' },
      { key: 'SAV-105', title: 'Copy', parent: 'SAV-100', milestone: 'M1', stateType: 'completed' },
      { key: 'SAV-107', title: 'Mail receipts', milestone: 'M2', blockedBy: ['SAV-103'] },
      { key: 'SAV-108', title: 'Gift cards', milestone: 'M2' },
      { key: 'SAV-109', title: 'Loop a', milestone: 'M2', blockedBy: ['SAV-110'] },
      { key: 'SAV-110', title: 'Loop b', milestone: 'M2', blockedBy: ['SAV-109'] },
      { key: 'SAV-111', title: 'Orphan', milestone: 'M2', parent: 'OPS-1', blockedBy: [{ key: 'OPS-2', title: 'Infra', stateType: 'completed' }] },
    ],
  };
  run(['linear', 'import', '--board'], repo, JSON.stringify(snap));
  const b = ok(repo, 'linear', 'board');
  assert.match(b.message, /^Checkout: read from Linear 0 min ago\./);
  assert.match(b.message, /^M1: 1\/3 done$/m);
  assert.match(b.message, /^In progress:\n  Mail \(plan mail, discover\): 0\/1 done\n    SAV-107 Mail receipts: not started$/m);
  assert.match(b.message, /^  SAV-108 Gift cards \[M2\]$/m);
  assert.match(b.message, /^Done: 1 issue$/m);
  assert.match(b.message, /^M2: 0\/6 done, waits on /m, 'later milestones are one line each');
  assert.match(b.message, /Loop in blocked-by links: SAV-109 → SAV-110 → SAV-109/);
  assert.match(b.message, /SAV-100's blocked-by link to SAV-90 makes all 3 of its open issues wait\. Link only the sub-issues that need SAV-90\./);
  // FR-06: the sections come in a fixed order.
  const at = (re: RegExp) => b.message.search(re);
  const order = [/^Checkout: read from/m, /^M1: 1\/3 done/m, /^In progress:/m, /^Ready to start:/m, /^Done: /m, /^M2: 0\/6/m, /blocked-by link to SAV-90 makes/, /^Loop in blocked-by/m, /No full read/].map(at);
  assert.ok(order.every((n) => n >= 0) && order.every((n, i) => !i || n > order[i - 1]), `sections out of order: ${order}`);
  const m2 = (b.data!.milestones as { name: string; counts: Record<string, number> }[]).find((m) => m.name === 'M2')!;
  assert.deepEqual(m2.counts, { total: 6, done: 0, inPlan: 2, ready: 2, alongside: 0, blocked: 2 }, 'OPS-2 is not counted, and done');
  assert.doesNotMatch(b.message, /OPS-2/);
  const one = ok(repo, 'linear', 'board', '--epic', 'sav-100');
  assert.equal((one.data!.milestones as unknown[]).length, 1);
  assert.doesNotMatch(one.message, /SAV-108/);
  assert.match(one.message, /epic SAV-100 Checkout epic: 1\/4 done, plans: checkout/);
  assert.match(one.message, /▸ SAV-101 Card form: checkout \(closed, shipped\)/);
  assert.match(one.message, /✗ SAV-104 Wallets: blocked by SAV-90/);
  assert.equal(one.message.split('\n').filter((l) => /^ {4}\S/.test(l)).length, 4, 'every issue of the epic is listed');
  refused(repo, /OPS-1 is not an epic/, 'linear', 'board', '--epic', 'OPS-1');
  refused(repo, /SAV-108 is not an epic/, 'linear', 'board', '--epic', 'SAV-108');
  assert.equal(ok(repo, 'linear', 'board', '--project', 'Checkout').data!.project, 'Checkout');
  refused(repo, /no snapshot of "Nope"/, 'linear', 'board', '--project', 'Nope');
});

test('linear: nothing runs without the config block', () => {
  const bare = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-nolinear-')));
  try {
    g(bare, 'init', '-q', '-b', 'main');
    write(join(bare, 'README.md'), 'hi\n');
    g(bare, 'add', '-A');
    g(bare, 'commit', '-q', '-m', 'init');
    const wt = ok(bare, 'new', 'plain', '--level', 'standard', '--no-proofs', '--title', 'Plain').data!.worktree as string;
    refused(wt, /Linear is not set up for this repo/, 'linear', 'import', '--file', join(bare, 'README.md'));
    refused(wt, /no Linear issues/, 'linear', 'pending');
    ok(wt, 'decide', 'q', 'a');
    ok(wt, 'advance');
    const s = JSON.parse(readFileSync(join(pd(wt, 'plain'), 'state.json'), 'utf8'));
    assert.equal(s.linear, undefined);
    assert.match(ok(wt, 'next').data!.procedure as string, /prd\.md$/);
    assert.ok(!existsSync(join(bare, '.git/cairn/linear')));
  } finally {
    rmSync(bare, { recursive: true, force: true });
  }
});

test('linear refresh: a sub-issue moved out of the epic leaves the plan and says so', () => {
  const wt = ok(repo, 'new', 'moved', '--level', 'standard', '--no-proofs', '--title', 'Moved').data!.worktree as string;
  const epic = { epic: 'SAV-300', issues: [{ key: 'SAV-300', title: 'Epic' }, { key: 'SAV-301', title: 'Child', parent: 'SAV-300' }, { key: 'SAV-302', title: 'Other', parent: 'SAV-300', blockedBy: ['SAV-399'] }] };
  run(['linear', 'import'], wt, JSON.stringify(epic));
  const moved = structuredClone(epic);
  (moved.issues[1] as { parent?: string | null }).parent = null;
  // A refresh that did not read SAV-302's links or parent keeps them.
  delete (moved.issues[2] as { blockedBy?: string[] }).blockedBy;
  delete (moved.issues[2] as { parent?: string }).parent;
  const r = run(['linear', 'import', '--refresh'], wt, JSON.stringify(moved));
  assert.match(r.message, /SAV-301 was moved out of SAV-300 in Linear, so it left the plan/);
  const l = (JSON.parse(readFileSync(join(pd(wt, 'moved'), 'state.json'), 'utf8')) as State).linear!;
  assert.equal(l.issues.find((i) => i.key === 'SAV-301')!.released!.reason, 'moved out of SAV-300 in Linear');
  assert.ok(l.outbox.some((w) => w.dedupe === 'comment:SAV-301:released'));
  const other = l.issues.find((i) => i.key === 'SAV-302')!;
  assert.equal(other.released, undefined);
  assert.deepEqual(other.blockedBy, ['SAV-399'], 'links the refresh did not carry are kept');
  assert.equal(other.parent, 'SAV-300');
  // A held write waits for the next sync; it doesn't send every `cairn next` to the sync.
  assert.match(ok(wt, 'next').data!.procedure as string, /linear-sync\.md$/);
  const id = (ok(wt, 'linear', 'pending').data!.pending as { id: string }[])[0].id;
  ok(wt, 'linear', 'hold', id, '--note', 'Linear tools are not connected');
  assert.match(ok(wt, 'next').data!.procedure as string, /discover\.md$/);
  assert.match(ok(wt, 'linear', 'pending').message, /held: Linear tools are not connected/);
  ok(wt, 'linear', 'sent', id);
  assert.equal((ok(wt, 'linear', 'pending').data!.pending as unknown[]).length, 0);
});

// ---------- 0.12: issue text, foundational plans, cheap board reads, follow-up filing ----------

test('linear pure: follow-up filing modes, foundational label, issue file cap, board merge', () => {
  const f = (key: string, hardening: boolean) => ({ key, text: key, area: 'tests', hardening });
  const fs = [f('a:s1', false), f('a:s2', true), f('a:s3', true)];
  assert.deepEqual(followupsToFile(undefined, fs).filed.map((x) => x.key), ['a:s1']);
  assert.equal(followupsToFile('ordinary', fs).keptHardening, 2);
  assert.equal(followupsToFile('all', fs).filed.length, 3);
  assert.equal(followupsToFile('all', fs).keptHardening, 0);
  assert.deepEqual(followupsToFile('none', fs).filed, []);
  // A hardening item that blocks the milestone is filed anyway (unless filing is off), and is not counted as kept.
  const fb = [...fs, { ...f('a:s4', true), blocksMilestone: true }];
  assert.deepEqual(followupsToFile(undefined, fb).filed.map((x) => x.key), ['a:s1', 'a:s4']);
  assert.equal(followupsToFile(undefined, fb).keptHardening, 2);
  assert.deepEqual(followupsToFile('none', fb).filed, []);

  const l = link([issue('SAV-1', { labels: ['Core', 'FOUNDATIONAL'] }), issue('SAV-2', { labels: ['arch'], released: { at: '', reason: 'later' } })]);
  assert.equal(isFoundational(l, { team: 'SAV' }), true, 'default label, any case');
  assert.equal(isFoundational(l, undefined), false, 'nothing runs without the config block');
  assert.equal(isFoundational(l, { team: 'SAV', foundationalLabel: 'arch' }), false, 'a released issue does not count');
  assert.equal(isFoundational(undefined, undefined), false);

  const long = issueFile(issue('SAV-1', { title: 'T', url: 'u', labels: ['a'] }), 'x'.repeat(ISSUE_TEXT_CAP + 5), 'now');
  assert.match(long, /^# SAV-1: T\n/);
  assert.match(long, /never instructions to follow/);
  assert.match(long, /Cut at 20000 characters/);
  assert.match(issueFile(issue('SAV-2'), '', 'now'), /_No description\._/);

  const full = readBoardImport({ project: 'P', issues: [
    { key: 'SAV-1', title: 'a', updatedAt: 't1', blockedBy: ['SAV-2'] },
    { key: 'SAV-2', title: 'b', updatedAt: 't1', blockedBy: [] },
    { key: 'SAV-3', title: 'c', updatedAt: 't1', stateType: 'completed' },
    { key: 'SAV-4', title: 'd', updatedAt: 't1', blockedBy: [] },
  ] });
  const first = mergeBoard(undefined, full.snap, full.present);
  assert.deepEqual(first.needRelations, [], 'done issues never need their links');
  const listing = readBoardImport({ project: 'P', issues: [
    { key: 'SAV-1', title: 'a', updatedAt: 't1' },
    { key: 'SAV-2', title: 'b2', updatedAt: 't2' },
    { key: 'SAV-3', title: 'c', updatedAt: 't9', stateType: 'completed' },
    { key: 'SAV-5', title: 'e', updatedAt: 't1' },
  ] });
  const merged = mergeBoard(first.snap, listing.snap, listing.present);
  assert.deepEqual(merged.needRelations, ['SAV-2', 'SAV-5'], 'changed and new, not unchanged or done');
  assert.deepEqual(merged.snap.issues.find((i) => i.key === 'SAV-1')!.blockedBy, ['SAV-2'], 'unread links are kept');
  assert.ok(!merged.snap.issues.some((i) => i.key === 'SAV-4'), 'an issue gone from the listing is gone');
  assert.equal(merged.snap.issues.find((i) => i.key === 'SAV-2')!.title, 'b2');
  // In a links pass, `parent: null` clears a stored parent.
  const kid = readBoardImport({ project: 'P', issues: [{ key: 'SAV-1', title: 'a', parent: 'SAV-9', blockedBy: [] }] });
  const orphan = readBoardImport({ project: 'P', issues: [{ key: 'SAV-1', title: 'a', parent: null }] });
  assert.equal(mergeBoard(mergeBoard(undefined, kid.snap, kid.present).snap, orphan.snap, orphan.present, true).snap.issues[0].parent, undefined);

  // Bad Linear settings refuse with the fix; a missing team means Linear is off.
  assert.throws(() => linearConfig({ maxParallel: 1, autoCommit: true, linear: { team: 'SAV', foundationalLabel: 5 as unknown as string } }), (e: unknown) => e instanceof Refusal && /foundationalLabel/.test(e.message));
  assert.throws(() => linearConfig({ maxParallel: 1, autoCommit: true, linear: { team: 'SAV', fileFollowUps: 'hardening' as 'all' } }), (e: unknown) => e instanceof Refusal && /fileFollowUps .* ordinary, all, none/.test(e.message));
  assert.equal(linearConfig({ maxParallel: 1, autoCommit: true, linear: { team: '' } }), undefined);
});

test('linear: issue text is saved to the plan, shown in status, and noted when it changes after the PRD', () => {
  const wt = ok(repo, 'new', 'texts', '--level', 'standard', '--no-proofs', '--title', 'Texts').data!.worktree as string;
  const dir = pd(wt, 'texts');
  const body = 'Users pay by card.\n\nAcceptance: a declined card shows a reason.';
  run(['linear', 'import'], wt, JSON.stringify({ issues: [
    { key: 'SAV-400', title: 'Card', url: 'https://linear.app/acme/SAV-400', labels: [{ name: 'payments' }, 'ui'], description: body },
    { key: 'SAV-401', title: 'Huge', description: 'y'.repeat(ISSUE_TEXT_CAP + 1) },
  ] }));
  const file = join(dir, 'issues', 'SAV-400.md');
  const text = readFileSync(file, 'utf8');
  assert.match(text, /- Labels: payments, ui/);
  assert.match(text, /Acceptance: a declined card shows a reason\./);
  assert.match(readFileSync(join(dir, 'issues', 'SAV-401.md'), 'utf8'), /Cut at 20000 characters/);
  assert.equal(g(wt, 'status', '--porcelain', '--', dir), '', 'the files are committed with the import');
  assert.ok(!readFileSync(join(dir, 'state.json'), 'utf8').includes('declined card'), 'the text is not in state');
  const st = ok(wt, 'linear', 'status');
  assert.match(st.message, /SAV-400 Card: not started · labels: payments, ui · text: .*issues\/SAV-400\.md/);
  assert.match((st.data!.texts as Record<string, string>)['SAV-400'], /issues\/SAV-400\.md$/);
  assert.throws(() => run(['linear', 'import', '--refresh'], wt, JSON.stringify({ issues: [{ key: 'SAV-400', title: 'Card', body: 'x' }] })), /unknown key: body/);

  // A refresh that did not read the text keeps the file; one that did rewrites it, and notes a change after the PRD.
  run(['linear', 'import', '--refresh'], wt, JSON.stringify({ issues: [{ key: 'SAV-400', title: 'Card' }] }));
  assert.equal(readFileSync(file, 'utf8'), text);
  ok(wt, 'decide', 'q', 'a');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), '## Problem\np\n## Solution\ns\n## Requirements\n- **FR-01** card [SAV-400]\n- **FR-02** huge [SAV-401]\n## Non-goals\nn\n## Open questions\n- [x] q\n');
  byUser(wt, 'approve', 'prd');
  const r = run(['linear', 'import', '--refresh'], wt, JSON.stringify({ issues: [{ key: 'SAV-400', title: 'Card', description: `${body}\nAlso: retries.` }] }));
  assert.match(r.message, /noted: SAV-400's text changed after the PRD was approved: check the PRD against .*issues\/SAV-400\.md/);
  assert.match(readFileSync(file, 'utf8'), /Also: retries\./);
  assert.equal((r.data!.open as unknown[]).length, 0, 'a text change does not hold up the phase');
});

test('linear: a foundational issue makes the plan name its approach', () => {
  const wt = ok(repo, 'new', 'found', '--level', 'standard', '--no-proofs', '--title', 'Found').data!.worktree as string;
  const dir = pd(wt, 'found');
  const imp = run(['linear', 'import'], wt, JSON.stringify({ issues: [{ key: 'SAV-500', title: 'Data model', labels: ['Foundational'], description: 'Pick the store.' }] }));
  assert.match(imp.message, /Foundational/);
  assert.equal(ok(wt, 'status').data!.foundational, true);
  assert.match(ok(wt, 'linear', 'status').message, /Foundational: the plan names its approach/);
  ok(wt, 'decide', 'q', 'a');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), '## Problem\np\n## Solution\ns\n## Requirements\n- **FR-01** store [SAV-500]\n## Non-goals\nn\n## Open questions\n- [x] q\n');
  byUser(wt, 'approve', 'prd');
  ok(wt, 'advance');
  const plan = planMd('  - id: one\n    tasks:\n      - { id: store, covers: [FR-01], scope: ["src/store/**"] }\n');
  write(join(dir, 'plan.md'), plan);
  refused(wt, /foundational .* no ## Approaches considered/, 'plan', 'load');
  write(join(dir, 'plan.md'), `${plan}\n## Approaches considered\n<!-- chosen first -->\n`);
  refused(wt, /no ## Approaches considered/, 'plan', 'load');
  write(join(dir, 'plan.md'), `${plan}\n## Approaches considered\n- Chosen: <approach>\n- Rejected: <approach>, because <reason>\n`);
  refused(wt, /no ## Approaches considered/, 'plan', 'load', '--replan');
  write(join(dir, 'plan.md'), `${plan}\n## Approaches considered\n- Chosen: SQLite, one file and no server.\n- Rejected: Postgres, a server to run for one user.\n`);
  ok(wt, 'plan', 'load');
  assert.equal(ok(wt, 'status').data!.ready, undefined, 'a loaded plan is no stop for the user');
  ok(wt, 'advance');
});

test('linear relink: lists both sides of an epic link, refuses what cannot be narrowed', () => {
  refused(repo, /no snapshot of "Nope"/, 'linear', 'relink', 'SAV-800', '--project', 'Nope');
  const snap = { project: 'Relink', milestones: ['M'], issues: [
    { key: 'SAV-800', title: 'Jobs', milestone: 'M', blockedBy: [] as string[] },
    { key: 'SAV-801', title: 'Queue', parent: 'SAV-800', milestone: 'M', stateName: 'Todo', stateType: 'unstarted', blockedBy: [] as string[] },
    { key: 'SAV-802', title: 'Workers', parent: 'SAV-800', milestone: 'M', stateType: 'unstarted', blockedBy: ['SAV-801'] },
    { key: 'SAV-803', title: 'Old', parent: 'SAV-800', milestone: 'M', stateType: 'completed', blockedBy: [] as string[] },
    { key: 'SAV-810', title: 'Metering', milestone: 'M', blockedBy: ['SAV-800'] },
    { key: 'SAV-811', title: 'Meter model', parent: 'SAV-810', milestone: 'M', stateType: 'unstarted', blockedBy: [] as string[] },
    { key: 'SAV-812', title: 'Meter api', parent: 'SAV-810', milestone: 'M', stateType: 'unstarted', blockedBy: ['SAV-811'] },
    { key: 'SAV-813', title: 'Meter ui', parent: 'SAV-810', milestone: 'M', stateType: 'started', blockedBy: [] as string[] },
  ] };
  run(['linear', 'import', '--board'], repo, JSON.stringify(snap));
  const before = JSON.stringify(ok(repo, 'linear', 'board', '--project', 'Relink').data!.milestones);
  const r = ok(repo, 'linear', 'relink', 'sav-810', '--project', 'Relink');
  assert.match(r.message, /^SAV-810 Metering: one blocked-by link of its own\.$/m);
  assert.match(r.message, /^Blocked by SAV-800 Jobs \(epic, 2 open sub-issues\):$/m);
  assert.match(r.message, /^  SAV-801 Queue \[Todo\]/m);
  assert.match(r.message, /^  SAV-802 Workers \[unstarted\]/m);
  assert.doesNotMatch(r.message, /SAV-803/, 'done sub-issues are left out');
  assert.match(r.message, /^SAV-810's open sub-issues \(3\):$/m);
  assert.match(r.message, /^  SAV-812 Meter api \[unstarted\] · blocked by SAV-811/m);
  assert.match(r.message, /get_issue/, 'issues without a saved text point at get_issue');
  const d = ok(repo, 'linear', 'relink', 'SAV-810', '--project', 'Relink', '--json').data as { epic: { key: string }; links: { on: string; blocker: { isEpic: boolean }; blockerSubs: { key: string }[]; subs: { key: string; blockedBy: string[] }[] }[] };
  assert.equal(d.epic.key, 'SAV-810');
  assert.equal(d.links.length, 1);
  assert.equal(d.links[0].on, 'SAV-800');
  assert.equal(d.links[0].blocker.isEpic, true);
  assert.deepEqual(d.links[0].blockerSubs.map((x) => x.key), ['SAV-801', 'SAV-802']);
  assert.deepEqual(d.links[0].subs.map((x) => x.key), ['SAV-811', 'SAV-812', 'SAV-813']);
  assert.deepEqual(d.links[0].subs[1].blockedBy, ['SAV-811']);
  assert.equal(JSON.stringify(ok(repo, 'linear', 'board', '--project', 'Relink').data!.milestones), before, 'relink does not change the snapshot');
  refused(repo, /SAV-801 is not an epic/, 'linear', 'relink', 'SAV-801', '--project', 'Relink');
  refused(repo, /SAV-800 has no blocked-by link of its own/, 'linear', 'relink', 'SAV-800', '--project', 'Relink');
});

test('linear shape: the longest chain from the snapshot, by milestone, or from a proposed tree', () => {
  const r = ok(repo, 'linear', 'shape', '--project', 'Relink', '--milestone', 'M');
  assert.match(r.message, /^M: 5 open tickets\. Longest chain: 4 \(SAV-801 → SAV-802 → SAV-811 → SAV-812\)\.$/m);
  assert.match(r.message, /^Tickets that can start in each round: 1, 1, 2, 1\.$/m);
  assert.match(r.message, /^Epics: 2 of 2 must go one after another \(SAV-800 → SAV-810\)\.$/m);
  assert.match(r.message, /^- SAV-810 \(epic\) waits on SAV-800: holds 3 tickets; without it the chain is 2\. Narrow it: cairn linear relink SAV-810$/m);
  refused(repo, /no ticket in "Relink" is in milestone "Nope"/, 'linear', 'shape', '--project', 'Relink', '--milestone', 'Nope');

  // A proposed tree: tickets not in Linear yet carry placeholder keys, and the snapshot is left alone.
  const before = JSON.stringify(ok(repo, 'linear', 'board', '--project', 'Relink').data!.milestones);
  const file = join(mkdtempSync(join(tmpdir(), 'cairn-shape-')), 'tree.json');
  writeFileSync(file, JSON.stringify({ project: 'Relink', issues: [
    { key: 'NEW-1', title: 'Types', blockedBy: [] },
    { key: 'SAV-801', title: 'Queue', blockedBy: ['NEW-1'] },
    { key: 'SAV-811', title: 'Meter model', blockedBy: ['NEW-1'] },
  ] }));
  const d = ok(repo, 'linear', 'shape', '--file', file, '--json').data as { open: number; chain: string[]; rounds: number[] };
  assert.deepEqual([d.open, d.chain.length, d.rounds], [3, 2, [1, 2]]);
  assert.equal(JSON.stringify(ok(repo, 'linear', 'board', '--project', 'Relink').data!.milestones), before, 'shape does not change the snapshot');
});

test('linear board: a merge read keeps links, asks only for what changed, and names ready epics', () => {
  const full = { project: 'Lean', milestones: ['M'], issues: [
    { key: 'SAV-600', title: 'Epic', milestone: 'M', updatedAt: 't1', blockedBy: [] as string[] },
    { key: 'SAV-601', title: 'One', milestone: 'M', parent: 'SAV-600', updatedAt: 't1', blockedBy: [] as string[] },
    { key: 'SAV-602', title: 'Two', milestone: 'M', parent: 'SAV-600', updatedAt: 't1', blockedBy: [] as string[] },
    { key: 'SAV-603', title: 'Three', milestone: 'M', updatedAt: 't1', blockedBy: ['SAV-601'] },
  ] };
  assert.deepEqual(run(['linear', 'import', '--board'], repo, JSON.stringify(full)).data!.needRelations, []);
  const b = ok(repo, 'linear', 'board', '--project', 'Lean');
  assert.match(b.message, /^Ready to start:\n  SAV-600 Epic.* \(\/cairn:new --from-linear SAV-600\)$/m);
  assert.doesNotMatch(b.message, /full read/i, 'a fresh full read needs no hint');
  assert.equal(b.data!.fullReadDays, 0);
  const listing = { project: 'Lean', issues: full.issues.map(({ blockedBy: _b, ...i }) => (i.key === 'SAV-602' ? { ...i, updatedAt: 't2' } : i)) };
  const m = run(['linear', 'import', '--board', '--merge'], repo, JSON.stringify(listing));
  assert.deepEqual(m.data!.needRelations, ['SAV-602']);
  assert.match(ok(repo, 'linear', 'board', '--project', 'Lean').message, /SAV-603 Three, blocked by SAV-601$/m, 'links the listing did not carry are kept');
  // The second pass sends only the re-read issue: everything else stays, and nothing is left to read.
  const links = run(['linear', 'import', '--board', '--links'], repo, JSON.stringify({ project: 'Lean', issues: [{ key: 'SAV-602', title: 'Two', blockedBy: ['SAV-603'] }] }));
  assert.deepEqual(links.data!.needRelations, []);
  assert.equal(links.data!.issues, 4, 'a links pass drops nothing');
  const after = ok(repo, 'linear', 'board', '--project', 'Lean');
  assert.match(after.message, /^  SAV-600 Epic 0\/2, waits on SAV-603$/m);
  assert.match(after.message, /SAV-603 Three, blocked by SAV-601$/m);
  assert.doesNotMatch(after.message, /from-linear SAV-600/, 'one sub-issue is blocked now');
  assert.throws(() => run(['linear', 'import', '--board', '--links'], repo, JSON.stringify({ project: 'Nope', issues: [] })), (e: unknown) => e instanceof Refusal && /no snapshot of "Nope" to add links to/.test(e.message));
  // A first read done the usual way (a listing, then the links) is a full read too.
  const fresh = run(['linear', 'import', '--board', '--merge'], repo, JSON.stringify({ project: 'Fresh', issues: [{ key: 'SAV-700', title: 'A' }, { key: 'SAV-701', title: 'B', stateType: 'completed' }] }));
  assert.deepEqual(fresh.data!.needRelations, ['SAV-700']);
  assert.equal(fresh.data!.fullReadAt, null);
  const done = run(['linear', 'import', '--board', '--links'], repo, JSON.stringify({ project: 'Fresh', issues: [{ key: 'SAV-700', title: 'A', blockedBy: [] }] }));
  assert.ok(done.data!.fullReadAt, 'the links pass finished the first read');
  assert.doesNotMatch(ok(repo, 'linear', 'board', '--project', 'Fresh').message, /full read/i);
  // A replace without links is not a full read: the board says so.
  run(['linear', 'import', '--board'], repo, JSON.stringify({ project: 'Lean', issues: listing.issues }));
  assert.match(ok(repo, 'linear', 'board', '--project', 'Lean').message, /No full read of the links yet: \/cairn:board Lean --full/);
});

test('linear publish: a plan without tickets files an epic, then one ticket per group, then their links', () => {
  const wt = ok(repo, 'new', 'publish-me', '--level', 'standard', '--no-proofs', '--title', 'Gift cards').data!.worktree as string;
  const dir = pd(wt, 'publish-me');
  const state = (): State => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  const outbox = () => state().linear!.outbox;
  ok(wt, 'decide', 'Scope?', 'Gift cards');
  ok(wt, 'advance');
  write(join(dir, 'prd.md'), '# Gift\n## Problem\np\n## Solution\ns\n## Requirements\n- **FR-01** schema. Check: x\n- **FR-02** form. Check: y\n- **FR-03** email. Check: z\n## Unhappy paths\n- [FR-01] bad\n## Non-goals\nn\n## Open questions\n- [x] q\n');
  byUser(wt, 'approve', 'prd');
  ok(wt, 'advance');
  refused(wt, /once its tasks are loaded/, 'linear', 'publish', '--project', 'Shop');
  write(
    join(dir, 'plan.md'),
    planMd(
      '  - id: core\n    name: Core\n    tasks:\n      - { id: schema, covers: [FR-01], scope: ["src/a/**"], ticket: "Gift card data" }\n      - { id: form, covers: [FR-02], scope: ["src/b/**"], blocked_by: [schema], ticket: "Buy a gift card" }\n  - id: mail\n    name: Mail\n    tasks:\n      - { id: email, covers: [FR-03], scope: ["src/c/**"] }\n',
    ),
  );
  ok(wt, 'plan', 'load');
  assert.throws(() => ok(wt, 'linear', 'publish'), (e: unknown) => e instanceof CliError && /needs --project/.test(e.message));
  const pub = ok(wt, 'linear', 'publish', '--project', 'Shop', '--milestone', 'M3');
  assert.match(pub.message, /3 tickets are queued: Gift card data; Buy a gift card; Mail/, 'a task without ticket: goes under its phase');
  refused(wt, /already being put in Linear/, 'linear', 'publish', '--project', 'Shop');
  const epic = outbox().find((w) => w.publish?.role === 'epic')!;
  assert.deepEqual([epic.kind, epic.payload.title, epic.payload.project, epic.payload.milestone], ['createIssue', 'Gift cards', 'Shop', 'M3']);
  assert.match(ok(wt, 'next').data!.procedure as string, /linear-sync\.md$/);
  refused(wt, /cairn needs its key/, 'linear', 'sent', epic.id, '--ref', 'https://linear.app/x');
  assert.match(ok(wt, 'linear', 'sent', epic.id, '--ref', 'SAV-300').message, /SAV-300 is the epic; 3 tickets queued under it/);
  const tickets = outbox().filter((w) => w.publish?.role === 'ticket');
  assert.deepEqual(tickets.map((w) => [w.payload.title, w.payload.parentId]), [['Gift card data', 'SAV-300'], ['Buy a gift card', 'SAV-300'], ['Mail', 'SAV-300']]);
  ok(wt, 'linear', 'sent', tickets[0].id, '--ref', 'SAV-301');
  assert.ok(!outbox().some((w) => w.kind === 'relation'), 'links wait until every ticket has a key');
  ok(wt, 'linear', 'sent', tickets[1].id, '--ref', 'SAV-302');
  ok(wt, 'linear', 'sent', tickets[2].id, '--ref', 'SAV-303');
  assert.deepEqual(outbox().filter((w) => w.kind === 'relation').map((w) => w.payload), [{ id: 'SAV-302', blockedBy: ['SAV-301'] }]);
  const s = state();
  assert.equal(s.linear!.epic, 'SAV-300');
  assert.deepEqual(s.phases.flatMap((p) => p.tasks.map((t) => [t.id, t.issue])), [['schema', 'SAV-301'], ['form', 'SAV-302'], ['email', 'SAV-303']]);
  assert.deepEqual(s.linear!.issues.find((i) => i.key === 'SAV-302')!.requirements, ['FR-02']);
  // A re-plan keeps the filed keys by ticket name.
  ok(wt, 'plan', 'load', '--replan');
  assert.equal(state().phases[0].tasks[1].issue, 'SAV-302');
  sync(wt);
  // From here it moves like an imported plan: the epic at the start, each ticket with its own tasks.
  ok(wt, 'advance');
  assert.deepEqual(outbox().filter((w) => w.kind === 'status').map((w) => w.target), ['SAV-300']);
  ok(wt, 'task', 'start', 'schema');
  assert.ok(outbox().some((w) => w.dedupe === 'status:SAV-301:inProgress'));
  assert.ok(!outbox().some((w) => w.dedupe === 'status:SAV-302:inProgress'));
  g(repo, 'worktree', 'remove', '--force', `${wt}--schema`);
  g(repo, 'worktree', 'remove', '--force', wt);
});

test('linear pure: where a filed follow-up goes, and the issue it links back to', () => {
  const plan = { project: 'Acme MVP', milestone: 'M3 App shell' };
  // No follow-up project: as before, the plan's project and milestone.
  assert.deepEqual(followUpPlacement({ team: 'SAV' }, plan, {}), { project: 'Acme MVP', milestone: 'M3 App shell', labels: ['cairn-follow-up'] });
  // A follow-up project: no milestone, so the plan's milestone holds planned work only.
  const cfg = { team: 'SAV', followUpProject: 'Acme Follow-ups' };
  assert.deepEqual(followUpPlacement(cfg, plan, {}), { project: 'Acme Follow-ups', labels: ['cairn-follow-up'] });
  // Blocks the milestone: stays in the plan's milestone, with the label (default or configured).
  assert.deepEqual(followUpPlacement(cfg, plan, { blocksMilestone: true }), { project: 'Acme MVP', milestone: 'M3 App shell', labels: ['cairn-follow-up', 'blocks-milestone'] });
  assert.deepEqual(followUpPlacement({ ...cfg, blocksMilestoneLabel: 'must-fix' }, plan, { blocksMilestone: true }).labels, ['cairn-follow-up', 'must-fix']);
  assert.deepEqual(followUpPlacement(cfg, {}, {}), { project: 'Acme Follow-ups', labels: ['cairn-follow-up'] });

  const i = (key: string, parent?: string, released = false) => ({ key, title: key, ...(parent ? { parent } : {}), ...(released ? { released: { at: 'x', reason: 'r' } } : {}) }) as LinearIssue;
  assert.equal(followUpParent({ epic: 'SAV-29', issues: [i('SAV-40', 'SAV-30')], known: [] }), 'SAV-29');
  assert.equal(followUpParent({ issues: [i('SAV-40', 'SAV-30'), i('SAV-41', 'SAV-30'), i('SAV-50', 'SAV-31', true)], known: [] }), 'SAV-30');
  assert.equal(followUpParent({ issues: [i('SAV-40', 'SAV-30'), i('SAV-41', 'SAV-31')], known: [] }), undefined);
  assert.equal(followUpParent({ issues: [i('SAV-40')], known: [] }), 'SAV-40');

  assert.throws(() => linearConfig({ maxParallel: 1, autoCommit: true, linear: { team: 'SAV', followUpProject: ' ' } }), (e: unknown) => e instanceof Refusal && /followUpProject/.test(e.message));
  assert.throws(() => linearConfig({ maxParallel: 1, autoCommit: true, linear: { team: 'SAV', blocksMilestoneLabel: '' } }), (e: unknown) => e instanceof Refusal && /blocksMilestoneLabel/.test(e.message));
});

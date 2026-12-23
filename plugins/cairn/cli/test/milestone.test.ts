import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { run } from '../src/main.ts';
import { briefHash, splitMilestone, type MilestoneRecord } from '../src/milestone.ts';
import { loadState, saveState } from '../src/state.ts';
import type { LinearIssue } from '../src/types.ts';
import { readText, Refusal } from '../src/util.ts';
import { fakeGh } from './handsoff-helpers.ts';
import { pd } from './plandir.ts';
import { fakeOrca } from './fakeorca.ts';
import { forgetOrca } from '../src/host.ts';
import { lanesOf, type LaneSession } from '../src/commands/milestone.ts';

const EPIC_TEXT = '## Goal\nPeople can pay.\n## In scope\n- a card form\n## Out of scope\n- refunds, because that is M2\n## Done when\n- a test card pays';
const LEAF_TEXT = '## What\nOne behaviour.\n## Done when\n- it is seen to work';
const spec = ['cairn-spec'];
const DOC = {
  team: 'SAV',
  project: 'Shop',
  milestone: 'M1 Payments',
  issues: [
    { key: 'SAV-100', title: 'Checkout', milestone: 'M1 Payments', labels: spec, description: EPIC_TEXT, blockedBy: [] as string[] },
    { key: 'SAV-101', title: 'Card form', parent: 'SAV-100', labels: spec, description: LEAF_TEXT, blockedBy: [] as string[] },
    { key: 'SAV-102', title: 'Pay button', parent: 'SAV-100', labels: spec, description: LEAF_TEXT, blockedBy: ['SAV-101'] },
    { key: 'SAV-110', title: 'Receipts', milestone: 'M1 Payments', labels: spec, description: EPIC_TEXT, blockedBy: [] as string[] },
    { key: 'SAV-111', title: 'Email receipt', parent: 'SAV-110', labels: spec, description: LEAF_TEXT, blockedBy: ['SAV-102'] },
    { key: 'SAV-120', title: 'Pick a provider', milestone: 'M1 Payments', labels: ['Decision'], stateType: 'completed', blockedBy: [] as string[] },
  ],
};

// ---------- The split ----------

const issue = (key: string, extra: Partial<LinearIssue> = {}): LinearIssue => ({ key, title: key, blockedBy: [], labels: spec, ...extra });
const texts = (xs: LinearIssue[]) => new Map(xs.map((i) => [i.key, xs.some((x) => x.parent === i.key) ? EPIC_TEXT : LEAF_TEXT]));

test('milestone split: one plan per epic, ordered by what waits on what', () => {
  const xs = [issue('SAV-10', { blockedBy: ['SAV-20'] }), issue('SAV-11', { parent: 'SAV-10' }), issue('SAV-20'), issue('SAV-21', { parent: 'SAV-20' }), issue('SAV-30', { blockedBy: ['OTH-1'] })];
  const { plans, problems } = splitMilestone(xs, [issue('OTH-1', { stateType: 'started' })], texts(xs));
  assert.deepEqual(problems, []);
  assert.deepEqual(plans.map((p) => [p.slug, p.epic, p.issues, p.after, p.waitsOn]), [
    ['sav-20-sav-20', 'SAV-20', ['SAV-20', 'SAV-21'], [], []],
    ['sav-10-sav-10', 'SAV-10', ['SAV-10', 'SAV-11'], ['sav-20-sav-20'], []],
    ['sav-30-sav-30', undefined, ['SAV-30'], [], ['OTH-1']],
  ]);
});

test('milestone split: unspecced tickets and epics that wait on each other stop the run', () => {
  const bare = [issue('SAV-10'), issue('SAV-11', { parent: 'SAV-10', labels: [] })];
  assert.match(splitMilestone(bare, [], texts(bare)).problems.join(' '), /SAV-11 has no "cairn-spec" label/);
  const cross = [issue('SAV-10'), issue('SAV-11', { parent: 'SAV-10', blockedBy: ['SAV-21'] }), issue('SAV-20'), issue('SAV-21', { parent: 'SAV-20' }), issue('SAV-22', { parent: 'SAV-20', blockedBy: ['SAV-11'] })];
  assert.match(splitMilestone(cross, [], texts(cross)).problems.join(' '), /wait on each other's parts.*SAV-10, SAV-20/);
  // A finished epic is no plan; a Decision issue is left out with the reason.
  const done = [issue('SAV-10'), issue('SAV-11', { parent: 'SAV-10', stateType: 'completed' }), issue('SAV-40', { labels: ['Decision'] })];
  const r = splitMilestone([...done, issue('SAV-50')], [], texts([...done, issue('SAV-50')]));
  assert.deepEqual([r.plans.map((p) => p.slug), r.out], [['sav-50-sav-50'], [{ key: 'SAV-40', reason: 'needs a person, not a build' }]]);
});

test('milestone split: work an open plan holds and unspecced loose tickets are left out, and what waits on them says so', () => {
  const xs = [
    issue('SAV-10'), issue('SAV-11', { parent: 'SAV-10', stateType: 'started' }), issue('SAV-12', { parent: 'SAV-10' }),
    issue('SAV-20'), issue('SAV-21', { parent: 'SAV-20', blockedBy: ['SAV-12'] }),
    issue('SAV-30', { labels: ['cairn-follow-up'] }),
    issue('SAV-40'), issue('SAV-41', { parent: 'SAV-40', stateType: 'completed' }),
    issue('SAV-50'), issue('SAV-51', { parent: 'SAV-50', blockedBy: ['SAV-40'] }),
  ];
  const r = splitMilestone(xs, [], texts(xs), 'SAV', new Map([['SAV-11', 'resolver-chain']]));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.out, [{ key: 'SAV-10', reason: 'plan resolver-chain is already building it' }, { key: 'SAV-30', reason: 'not specced' }]);
  assert.deepEqual(r.plans.map((p) => [p.epic, p.after, p.waitsOn]), [['SAV-20', [], ['SAV-12']], ['SAV-50', [], []]]);
});

// ---------- A run in a repo ----------

let repo: string;
let origin: string;
let gh: ReturnType<typeof fakeGh>;
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const ok = (cwd: string, ...argv: string[]) => run(argv, cwd);
const refused = (cwd: string, pattern: RegExp, ...argv: string[]) => assert.throws(() => run(argv, cwd), (e: unknown) => e instanceof Refusal && pattern.test(e.message));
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
const record = (): MilestoneRecord => JSON.parse(readFileSync(join(repo, '.git/cairn/milestones/m1-payments.json'), 'utf8'));
/** Put a started plan where its own session would leave it: at ship with its pull request open. */
function atShip(wt: string, slug: string, draft: boolean): void {
  const s = loadState(pd(wt, slug));
  s.stage = 'ship';
  s.pullRequest = { url: `https://example.test/pull/${slug}`, draft, ...(draft ? { notDone: 1 } : {}), at: new Date().toISOString(), head: 'abc' };
  saveState(pd(wt, slug), s);
  g(wt, 'add', '-A');
  g(wt, 'commit', '-q', '-m', 'ship');
}

before(() => {
  for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' })) process.env[k] = v;
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-milestone-')));
  origin = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-milestone-origin-')));
  g(origin, 'init', '-q', '--bare', '-b', 'main');
  g(repo, 'init', '-q', '-b', 'main');
  mkdirSync(join(repo, '.cairn'), { recursive: true });
  writeFileSync(join(repo, 'README.md'), 'hi\n');
  writeFileSync(join(repo, '.cairn/config.json'), JSON.stringify({ test: 'true', maxParallel: 3, linear: { team: 'SAV' } }));
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'init');
  g(repo, 'remote', 'add', 'origin', origin);
  g(repo, 'push', '-q', '-u', 'origin', 'main');
  gh = fakeGh();
});
after(() => {
  gh.restore();
  rmSync(repo, { recursive: true, force: true });
  rmSync(origin, { recursive: true, force: true });
});

test('milestone lanes: each carries its cost over every session, when it first launched, and the plans that wait on it', () => {
  const plan = (slug: string, after: string[] = []) => ({ slug, title: slug, issues: [], after, waitsOn: [] });
  const at = (plan: string, n: number, usd?: number) => ({ plan, n, sessionId: `${plan}-${n}`, pid: 1, startedAt: `2026-12-0${n}T00:00:00Z`, log: `/x/${n}.log`, ...(usd === undefined ? {} : { usd }) });
  const r = {
    plans: [plan('a'), plan('b', ['a']), plan('c', ['a']), plan('d', ['b'])],
    landed: [{ slug: 'c', at: '2026-12-03T00:00:00Z', sha: 'x' }],
    attempts: [at('a', 1, 1.5), at('a', 2)],
  } as unknown as MilestoneRecord;
  const live = new Map<string, LaneSession>([['a', { alive: true, isBusy: false, agents: [], usd: 2.25, attempt: 2, log: '/x/2.log' }]]);
  const lanes = lanesOf(r, [], live);
  const a = lanes.find((l) => l.slug === 'a')!;
  assert.equal(a.usd, 3.75, 'the ended session as kept, the live one as read');
  assert.equal(a.startedAt, '2026-12-01T00:00:00Z', 'the first launch');
  assert.deepEqual(a.blocks, ['b'], 'a landed plan waits on nothing');
  const b = lanes.find((l) => l.slug === 'b')!;
  assert.deepEqual([b.usd, b.startedAt, b.blocks], [undefined, undefined, ['d']]);
  assert.equal(lanes.find((l) => l.slug === 'd')!.blocks, undefined);
});

test('milestone lanes: a plan\'s tickets are the ones it builds, as the brief counts them', () => {
  const plans = [{ slug: 'a', title: 'A', epic: 'S-1', issues: ['S-1', 'S-2', 'S-3', 'S-4', 'S-5', 'S-6'], after: [], waitsOn: [] }];
  const under = (key: string, extra: Partial<LinearIssue> = {}) => issue(key, { parent: 'S-1', ...extra });
  const issues = [issue('S-1'), under('S-2', { stateType: 'completed' }), under('S-3', { stateType: 'canceled' }), under('S-4'), under('S-5'), issue('S-6', { parent: 'S-5' })];
  assert.deepEqual(lanesOf({ plans, landed: [], issues } as unknown as MilestoneRecord, [])[0]!.issues, ['S-4', 'S-6']);
});

test('milestone new: writes the brief from specced tickets and approves nothing', () => {
  refused(repo, /no milestone run has been set up/, 'milestone', 'status');
  assert.throws(() => run(['milestone', 'new'], repo, JSON.stringify(DOC)), (e: unknown) => e instanceof Refusal && /asked how much rigor/.test(e.message));
  const loose = { ...DOC, issues: DOC.issues.map((i) => (i.key === 'SAV-111' ? { ...i, labels: [] } : i)) };
  assert.throws(() => run(['milestone', 'new', '--level', 'mvp', '--no-proofs'], repo, JSON.stringify(loose)), (e: unknown) => e instanceof Refusal && /not ready for a run: SAV-111 has no "cairn-spec" label/.test(e.message));
  // The config's base wins over the branch the main checkout happens to be on.
  const cfgFile = join(repo, '.cairn/config.json');
  const cfg = readFileSync(cfgFile, 'utf8');
  writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(cfg), base: 'develop' }));
  assert.equal(run(['milestone', 'new', '--level', 'mvp', '--no-proofs', '--slug', 'on-develop'], repo, JSON.stringify(DOC)).data!.base, 'develop');
  rmSync(join(repo, '.git/cairn/milestones/on-develop.json'));
  writeFileSync(cfgFile, cfg);
  const r = run(['milestone', 'new', '--level', 'mvp', '--no-proofs'], repo, JSON.stringify(DOC));
  assert.match(r.message, /^M1 Payments: 3 tickets in 2 plans, not approved yet\.$/m);
  assert.match(r.message, /^Left out: SAV-120 \(already done in Linear\)\.$/m);
  assert.match(r.message, /^2\. SAV-110 Receipts \(1 ticket\): starts after SAV-100$/m);
  assert.doesNotMatch(r.message, /Check: it is seen to work|written summary/, 'the tickets are on the page, not in the chat');
  const page = join(repo, '.cairn/work/milestone-m1-payments/brief.html');
  assert.equal(r.data!.page, page);
  assert.ok(r.message.includes(page));
  assert.match(readFileSync(page, 'utf8'), /SAV-102 Pay button/);
  assert.equal(g(repo, 'status', '--porcelain'), '', 'nothing to commit before the approval');
  // The whole text stays one command away.
  const full = ok(repo, 'milestone', 'status');
  assert.equal((full.data as { pagePath: string }).pagePath, page);
  assert.match(full.message, /^M1 Payments: brief, not approved yet\.$/m);
  assert.match(full.message, /^In: 3 tickets in 2 plans\. Out: SAV-120 \(already done in Linear\)\.$/m);
  assert.match(full.message, /^1\. SAV-100 Checkout \(2 tickets\): can start first$/m);
  assert.match(full.message, /^   - SAV-102 One behaviour\. Check: it is seen to work$/m, 'the brief lists every requirement it approves');
  assert.match(full.message, /^2\. SAV-110 Receipts \(1 ticket\): starts after sav-100-checkout$/m);
  assert.match(full.message, /^The 2 plans go one after another\.$/m);
  assert.equal(record().approval, undefined);
  assert.equal(g(repo, 'branch', '--list', 'milestone/*'), '', 'no branch before the approval');
});

test('milestone page: the summary is checked, its notes can be looked up, and it can be dropped', () => {
  const dir = join(repo, '.cairn/work/milestone-m1-payments');
  const before = briefHash(record());
  assert.match(readFileSync(join(dir, 'tickets.md'), 'utf8'), /# Plan SAV-100: Checkout[\s\S]*<ticket key="SAV-102" title="Pay button">\n\n## What\nOne behaviour\./);
  refused(repo, /there is no summary\.yaml/, 'milestone', 'page', '--summary');
  writeFileSync(join(dir, 'summary.yaml'), 'outcome: People can pay\nchanges:\n  - { plan: SAV-100, before: No way to pay, after: A card form }\n');
  refused(repo, /summary\.yaml has 1 problem/, 'milestone', 'page', '--summary');
  assert.equal(record().summary, undefined, 'a refused page changes nothing');
  writeFileSync(join(dir, 'summary.yaml'), 'outcome: People can pay\nchanges:\n  - { plan: SAV-100, before: No way to pay, after: A card form }\n  - { plan: SAV-110, before: No receipt, after: A receipt by email }\n');
  const r = ok(repo, 'milestone', 'page', '--summary');
  assert.match(r.message, /with its summary: .*brief\.html\n  1\. A card form \(What changes\)\n  2\. A receipt by email/);
  assert.match(readFileSync(join(dir, 'brief.html'), 'utf8'), /A receipt by email/);
  assert.match(ok(repo, 'milestone', 'page').message, /with its summary/, 'the choice is remembered');
  assert.doesNotMatch(ok(repo, 'milestone', 'page', '--no-summary').message, /A card form/);
  ok(repo, 'milestone', 'page', '--summary');
  assert.equal(briefHash(record()), before, 'the approval covers the tickets, not the page');
  // Reading the milestone again starts from a page without the old summary, and says one was asked for.
  const again = run(['milestone', 'new', '--level', 'mvp', '--no-proofs', '--summary'], repo, JSON.stringify(DOC));
  assert.match(again.message, /The user asked for a written summary: have the visual-writer agent write .*summary\.yaml from .*tickets\.md/);
  assert.doesNotMatch(readFileSync(join(dir, 'brief.html'), 'utf8'), /A receipt by email/);
  ok(repo, 'milestone', 'page');
});

test('milestone page: the private copy is asked for only where the repo keeps one, and never touches the approval', () => {
  const cfg = join(repo, '.cairn/config.json');
  const was = readFileSync(cfg, 'utf8');
  const hash = briefHash(record());
  refused(repo, /does not keep copies/, 'milestone', 'page', '--link', 'https://claude.ai/artifact/abc');
  writeFileSync(cfg, JSON.stringify({ ...JSON.parse(was), visual: { publish: 'claude' } }));
  try {
    assert.match(ok(repo, 'milestone', 'page').message, /keeps a private copy on claude\.ai: follow .*visual-copy\.md, then run cairn milestone page m1-payments --link <url>/);
    ok(repo, 'milestone', 'page', '--link', 'https://claude.ai/artifact/abc');
    const copy = (ok(repo, 'milestone', 'status').data as { privateCopy: { url: string; due: boolean } }).privateCopy;
    assert.deepEqual([copy.url, copy.due], ['https://claude.ai/artifact/abc', false]);
    assert.doesNotMatch(ok(repo, 'milestone', 'page').message, /keeps a private copy/, 'the page did not change');
    assert.equal(briefHash(record()), hash);
  } finally {
    writeFileSync(cfg, was);
  }
});

test('milestone approve: only with proof from the user; start is refused until then', () => {
  refused(repo, /brief is not approved yet/, 'milestone', 'start', 'sav-100-checkout');
  refused(repo, /no proof that one did/, 'milestone', 'approve');
  const r = byUser(repo, 'milestone', 'approve');
  assert.match(r.message, /Brief approved\. milestone\/m1-payments starts from main\. These plans can start now: sav-100-checkout/);
  assert.equal(record().approval!.hash, briefHash(record()));
  assert.notEqual(g(repo, 'branch', '--list', 'milestone/m1-payments'), '');
  // The page the user read is on the run's branch, one commit ahead of the base, and the checkout did not move.
  const kept = (r.data as { page: string }).page;
  assert.match(kept, /^docs\/cairn\/milestones\/\d{4}-\d\d-\d\d-m1-payments\.html$/);
  assert.equal(g(repo, 'show', `milestone/m1-payments:${kept}`), readFileSync(join(repo, '.cairn/work/milestone-m1-payments/brief.html'), 'utf8').trim());
  assert.equal(g(repo, 'diff', '--name-only', 'main', 'milestone/m1-payments'), kept, 'and nothing else changed');
  assert.equal(g(repo, 'rev-list', '--count', 'main..milestone/m1-payments'), '1');
  assert.equal(g(repo, 'status', '--porcelain'), '');
  assert.equal(g(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal((ok(repo, 'milestone', 'status').data as { approved: boolean }).approved, true);
  refused(repo, /is approved, and its page stays as it was then/, 'milestone', 'page');
  const n = ok(repo, 'milestone', 'next').data as { toStart: string[]; waiting: { slug: string; on: string[] }[]; done: boolean; maxPlans: number; budgetUsd: number };
  assert.deepEqual([n.toStart, n.waiting, n.done, n.maxPlans, n.budgetUsd], [['sav-100-checkout'], [{ slug: 'sav-110-receipts', on: ['sav-100-checkout'] }], false, 2, 15]);
  // A record changed after the approval is no longer approved.
  const file = join(repo, '.git/cairn/milestones/m1-payments.json');
  const saved = readFileSync(file, 'utf8');
  writeFileSync(file, JSON.stringify({ ...record(), level: 'polished' }));
  refused(repo, /brief changed after it was approved/, 'milestone', 'start', 'sav-100-checkout');
  writeFileSync(file, saved);
});

let first: string;
test('milestone start: the plan begins from the milestone branch with its PRD built and approved by the brief', () => {
  refused(repo, /starts after sav-100-checkout, which has not landed/, 'milestone', 'start', 'sav-110-receipts');
  refused(repo, /"nope" is not a plan of the M1 Payments run/, 'milestone', 'start', 'nope');
  const r = ok(repo, 'milestone', 'start', 'sav-100-checkout');
  first = (r.data as { worktree: string }).worktree;
  assert.match(r.message, /Its PRD is built from 2 tickets and approved by the M1 Payments brief/);
  const s = loadState(pd(first, 'sav-100-checkout'));
  assert.deepEqual([s.stage, s.base, s.milestone, s.level, s.approvals.prd?.via, s.approvals.prd?.milestone], ['prd', 'milestone/m1-payments', 'm1-payments', 'mvp', 'brief', 'm1-payments']);
  const prd = readFileSync(join(pd(first, 'sav-100-checkout'), 'prd.md'), 'utf8');
  assert.match(prd, /\*\*FR-01\*\* One behaviour\. Check: it is seen to work\. \[SAV-101\]/);
  assert.match(prd, /\[SAV-102\]/);
  assert.equal(existsSync(join(pd(first, 'sav-100-checkout'), 'issues', 'SAV-101.md')), true);
  assert.equal(g(first, 'status', '--porcelain'), '', 'everything the start wrote is committed');
  ok(first, 'advance');
  assert.equal(loadState(pd(first, 'sav-100-checkout')).stage, 'plan');
  refused(repo, /already exists/, 'milestone', 'start', 'sav-100-checkout');
  const n = ok(repo, 'milestone', 'next');
  const d = n.data as { toStart: string[]; running: { slug: string; worktree: string }[] };
  assert.match(n.message, /^Building: sav-100-checkout \(plan\)\.$/m);
  assert.deepEqual([d.toStart, d.running.map((x) => x.slug)], [[], ['sav-100-checkout']]);
  type L = { slug: string; key?: string; issues: string[]; where: string; stage?: string; on?: string[] };
  const lanes = (ok(repo, 'milestone', 'status').data as { lanes: L[] }).lanes;
  assert.deepEqual(
    lanes.map((l) => [l.slug, l.key, l.where, l.stage ?? l.on?.join(',')]),
    [
      ['sav-100-checkout', 'SAV-100', 'running', 'plan'],
      ['sav-110-receipts', 'SAV-110', 'waiting', 'sav-100-checkout'],
    ],
    'each plan a lane, led by its epic key',
  );
  assert.deepEqual(lanes[0].issues, ['SAV-101', 'SAV-102'], 'the tickets under the epic, not the epic itself');
  // A session that ended with no pull request is held with the reason, and released again.
  assert.match(ok(repo, 'milestone', 'hold', 'sav-100-checkout', '--why', 'its session ended twice with no pull request').message, /Holding sav-100-checkout/);
  const h = ok(repo, 'milestone', 'next');
  assert.match(h.message, /^Held: sav-100-checkout, its session ended twice with no pull request\.$/m);
  assert.match(h.message, /Nothing can move, and no plan has landed\./);
  assert.equal((h.data as { done: boolean }).done, true);
  ok(repo, 'milestone', 'hold', 'sav-100-checkout', '--clear');
});

test('milestone land: a draft stays out, a ready plan lands, and the next plan can start', () => {
  refused(repo, /has no pull request yet/, 'milestone', 'land', 'sav-100-checkout');
  atShip(first, 'sav-100-checkout', true);
  refused(repo, /is not done: its pull request is a draft/, 'milestone', 'land', 'sav-100-checkout');
  assert.match(ok(repo, 'milestone', 'status').message, /Now: held: its pull request is a draft/);
  refused(repo, /no plan has landed/, 'milestone', 'pr');
  assert.deepEqual((ok(repo, 'milestone', 'next').data as { held: { slug: string }[] }).held.map((x) => x.slug), ['sav-100-checkout']);
  // A draft opened so the slow tests can run on it is still at work: not held, and not landed.
  const waiting = loadState(pd(first, 'sav-100-checkout'));
  waiting.pullRequest!.awaitingSlow = true;
  saveState(pd(first, 'sav-100-checkout'), waiting);
  assert.equal((ok(repo, 'milestone', 'status').data as { lanes: { where: string }[] }).lanes[0].where, 'running');
  refused(repo, /its pull request is a draft/, 'milestone', 'land', 'sav-100-checkout');
  atShip(first, 'sav-100-checkout', false);
  assert.deepEqual((ok(repo, 'milestone', 'next').data as { toLand: string[] }).toLand, ['sav-100-checkout']);
  const r = ok(repo, 'milestone', 'land', 'sav-100-checkout');
  assert.equal((r.data as { checkTickets: boolean }).checkTickets, true, 'landed, whether or not its session has closed it');
  assert.match(r.message, /Check its Linear tickets: cairn linear settle sav-100-checkout/);
  assert.deepEqual((ok(repo, 'milestone', 'next').data as { toStart: string[] }).toStart, ['sav-110-receipts']);
  assert.match(r.message, /Landed sav-100-checkout on milestone\/m1-payments\..* These plans can start now: sav-110-receipts\./);
  assert.match(readFileSync(gh.log, 'utf8'), /pr merge feature\/sav-100-checkout --merge --match-head-commit [0-9a-f]{40}/);
  assert.doesNotMatch(r.message, /gh pr merge/, 'no hint to merge by hand');
  assert.match(ok(repo, 'milestone', 'land', 'sav-100-checkout').message, /already landed/);
  const landedLane = (ok(repo, 'milestone', 'status').data as { lanes: { slug: string; where: string }[] }).lanes[0];
  assert.deepEqual([landedLane.slug, landedLane.where], ['sav-100-checkout', 'landed']);

  const second = (ok(repo, 'milestone', 'start', 'sav-110-receipts').data as { worktree: string }).worktree;
  const s = loadState(pd(second, 'sav-110-receipts'));
  assert.equal(s.approvals.prd?.via, 'brief');
  // SAV-102 is open in Linear but built: the plan that built it has landed.
  assert.match(readFileSync(join(pd(second, 'sav-110-receipts'), 'prd.md'), 'utf8'), /## Outside blockers\n- SAV-102: go ahead, because plan sav-100-checkout built it/);
});

test('milestone pr: a draft while a plan has not landed, listing what did', () => {
  const r = ok(repo, 'milestone', 'pr');
  const d = r.data as { draft: boolean; title: string; body: string };
  assert.match(r.message, /opened as a draft \(1 plan not landed\): https:\/\/example\.test\/pull\/7/);
  assert.deepEqual([d.draft, d.title], [true, 'M1 Payments (1 of 2 plans)']);
  assert.match(d.body, /### Landed\n- sav-100-checkout: https:\/\/example\.test\/pull\/sav-100-checkout/);
  assert.match(d.body, /### Not landed\n- sav-110-receipts: prd/);
  assert.match(d.body, /^Tickets in the landed plans: .*SAV-101/m);
  assert.doesNotMatch(d.body, /\b(close[sd]?|fix(es|ed)?|resolve[sd]?|complete[sd]?|implement(s|ed)?) SAV-\d+/i, 'a second closing pull request would hold the tickets open');
  assert.doesNotMatch(d.body, /SAV-111/);
  assert.match(readFileSync(gh.log, 'utf8'), /pr create --base main --head milestone\/m1-payments .*--draft/);
});

// ---------- Sessions the CLI launches and watches ----------

/** A stand-in for `claude`: writes a transcript where Claude Code would, under the session id it was given, then waits. */
function fakeClaude(dir: string): string {
  const bin = join(dir, 'claude');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const id = process.argv[process.argv.indexOf('--session-id') + 1];
const proj = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'p');
fs.mkdirSync(path.join(proj, id, 'subagents'), { recursive: true });
fs.writeFileSync(path.join(proj, id + '.env'), String(process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS));
const line = (o) => JSON.stringify(o) + '\\n';
fs.writeFileSync(path.join(proj, id + '.jsonl'),
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } }) +
  line({ type: 'cost-state', totalCostUSD: 1.25 }));
fs.writeFileSync(path.join(proj, id, 'subagents', 'agent-a.meta.json'), JSON.stringify({ description: 'Build card form', model: 'sonnet', finished: false }));
fs.writeFileSync(path.join(proj, id, 'subagents', 'agent-a.jsonl'), line({ type: 'user', timestamp: new Date().toISOString(), message: { content: 'Brief: /x/briefs/card-form-build.md' } }) + line({ type: 'assistant', timestamp: new Date().toISOString(), message: { id: 'm1', model: 'claude-sonnet-5-5', usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'tool_use', id: 'u1', name: 'Edit', input: { file_path: '/x/src/card.ts' } }] } }));
setTimeout(() => {}, 60000);
`,
  );
  chmodSync(bin, 0o755);
  return bin;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

test('milestone launch: the CLI starts the session, watches it, runs it once more, then holds the plan', async () => {
  const tools = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-claude-')));
  const prior = { bin: process.env.CAIRN_CLAUDE, cfg: process.env.CLAUDE_CONFIG_DIR };
  process.env.CAIRN_CLAUDE = fakeClaude(tools);
  process.env.CLAUDE_CONFIG_DIR = join(tools, 'config');
  try {
    refused(repo, /has no session/, 'milestone', 'session', 'sav-110-receipts');
    const a = ok(repo, 'milestone', 'launch', 'sav-110-receipts').data as { pid: number; attempt: number; log: string; sessionId: string };
    assert.equal(a.attempt, 1);
    assert.match(a.log, /\.cairn\/work\/sav-110-receipts\/sessions\/1\.log$/);
    refused(repo, /session is already running/, 'milestone', 'launch', 'sav-110-receipts');
    await settle();
    assert.equal(readFileSync(join(tools, 'config', 'projects', 'p', `${a.sessionId}.env`), 'utf8'), '0', 'the session never stops waiting on its background agents');
    type S = { alive: boolean; activity?: string; agents: { description: string; activity?: string }[]; usd?: number };
    const lane = () => (ok(repo, 'milestone', 'status').data as { lanes: { slug: string; session?: S }[]; costUsd: number }).lanes.find((l) => l.slug === 'sav-110-receipts')!;
    const live = lane().session!;
    assert.deepEqual([live.alive, live.activity, live.agents[0]?.description, live.agents[0]?.activity, live.usd], [true, 'Bash npm test', 'Build card form', 'Edit src/card.ts', 1.25]);
    const full = ok(repo, 'milestone', 'session', 'sav-110-receipts').data as { slug: string; attempt: number; alive: boolean; activity?: string; agents: Record<string, unknown>[] };
    assert.deepEqual([full.slug, full.attempt, full.alive, full.activity], ['sav-110-receipts', 1, true, 'Bash npm test']);
    assert.deepEqual([full.agents[0]?.agentId, full.agents[0]?.brief, full.agents[0]?.status, full.agents[0]?.call, full.agents[0]?.tokensLive], ['a', 'card-form-build', 'working', 'Edit src/card.ts', 15]);
    assert.equal((ok(repo, 'milestone', 'status').data as { startedAt?: string }).startedAt, record().approval?.at, 'the run counts from the brief approval');

    // Nothing to act on while the session runs: wait sleeps to its timeout. A plan already asking when it began is not news.
    const wt = (ok(repo, 'milestone', 'status').data as { lanes: { slug: string; worktree?: string }[] }).lanes.find((l) => l.slug === 'sav-110-receipts')!.worktree!;
    const st = loadState(pd(wt, 'sav-110-receipts'));
    st.step = { stage: st.stage, name: 'asking', at: new Date().toISOString() } as typeof st.step;
    saveState(pd(wt, 'sav-110-receipts'), st);
    const t0 = Date.now();
    const quiet = ok(repo, 'milestone', 'wait', '--timeout', '1');
    assert.ok(Date.now() - t0 >= 900, 'slept to the timeout');
    assert.ok(!(quiet.data as { reasons: string[] }).reasons.some((x) => x.includes('sav-110-receipts')), quiet.message);
    assert.match(ok(repo, 'milestone', 'next').message, /Waiting on you: sav-110-receipts/);

    process.kill(a.pid);
    await settle();
    ok(repo, 'milestone', 'status');
    assert.equal(record().attempts?.[0]?.endedAt, undefined, 'status shows the end without writing it');
    const n = ok(repo, 'milestone', 'next');
    assert.deepEqual((n.data as { toRelaunch: string[] }).toRelaunch, ['sav-110-receipts']);
    assert.match(n.message, /Run again: sav-110-receipts/);
    assert.match(ok(repo, 'milestone', 'wait', '--timeout', '0').message, /sav-110-receipts's session ended with no pull request/);

    const b = ok(repo, 'milestone', 'launch', 'sav-110-receipts').data as { pid: number; attempt: number };
    assert.equal(b.attempt, 2);
    await settle();
    process.kill(b.pid);
    await settle();
    const h = ok(repo, 'milestone', 'next');
    assert.match(h.message, /Held: sav-110-receipts, its session ended twice with no pull request \(log: .*2\.log\)/);
    assert.equal((h.data as { costUsd: number }).costUsd, 2.5, 'both runs counted');
    assert.equal((ok(repo, 'milestone', 'status').data as { lanes: { slug: string; usd?: number }[] }).lanes.find((l) => l.slug === 'sav-110-receipts')?.usd, 2.5, 'the lane counts both runs too');
    refused(repo, /is held/, 'milestone', 'launch', 'sav-110-receipts');
  } finally {
    process.env.CAIRN_CLAUDE = prior.bin;
    process.env.CLAUDE_CONFIG_DIR = prior.cfg;
    if (prior.bin === undefined) delete process.env.CAIRN_CLAUDE;
    if (prior.cfg === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    rmSync(tools, { recursive: true, force: true });
  }
});

test('milestone launch in Orca: the session runs in an Orca terminal, its steps show there, and closing it holds the plan', async () => {
  const tools = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-orca-run-')));
  const prior = { bin: process.env.CAIRN_CLAUDE, cfg: process.env.CLAUDE_CONFIG_DIR, orca: process.env.CAIRN_ORCA, self: process.env.CAIRN_SELF, host: process.env.CAIRN_HOST };
  // A claude that also prints one step of its stream, so the terminal has something to show.
  const claude = fakeClaude(tools);
  writeFileSync(claude, readFileSync(claude, 'utf8').replace("setTimeout(() => {}, 60000);", "process.stdout.write(line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } }));\nsetTimeout(() => {}, 60000);"));
  const f = fakeOrca(tools, repo);
  Object.assign(process.env, { CAIRN_CLAUDE: claude, CLAUDE_CONFIG_DIR: join(tools, 'config'), CAIRN_ORCA: f.bin, CAIRN_SELF: join(import.meta.dirname, '../src/main.ts') });
  delete process.env.CAIRN_HOST;
  forgetOrca();
  try {
    ok(repo, 'milestone', 'hold', 'sav-110-receipts', '--clear');
    assert.deepEqual((ok(repo, 'milestone', 'next').data as { toRelaunch: string[] }).toRelaunch, ['sav-110-receipts'], 'a hold the user cleared stays cleared');
    const a = ok(repo, 'milestone', 'launch', 'sav-110-receipts');
    const d = a.data as { pid: number; host?: string; terminal?: string; log: string };
    assert.deepEqual([d.host, d.terminal], ['orca', 'term_1'], a.message);
    assert.match(a.message, /in an Orca terminal/);
    const made = f.calls().find((c) => c[0] === 'terminal' && c[1] === 'create')!;
    assert.match(made[made.indexOf('--title') + 1]!, /^SAV-110 sav-110-receipts$/);
    assert.match(made[made.indexOf('--command') + 1]!, /^'?env'? '?CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0'? .*--output-format stream-json 2>&1 \| .* milestone feed /);
    await settle();
    for (let i = 0; i < 30 && !readText(d.log)?.includes('▸ Bash npm test'); i++) await settle();
    assert.match(readText(d.log) ?? '', /▸ Bash npm test/, 'the step reached the log');
    const lane = (ok(repo, 'milestone', 'status').data as { lanes: { slug: string; session?: { alive: boolean; host?: string } }[] }).lanes.find((l) => l.slug === 'sav-110-receipts')!;
    assert.deepEqual([lane.session?.alive, lane.session?.host], [true, 'orca'], JSON.stringify(lane));

    // next reads the run and sends each plan's card to Orca's board, once.
    assert.match(ok(repo, 'milestone', 'next').message, /In Orca: each plan session runs in its own Orca terminal/);
    const cards = () => f.calls().filter((c) => c[0] === 'worktree' && c[1] === 'set' && c.includes('--comment'));
    // The plan is still asking (the test before left it so): its card says so and gets the unread dot.
    const mine = cards().find((c) => c[3]!.endsWith('feature-sav-110-receipts'))!;
    assert.deepEqual([mine[mine.indexOf('--comment') + 1], mine.includes('--unread')], ['Needs you', true], JSON.stringify(cards()));
    assert.ok(f.calls().some((c) => c[1] === 'set' && c.includes('--linear-issue') && c.includes('SAV-110')), 'the card links its Linear key');
    assert.ok(cards().some((c) => c[c.indexOf('--comment') + 1] === 'Landed on milestone/m1-payments'), 'the landed plan shows as landed');
    const sent = cards().length;
    ok(repo, 'milestone', 'next');
    assert.equal(cards().length, sent, 'an unchanged card is not sent again');

    f.close();
    process.kill(d.pid);
    await settle();
    const h = ok(repo, 'milestone', 'next');
    assert.match(h.message, /Held: sav-110-receipts, its terminal was closed in Orca/);
    assert.ok(cards().some((c) => c[c.indexOf('--comment') + 1] === 'Held: its terminal was closed in Orca'));
  } finally {
    for (const [k, v] of Object.entries({ CAIRN_CLAUDE: prior.bin, CLAUDE_CONFIG_DIR: prior.cfg, CAIRN_ORCA: prior.orca, CAIRN_SELF: prior.self, CAIRN_HOST: prior.host })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    forgetOrca();
    rmSync(tools, { recursive: true, force: true });
  }
});

test('milestone launch: a plan not started yet gets its worktree and its session in one go', async () => {
  const tools = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-fresh-')));
  const prior = { CAIRN_CLAUDE: process.env.CAIRN_CLAUDE, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  Object.assign(process.env, { CAIRN_CLAUDE: fakeClaude(tools), CLAUDE_CONFIG_DIR: join(tools, 'config') });
  let pid: number | undefined;
  try {
    const doc = { ...DOC, milestone: 'M2 Refunds', issues: [{ key: 'SAV-200', title: 'Refund button', milestone: 'M2 Refunds', labels: spec, description: LEAF_TEXT, blockedBy: [] }] };
    run(['milestone', 'new', '--level', 'mvp', '--no-proofs'], repo, JSON.stringify(doc));
    byUser(repo, 'milestone', 'approve', 'm2-refunds');
    const r = ok(repo, 'milestone', 'launch', 'sav-200-refund-button', '--run', 'm2-refunds');
    const d = r.data as { pid: number; attempt: number; worktree: string };
    pid = d.pid;
    assert.equal(d.attempt, 1);
    assert.equal(loadState(pd(d.worktree, 'sav-200-refund-button')).approvals.prd?.via, 'brief');
    const lane = (ok(repo, 'milestone', 'status', 'm2-refunds').data as { lanes: { where: string; worktree?: string; session?: { alive: boolean } }[] }).lanes[0]!;
    assert.deepEqual([lane.where, lane.worktree, lane.session?.alive], ['running', d.worktree, true]);
  } finally {
    if (pid !== undefined) process.kill(pid);
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tools, { recursive: true, force: true });
  }
});

test('milestone approve: a page that cannot be kept, or that was changed since, never stops the approval', () => {
  const doc = (n: number) => ({ ...DOC, milestone: `M${n} Extra`, issues: [{ key: `SAV-${n}00`, title: 'Extra', milestone: `M${n} Extra`, labels: spec, description: LEAF_TEXT, blockedBy: [] }] });
  // Its branch is checked out somewhere: moving it there would leave that worktree behind its own branch.
  run(['milestone', 'new', '--level', 'mvp', '--no-proofs'], repo, JSON.stringify(doc(3)));
  const wt = join(realpathSync(mkdtempSync(join(tmpdir(), 'cairn-wt-'))), 'wt');
  g(repo, 'worktree', 'add', '-q', '-b', 'milestone/m3-extra', wt, 'main');
  const a = byUser(repo, 'milestone', 'approve', 'm3-extra');
  assert.match(a.message, /Brief approved\..*The brief's page could not be kept on milestone\/m3-extra: milestone\/m3-extra is checked out in a worktree\./);
  assert.equal((ok(repo, 'milestone', 'status', 'm3-extra').data as { approved: boolean }).approved, true);
  g(repo, 'worktree', 'remove', '--force', wt);
  // A file edited after it was drawn is not what the run was approved from: the page is drawn again.
  run(['milestone', 'new', '--level', 'mvp', '--no-proofs'], repo, JSON.stringify(doc(4)));
  writeFileSync(join(repo, '.cairn/work/milestone-m4-extra/brief.html'), 'not the brief');
  const b = byUser(repo, 'milestone', 'approve', 'm4-extra').data as { page: string };
  assert.match(g(repo, 'show', `milestone/m4-extra:${b.page}`), /^<!DOCTYPE html>[\s\S]*SAV-400/);
  // Approved again after a ticket changed: the page is replaced where it was, not added beside it.
  const changed = doc(4);
  changed.issues[0].description = `${LEAF_TEXT}\n\n## Notes\nKeep the old address.`;
  run(['milestone', 'new', '--level', 'mvp', '--no-proofs'], repo, JSON.stringify(changed));
  assert.match(ok(repo, 'milestone', 'status', 'm4-extra', '--full').message, /=== SAV-400 Extra[\s\S]*Keep the old address\./);
  const file = join(repo, '.git/cairn/milestones/m4-extra.json');
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...rec, keptPage: b.page.replace(/\d{4}-\d\d-\d\d/, '2026-01-02') }));
  const c = byUser(repo, 'milestone', 'approve', 'm4-extra').data as { page: string };
  assert.match(c.page, /2026-01-02-m4-extra/, 'the first name is kept on a later day');
  assert.match(g(repo, 'show', `milestone/m4-extra:${c.page}`), /Keep the old address/);
});

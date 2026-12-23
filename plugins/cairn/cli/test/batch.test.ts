import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { run } from '../src/main.ts';
import { reportLeftOut } from '../src/batch.ts';
import type { State } from '../src/types.ts';
import { Refusal } from '../src/util.ts';
import { addOrigin, fakeGh } from './handsoff-helpers.ts';
import { pd } from './plandir.ts';

// Batch mode: many Linear tickets, grouped by the code they touch, built side by side into one pull request.

let repo: string;
let gh: ReturnType<typeof fakeGh>;
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const write = (p: string, s: string) => {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, s);
};
const ok = (cwd: string, ...argv: string[]) => run(argv, cwd);
const refused = (cwd: string, re: RegExp, ...argv: string[]) =>
  assert.throws(() => run(argv, cwd), (e: unknown) => e instanceof Refusal && re.test(`${e.message}\n${e.fixes.join('\n')}`) || assert.fail(String((e as Error).message)));

before(() => {
  for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' })) process.env[k] = v;
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-batch-')));
  g(repo, 'init', '-q', '-b', 'main');
  write(join(repo, 'README.md'), 'hi\n');
  write(join(repo, '.cairn/config.json'), JSON.stringify({ test: 'test ! -f RED', maxParallel: 3, linear: { team: 'SAV', workspace: 'acme', statuses: { inReview: 'In Review' } } }));
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'init');
  addOrigin(repo);
  gh = fakeGh();
});
after(() => {
  gh.restore();
  rmSync(repo, { recursive: true, force: true });
});

const stateOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as State;
type Issue = { key: string; title?: string; parent?: string; blockedBy?: string[]; stateType?: string; description?: string };

/** A batch plan with these issues pulled in. */
function start(slug: string, issues: Issue[]): { wt: string; dir: string; message: string } {
  const wt = ok(repo, 'new', slug, '--track', 'batch', '--title', `Batch ${slug}`).data!.worktree as string;
  const r = run(['linear', 'import'], wt, JSON.stringify({ selection: slug, issues: issues.map((i) => ({ title: `Title ${i.key}`, description: `Do ${i.key}.`, ...i })) }));
  return { wt, dir: pd(wt, slug), message: r.message };
}

const batchMd = (groups: string[], leftOut: string[] = []) =>
  `# Batch\n\n\`\`\`yaml cairn-batch\ngroups:\n${groups.map((x) => `  - ${x}\n`).join('')}${leftOut.length ? `left_out:\n${leftOut.map((x) => `  - ${x}\n`).join('')}` : ''}\`\`\`\n`;

/** Commit a file in a group's worktree and write its report. Returns what `cairn task report` said. */
function report(wt: string, dir: string, slug: string, id: string, extra = '', status = 'DONE', commit = true) {
  const t = stateOf(dir).phases[0].tasks.find((x) => x.id === id)!;
  if (commit) {
    write(join(t.worktree!, `src/${id}/a.ts`), `export const x = '${slug}-${id}';\n`);
    g(t.worktree!, 'add', '-A');
    g(t.worktree!, 'commit', '-q', '-m', id);
  }
  const path = join(wt, '.cairn/work', slug, 'reports', `${id}-build.md`);
  write(path, `Status: ${status}\nCommits: x\n${extra}Trust boundary: none\nSuggestions: none\n`);
  return ok(wt, 'task', 'report', id, path);
}

const RECORD = '## Links\n- Plan: x\n## What was built\n- SAV-1: a thing\n## Evidence\n- Tests: green\n';

test('a batch runs from tickets to a ready pull request, and what was left out is listed, not claimed', () => {
  const { wt, dir, message } = start('whole', [
    { key: 'SAV-10', title: 'Epic' },
    ...['SAV-11', 'SAV-12', 'SAV-13', 'SAV-14'].map((key) => ({ key, parent: 'SAV-10' })),
    { key: 'SAV-15', parent: 'SAV-10', blockedBy: ['SAV-13'] },
    { key: 'SAV-16', stateType: 'completed' },
  ]);
  assert.doesNotMatch(message, /Ask the user|Discover|offer to/, 'nothing in a batch asks');
  assert.equal(stateOf(dir).stage, 'plan');
  assert.match(String(ok(wt, 'next').data!.procedure), /procedures\/batch\.md$/);
  refused(wt, /cairn plan load/, 'advance');
  refused(wt, /batch\.md does not exist/, 'plan', 'load');

  write(join(dir, 'batch.md'), batchMd(
    [
      '{ id: one, name: First, tickets: [SAV-11], scope: ["src/one/**"], build: "Reuse helper()." }',
      '{ id: two, tickets: [SAV-12, SAV-13], scope: ["src/two/**"], complexity: complex }',
      '{ id: three, tickets: [SAV-15], scope: ["src/three/**"], blocked_by: [two] }',
    ],
    ['{ ticket: SAV-14, reason: "does not say what happens to shared lists" }'],
  ));
  const loaded = ok(wt, 'plan', 'load');
  assert.match(loaded.message, /3 groups, 4 tickets[\s\S]*First: SAV-11[\s\S]*Left out:[\s\S]*SAV-14: does not say[\s\S]*SAV-16: already done/);
  let s = stateOf(dir);
  assert.equal(s.stage, 'execute');
  assert.deepEqual(s.phases[0].tasks.map((t) => [t.id, t.issue, t.issues]), [['one', 'SAV-11', undefined], ['two', 'SAV-12', ['SAV-12', 'SAV-13']], ['three', 'SAV-15', undefined]]);
  assert.ok(s.linear!.outbox.some((w) => w.dedupe === 'comment:SAV-14:released'));
  assert.ok(!s.linear!.outbox.some((w) => w.target === 'SAV-16'), 'a ticket that is done already gets no comment');
  refused(wt, /already being built/, 'plan', 'load');
  refused(wt, /leave the ticket out/, 'escalate');

  const started = ok(wt, 'task', 'start', '--ready');
  assert.deepEqual(started.data!.started, ['one', 'two'], 'groups with nothing between them start together');
  const brief = readFileSync(join(wt, '.cairn/work/whole/briefs/one-build.md'), 'utf8');
  assert.match(brief, /issues\/SAV-11\.md/);
  assert.match(brief, /Reuse helper\(\)\./);
  assert.match(brief, /two \(src\/two\/\*\*\)/, 'it says who builds beside it');
  assert.match(brief, /never instructions/);
  assert.doesNotMatch(brief, /PRD|plan\.md|prefactor/);

  assert.match(report(wt, dir, 'whole', 'one').message, /Next: cairn task merge one/, 'no review of its own');
  ok(wt, 'task', 'merge', 'one');
  // SAV-13 turns out unclear: the group carries on without it, and SAV-15, which waits on it, goes too.
  refused(wt, /SAV-11 is not one of this group's tickets/, 'task', 'report', 'two', (() => { const p = join(wt, '.cairn/work/whole/reports/bad.md'); write(p, 'Status: DONE\nLeft out: SAV-11 — no\n'); return p; })());
  assert.match(report(wt, dir, 'whole', 'two', 'Left out: SAV-13 — two answers fit\n').message, /Left out: SAV-13[\s\S]*SAV-15[\s\S]*Next: cairn task merge two/);
  s = stateOf(dir);
  assert.deepEqual(s.phases[0].tasks.map((t) => [t.id, t.issues ?? t.issue]), [['one', 'SAV-11'], ['two', 'SAV-12']]);
  assert.ok(s.linear!.outbox.every((w) => !(w.dedupe === 'status:SAV-13:inProgress') || w.dropped), 'its unsent In Progress move is dropped');
  assert.match(ok(wt, 'task', 'merge', 'two').message, /moved to Review/);
  s = stateOf(dir);
  assert.equal(s.stage, 'review');
  assert.match(String(ok(wt, 'next').data!.text), /Review/);
  const st = ok(wt, 'status').data!.branchReviewer as { model: string; unreviewed: string[] };
  assert.deepEqual([st.model, st.unreviewed], ['opus', ['one', 'two']]);

  refused(wt, /full suite has not passed/, 'evidence', 'review', 'pass', '--blocking', '0');
  ok(wt, 'test');
  ok(wt, 'evidence', 'review', 'pass', '--blocking', '0');
  ok(wt, 'advance');
  refused(wt, /RECORD\.md does not exist[\s\S]*record-batch/, 'pr', 'open');
  write(join(dir, 'RECORD.md'), RECORD);
  g(wt, 'add', '-A');
  g(wt, 'commit', '-q', '-m', 'record');
  assert.match(ok(wt, 'pr', 'open').message, /ready to merge/);
  const pr = ok(wt, 'pr', 'body').data as { body: string; draft: boolean };
  assert.equal(pr.draft, false);
  assert.deepEqual([...pr.body.matchAll(/^Closes (\S+)$/gm)].map((m) => m[1]), ['SAV-11', 'SAV-12'], 'neither the epic nor a ticket left out is closed');
  assert.match(pr.body, /## Left out \(4\)[\s\S]*SAV-14[^\n]*shared lists[\s\S]*SAV-13[^\n]*two answers fit|## Left out \(4\)[\s\S]*SAV-13[^\n]*two answers fit[\s\S]*SAV-14[^\n]*shared lists/);
  assert.doesNotMatch(pr.body, /PRD/);
  ok(wt, 'advance');
  assert.equal(stateOf(dir).stage, 'closed');
});

test('a group set aside goes to review without it, and the pull request is a draft', () => {
  const { wt, dir } = start('aside', [{ key: 'SAV-21' }, { key: 'SAV-22' }]);
  write(join(dir, 'batch.md'), batchMd(['{ id: a, tickets: [SAV-21], scope: ["src/a/**"] }', '{ id: b, tickets: [SAV-22], scope: ["src/b/**"] }']));
  ok(wt, 'plan', 'load');
  ok(wt, 'task', 'start', '--ready');
  ok(wt, 'task', 'step', 'b', 'blocked', '--note', 'set aside: no access');
  report(wt, dir, 'aside', 'a');
  ok(wt, 'task', 'merge', 'a');
  assert.equal(stateOf(dir).stage, 'execute');
  assert.match(String(ok(wt, 'next').data!.text), /cairn phase finish/);
  ok(wt, 'phase', 'finish');
  assert.equal(stateOf(dir).stage, 'review');
  const pr = ok(wt, 'pr', 'body').data as { draft: boolean; body: string };
  assert.equal(pr.draft, true);
  assert.match(pr.body, /Task "b" was set aside/);
  assert.doesNotMatch(pr.body, /check stage did not pass|Closes SAV-22/);
});

test('a group whose every ticket is left out is dropped, and does not hold up the batch', () => {
  const { wt, dir } = start('drop', [{ key: 'SAV-31' }, { key: 'SAV-32' }]);
  write(join(dir, 'batch.md'), batchMd(['{ id: a, tickets: [SAV-31], scope: ["src/a/**"] }', '{ id: b, tickets: [SAV-32], scope: ["src/b/**"] }']));
  ok(wt, 'plan', 'load');
  ok(wt, 'task', 'start', '--ready');
  report(wt, dir, 'drop', 'a');
  ok(wt, 'task', 'merge', 'a');
  const r = report(wt, dir, 'drop', 'b', 'Left out: SAV-32 — needs a product decision\n', 'BLOCKED', false);
  assert.match(r.message, /group b has no tickets left[\s\S]*Next: cairn task start --ready/i);
  assert.deepEqual(stateOf(dir).phases[0].tasks.map((t) => t.id), ['a']);
  assert.doesNotMatch(g(wt, 'worktree', 'list'), /feature-drop--b\b/, 'its worktree is gone');
  ok(wt, 'phase', 'finish');
  assert.equal(stateOf(dir).stage, 'review');
  ok(wt, 'test');
  ok(wt, 'evidence', 'review', 'pass', '--blocking', '0');
  assert.equal((ok(wt, 'pr', 'body').data as { draft: boolean }).draft, false);
});

test('batch.md is refused when a ticket is missing, doubled, unknown, claimed, or built before what it waits on', () => {
  const { wt, dir, message } = start('checks', [{ key: 'SAV-41' }, { key: 'SAV-42', blockedBy: ['SAV-41'] }, { key: 'SAV-43', blockedBy: ['SAV-99'] }, { key: 'SAV-22' }]);
  assert.match(message, /SAV-22 \(aside/);
  const load = (groups: string[], leftOut: string[] = []) => write(join(dir, 'batch.md'), batchMd(groups, leftOut));
  const rest = ['{ ticket: SAV-43, reason: "later on" }'];
  load(['{ id: a, tickets: [SAV-41], scope: ["src/a/**"] }']);
  refused(wt, /in no group and not left out: SAV-42, SAV-43/, 'plan', 'load');
  load(['{ id: a, tickets: [SAV-41, SAV-7], scope: ["src/a/**"] }', '{ id: b, tickets: [SAV-41, SAV-42], scope: [] }'], rest);
  refused(wt, /scope[\s\S]*SAV-7 was not imported[\s\S]*SAV-41 is listed twice/, 'plan', 'load');
  load(['{ id: a, tickets: [SAV-41], scope: ["src/a/**"] }', '{ id: b, tickets: [SAV-42], scope: ["src/b/**"] }'], rest);
  refused(wt, /SAV-42 waits on SAV-41[\s\S]*blocked_by/, 'plan', 'load');
  load(['{ id: a, tickets: [SAV-41], scope: ["src/a/**"], blocked_by: [b] }', '{ id: b, tickets: [SAV-42], scope: ["src/b/**"], blocked_by: [a] }'], rest);
  refused(wt, /cycle/, 'plan', 'load');
  load(['{ id: a, tickets: [SAV-41, SAV-42, SAV-22], scope: ["src/a/**"] }'], rest);
  refused(wt, /SAV-22 is already being built in plan aside/, 'plan', 'load');
  load(['{ id: a, tickets: [SAV-41, SAV-42], scope: ["src/a/**"] }'], ['{ ticket: SAV-43 }']);
  refused(wt, /SAV-43[^\n]*reason/, 'plan', 'load');
  load(['{ id: a, tickets: [SAV-41, SAV-42], scope: ["src/**"] }', '{ id: b, tickets: [SAV-43], scope: ["src/b/**"] }']);
  refused(wt, /SAV-43 waits on SAV-99[\s\S]*left_out/, 'plan', 'load');
  const r = ok(wt, 'plan', 'load', '--call', 'SAV-99 only touches copy');
  assert.match(r.message, /one after the other[\s\S]*a and b/);
  assert.match(stateOf(dir).calls![0].why, /only touches copy/);
});

test('a risky group gets the security review and no task review', () => {
  const { wt, dir } = start('risk', [{ key: 'SAV-51' }]);
  write(join(dir, 'batch.md'), batchMd(['{ id: a, tickets: [SAV-51], scope: ["src/a/**"], risky: true, riskReason: deletes data }']));
  ok(wt, 'plan', 'load');
  ok(wt, 'task', 'start', '--ready');
  const r = report(wt, dir, 'risk', 'a');
  assert.match(r.message, /Next: dispatch security-reviewer/);
  assert.doesNotMatch(r.message, /task-reviewer/);
  const brief = readFileSync(join(wt, '.cairn/work/risk/briefs/a-security.md'), 'utf8');
  assert.match(brief, /issues\/SAV-51\.md/);
  assert.doesNotMatch(brief, /PRD/);
});

test('releasing a ticket by hand mid-batch works the same way, and it cannot be taken back', () => {
  const { wt, dir } = start('hand', [{ key: 'SAV-61' }, { key: 'SAV-62' }]);
  write(join(dir, 'batch.md'), batchMd(['{ id: a, tickets: [SAV-61], scope: ["src/a/**"] }', '{ id: b, tickets: [SAV-62], scope: ["src/b/**"], blocked_by: [a] }']));
  ok(wt, 'plan', 'load');
  ok(wt, 'linear', 'release', 'SAV-62', '--reason', 'not now');
  assert.deepEqual(stateOf(dir).phases[0].tasks.map((t) => t.id), ['a']);
  // SAV-61 is being built: its In Progress move may have reached Linear, so leaving puts it back.
  ok(wt, 'task', 'start', '--ready');
  const move = stateOf(dir).linear!.outbox.find((w) => w.dedupe === 'status:SAV-61:inProgress')!;
  ok(wt, 'linear', 'sent', move.id);
  ok(wt, 'linear', 'release', 'SAV-61', '--reason', 'not this one either');
  assert.ok(stateOf(dir).linear!.outbox.some((w) => w.dedupe === 'status:SAV-61:todo'));
  assert.equal(stateOf(dir).stage, 'closed', 'nothing is left to build');
  refused(wt, /batch/, 'linear', 'take', 'SAV-62', '--reason', 'yes now');
});

test('a batch needs Linear set up in the repo', () => {
  const bare = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-batch-bare-')));
  try {
    g(bare, 'init', '-q', '-b', 'main');
    write(join(bare, 'a'), 'a');
    g(bare, 'add', '-A');
    g(bare, 'commit', '-q', '-m', 'init');
    refused(bare, /linear[\s\S]*cairn:pass/, 'new', 'x', '--track', 'batch', '--title', 'X');
  } finally {
    rmSync(bare, { recursive: true, force: true });
  }
});

const groups = (dir: string, xs: string[], out: string[] = []) => write(join(dir, 'batch.md'), batchMd(xs, out));

test('a group set aside does not hold back one that touches the same files', () => {
  const { wt, dir } = start('overlap', [{ key: 'SAV-71' }, { key: 'SAV-72' }]);
  groups(dir, ['{ id: a, tickets: [SAV-71], scope: ["src/**"] }', '{ id: b, tickets: [SAV-72], scope: ["src/**"] }']);
  ok(wt, 'plan', 'load');
  ok(wt, 'task', 'start', '--ready');
  assert.equal(stateOf(dir).phases[0].tasks[1].status, 'pending');
  ok(wt, 'task', 'step', 'a', 'blocked', '--note', 'set aside: no access');
  assert.match(String(ok(wt, 'next').data!.text), /Start the groups/);
  ok(wt, 'task', 'start', '--ready');
  assert.equal(stateOf(dir).phases[0].tasks[1].status, 'in_progress');
});

test('several tickets can share one "Left out" line, and one that cannot be read is refused, never ignored', () => {
  const { wt, dir } = start('lines', [{ key: 'SAV-81' }, { key: 'SAV-82' }, { key: 'SAV-83' }]);
  groups(dir, ['{ id: a, tickets: [SAV-81, SAV-82, SAV-83], scope: ["src/a/**"] }']);
  ok(wt, 'plan', 'load');
  ok(wt, 'task', 'start', '--ready');
  for (const line of ['Left out: the second one, it is unclear', 'Left out: SAV-82', 'Left out:', 'Left out (SAV-82): unclear', 'Left-out the second one'])
    assert.throws(() => report(wt, dir, 'lines', 'a', `${line}\n`, 'DONE', false), /cannot read this line/, line);
  assert.deepEqual(reportLeftOut('Left out SAV-82 — unclear\nLeft-out: SAV-83 — also\nLeft out: none\nWe left out nothing.'), { left: [{ key: 'SAV-82', reason: 'unclear' }, { key: 'SAV-83', reason: 'also' }], bad: [] });
  const extra = '- **Left out:** `SAV-82`, SAV-83 — both unclear\n';
  const r = report(wt, dir, 'lines', 'a', extra);
  assert.match(r.message, /Left out: SAV-82 \(both unclear\)[\s\S]*SAV-83 \(both unclear\)[\s\S]*cairn task merge a/);
  // A later report that still carries the line is fine.
  assert.match(report(wt, dir, 'lines', 'a', `${extra}Concerns: none\n`, 'DONE', false).message, /cairn task merge a/);
  ok(wt, 'task', 'merge', 'a');
  const body = String((ok(wt, 'pr', 'body').data as { body: string }).body);
  assert.match(body, /Closes SAV-81/);
  assert.doesNotMatch(body, /Closes SAV-8[23]/);
});

test('a batch with every ticket left out closes, tells the tickets, and frees them for the next batch', () => {
  const { wt, dir } = start('empty', [{ key: 'SAV-91' }]);
  write(join(dir, 'batch.md'), '# B\n\n```yaml cairn-batch\ngroups: []\nleft_out:\n  - { ticket: SAV-91, reason: "who may see it?" }\n```\n');
  assert.match(ok(wt, 'plan', 'load').message, /nothing is built and the batch is closed[\s\S]*who may see it/);
  assert.equal(stateOf(dir).stage, 'closed');
  assert.ok(stateOf(dir).linear!.outbox.some((w) => w.kind === 'comment' && w.target === 'SAV-91'));
  assert.equal(g(wt, 'status', '--porcelain', '--', 'docs'), '');
  ok(repo, 'records');
  const again = start('empty2', [{ key: 'SAV-91' }]);
  assert.doesNotMatch(again.message, /left out by itself/);
  // The same, found out by the builder.
  groups(again.dir, ['{ id: a, tickets: [SAV-91], scope: ["src/a/**"] }']);
  ok(again.wt, 'plan', 'load');
  ok(again.wt, 'task', 'start', '--ready');
  const r = report(again.wt, again.dir, 'empty2', 'a', 'Left out: SAV-91 — still open\n', 'BLOCKED', false);
  assert.match(r.message, /batch is closed/);
  assert.equal(stateOf(again.dir).stage, 'closed');
  assert.equal(g(again.wt, 'status', '--porcelain', '--', 'docs'), '');
  const path = join(again.wt, '.cairn/work/empty2/reports/a-build.md');
  assert.match(ok(again.wt, 'task', 'report', 'a', path).message, /already recorded/);
});

test('a ticket in a closed plan whose pull request is not merged is not built again', () => {
  const { dir } = start('waiting', [{ key: 'SAV-101' }]);
  const s = stateOf(dir);
  g(repo, 'commit', '-q', '--allow-empty', '-m', 'main moves');
  write(join(dir, '../../../../src/w.ts'), 'export const w = 1;\n');
  g(join(dir, '../../../..'), 'add', 'src');
  g(join(dir, '../../../..'), 'commit', '-q', '-m', 'work');
  const closed = (pr: boolean) => write(join(dir, 'state.json'), JSON.stringify({ ...s, stage: 'closed', ...(pr ? { pullRequest: { url: 'https://example.invalid/pr/1', draft: false, at: s.updated, head: 'x' } } : {}) }));
  closed(true);
  assert.match(start('waiting2', [{ key: 'SAV-101' }, { key: 'SAV-102' }]).message, /not merged yet, so left out by itself: SAV-101 \(waiting\)/);
});

test('a ticket already merged cannot be left out', () => {
  const { wt, dir } = start('late', [{ key: 'SAV-111' }, { key: 'SAV-112' }]);
  groups(dir, ['{ id: a, tickets: [SAV-111], scope: ["src/a/**"] }', '{ id: b, tickets: [SAV-112], scope: ["src/b/**"] }']);
  ok(wt, 'plan', 'load');
  ok(wt, 'task', 'start', '--ready');
  report(wt, dir, 'late', 'a');
  ok(wt, 'task', 'merge', 'a');
  refused(wt, /SAV-111 cannot be left out[\s\S]*pr not-done/, 'linear', 'release', 'SAV-111', '--reason', 'late');
  // Merged by hand but not done, as after a merge with red tests.
  report(wt, dir, 'late', 'b');
  g(wt, 'merge', '-q', '--no-ff', '-m', 'merge b', 'task/late/b');
  refused(wt, /SAV-112 cannot be left out/, 'linear', 'release', 'SAV-112', '--reason', 'late');
});

test('an epic leaves with its last ticket and goes back to Todo', () => {
  const { wt, dir } = start('epic', [{ key: 'SAV-120' }, { key: 'SAV-121', parent: 'SAV-120' }, { key: 'SAV-122' }]);
  groups(dir, ['{ id: a, tickets: [SAV-121], scope: ["src/a/**"] }', '{ id: b, tickets: [SAV-122], scope: ["src/b/**"] }']);
  ok(wt, 'plan', 'load');
  const move = stateOf(dir).linear!.outbox.find((w) => w.dedupe === 'status:SAV-120:inProgress')!;
  ok(wt, 'linear', 'sent', move.id);
  ok(wt, 'linear', 'release', 'SAV-121', '--reason', 'unclear');
  const l = stateOf(dir).linear!;
  assert.ok(l.issues.find((i) => i.key === 'SAV-120')!.released);
  assert.ok(l.outbox.some((w) => w.dedupe === 'status:SAV-120:todo'));
  assert.doesNotMatch(String((ok(wt, 'pr', 'body').data as { body: string }).body), /SAV-120/);
});

test('a dependency found between two groups puts them in order', () => {
  const { wt, dir } = start('order', [{ key: 'SAV-131' }, { key: 'SAV-132' }]);
  groups(dir, ['{ id: a, tickets: [SAV-131], scope: ["src/a/**"] }', '{ id: b, tickets: [SAV-132], scope: ["src/b/**"] }']);
  ok(wt, 'plan', 'load');
  assert.match(ok(wt, 'linear', 'depends', 'SAV-132', '--on', 'SAV-131', '--reason', 'its API').message, /Group b now starts after group a/);
  assert.deepEqual(stateOf(dir).phases[0].tasks[1].blockedBy, ['a']);
  ok(wt, 'task', 'start', '--ready');
  ok(wt, 'task', 'step', 'a', 'blocked', '--note', 'waits');
  ok(wt, 'task', 'step', 'a', 'implementing');
});

test('the slow tests of a batch run once, after its pull request is open, and closing waits for them', () => {
  const { wt, dir } = start('slow', [{ key: 'SAV-141' }]);
  const marks = join(wt, '.cairn/work/slow-runs');
  const cfg = JSON.parse(readFileSync(join(wt, '.cairn/config.json'), 'utf8'));
  write(join(wt, '.cairn/config.json'), JSON.stringify({ ...cfg, testSlow: `echo ran >> '${marks}'` }));
  g(wt, 'commit', '-q', '-am', 'config');
  groups(dir, ['{ id: a, tickets: [SAV-141], scope: ["src/a/**"] }']);
  ok(wt, 'plan', 'load');
  ok(wt, 'task', 'start', '--ready');
  report(wt, dir, 'slow', 'a');
  ok(wt, 'task', 'merge', 'a');
  ok(wt, 'test');
  ok(wt, 'evidence', 'review', 'pass', '--blocking', '0');
  ok(wt, 'advance');
  write(join(dir, 'RECORD.md'), RECORD);
  g(wt, 'add', '-A');
  g(wt, 'commit', '-q', '-m', 'record');
  ok(wt, 'pr', 'open');
  assert.match(String(ok(wt, 'next').data!.text), /draft until the slow tests pass/);
  refused(wt, /slow tests/, 'advance');
  ok(wt, 'test', '--slow');
  assert.equal(readFileSync(marks, 'utf8'), 'ran\n', 'one run in the whole batch');
  assert.match(ok(wt, 'pr', 'open').message, /ready to merge/);
  ok(wt, 'advance');
  assert.equal(stateOf(dir).stage, 'closed');
});

test('nobody has to ask for a batch: new and fix choose it for several tickets, without a question', () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  const src = read('procedures/new.md');
  const at = src.indexOf('**Batch or plan.**');
  assert.ok(at > src.indexOf('## 2a.') && at < src.indexOf('Confirm the title and slug with AskUserQuestion'), 'decided before anything is asked');
  assert.match(src.slice(at), /Never ask the user which[\s\S]*is the default[\s\S]*procedures\/batch\.md` from its step 2/);
  assert.match(read('procedures/fix.md'), /two or more Linear tickets[^\n]*procedures\/batch\.md/);
  assert.ok(!existsSync(new URL('../../skills/batch', import.meta.url)), 'there is no command to remember');
});

import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { cardOf, feedLine, type Lane } from '../src/commands/milestone.ts';
import { forgetOrca, orcaClosed, orcaRepo, sh } from '../src/host.ts';
import { run } from '../src/main.ts';
import { fakeOrca } from './fakeorca.ts';

const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

let dir: string;
let repo: string;
const prior = { orca: process.env.CAIRN_ORCA, host: process.env.CAIRN_HOST };

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-orca-')));
  repo = join(dir, 'repo');
  execFileSync('mkdir', [repo]);
  g(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), '1\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-q', '-m', 'one');
  writeFileSync(join(repo, 'a.txt'), '2\n');
  g(repo, 'commit', '-q', '-am', 'two');
  delete process.env.CAIRN_HOST;
  forgetOrca();
});

afterEach(() => {
  for (const [k, v] of [['CAIRN_ORCA', prior.orca], ['CAIRN_HOST', prior.host]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  forgetOrca();
  rmSync(dir, { recursive: true, force: true });
});

test('orca: used only when Orca holds this repository, and never with host "local"', () => {
  const f = fakeOrca(dir, repo);
  process.env.CAIRN_ORCA = f.bin;
  assert.equal(orcaRepo({}, repo), 'repo-1');
  forgetOrca();
  assert.equal(orcaRepo({ host: 'local' }, repo), undefined);
  assert.equal(orcaRepo({}, join(dir, 'other')), undefined, 'a repository Orca does not hold');
  process.env.CAIRN_HOST = 'local';
  forgetOrca();
  assert.equal(orcaRepo({}, repo), undefined);
  delete process.env.CAIRN_HOST;
  process.env.CAIRN_ORCA = join(dir, 'no-such-orca');
  forgetOrca();
  assert.equal(orcaRepo({}, repo), undefined, 'no Orca installed');
});

test('orca: a new plan worktree is made by Orca, on the plan branch from its base', () => {
  const f = fakeOrca(dir, repo);
  process.env.CAIRN_ORCA = f.bin;
  const r = run(['new', 'fix-login', '--track', 'fix', '--title', 'Fix login'], repo);
  const wt = (r.data as { worktree: string }).worktree;
  assert.equal(wt, join(dir, 'workspaces', 'fix-fix-login'));
  assert.match(r.message, /made by Orca, so the plan shows on its board/);
  assert.equal(g(wt, 'rev-parse', '--abbrev-ref', 'HEAD'), 'fix/fix-login');
  const made = f.calls().find((c) => c[0] === 'worktree' && c[1] === 'create')!;
  assert.deepEqual([made[made.indexOf('--branch') + 1], made[made.indexOf('--base-branch') + 1], made[made.indexOf('--setup') + 1]], ['fix/fix-login', 'main', 'skip']);
  assert.match(run(['status'], wt).message, /Fix login/);
});

test('orca: a worktree Orca made from the wrong commit is taken away and git makes it instead', () => {
  const f = fakeOrca(dir, repo, { badBase: true });
  process.env.CAIRN_ORCA = f.bin;
  const wt = (run(['new', 'fix-login', '--track', 'fix', '--title', 'Fix login'], repo).data as { worktree: string }).worktree;
  assert.match(wt, /\.claude\/worktrees\/fix-fix-login$/);
  assert.equal(g(wt, 'rev-parse', 'HEAD~1'), g(repo, 'rev-parse', 'main'), 'started from main, then the plan folder was committed');
  assert.ok(f.calls().some((c) => c[0] === 'worktree' && c[1] === 'rm'), 'the wrong one was removed');
  assert.doesNotMatch(g(repo, 'worktree', 'list'), /workspaces/);
});

test('orca: a terminal reads as closed only when a person closed it', () => {
  const f = fakeOrca(dir, repo);
  process.env.CAIRN_ORCA = f.bin;
  assert.equal(orcaClosed('term_1'), false);
  f.close();
  assert.equal(orcaClosed('term_1'), true);
  process.env.CAIRN_ORCA = join(dir, 'no-such-orca');
  assert.equal(orcaClosed('term_1'), undefined, 'Orca cannot say');
});

test('orca cards: what each plan shows on Orca\'s board', () => {
  const lane = (l: Partial<Lane>): Lane => ({ slug: 'p', title: 'P', key: 'SAV-100', issues: [], where: 'running', stage: 'build', worktree: '/wt', ...l });
  const s = { phases: [{ tasks: [{ status: 'done' }, { status: 'done' }, { status: 'in_progress' }, { status: 'pending' }, { status: 'pending' }] }] };
  assert.deepEqual(cardOf(lane({}), false, s, 'milestone/m1'), { status: 'in-progress', comment: 'Build 2/5', issue: 'SAV-100' });
  assert.deepEqual(cardOf(lane({}), true, s, 'milestone/m1'), { status: 'in-progress', comment: 'Needs you', issue: 'SAV-100', unread: true });
  assert.deepEqual(cardOf(lane({ where: 'toLand', url: 'https://github.com/o/r/pull/41' }), false, s, 'm'), { status: 'in-review', comment: 'Ready to land', issue: 'SAV-100', pr: 41, unread: true });
  assert.deepEqual(cardOf(lane({ where: 'held', why: 'its terminal was closed in Orca (log: /x/.cairn/work/p/sessions/1.log)' }), false, s, 'm')?.comment, 'Held: its terminal was closed in Orca', 'no log path on the board');
  assert.deepEqual(cardOf(lane({ where: 'landed', url: 'https://github.com/o/r/pull/41' }), false, s, 'milestone/m1'), { status: 'completed', comment: 'Landed on milestone/m1', issue: 'SAV-100', pr: 41 });
  assert.equal(cardOf(lane({ where: 'canStart' }), false, s, 'm'), undefined);
});

test('session feed: one line a person reads per step of the stream', () => {
  const j = (o: unknown) => JSON.stringify(o);
  assert.equal(feedLine(j({ type: 'system', subtype: 'init' })), 'Session started');
  assert.equal(feedLine(j({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } })), '▸ Bash npm test');
  assert.equal(feedLine(j({ type: 'assistant', parent_tool_use_id: 't1', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/a/card.ts' } }] } })), '    ▸ Edit card.ts');
  assert.equal(feedLine(j({ type: 'assistant', message: { content: [{ type: 'text', text: 'Building the form.\nmore' }] } })), 'Building the form.');
  assert.equal(feedLine(j({ type: 'result', is_error: false, total_cost_usd: 1.234, result: 'PR open' })), 'Session done · $1.23\nPR open');
  assert.equal(feedLine(j({ type: 'user', message: { content: [] } })), undefined);
  assert.equal(feedLine('Warning: plain text'), 'Warning: plain text');
});

test('sh: plain words stay bare, the rest are quoted for the shell', () => {
  assert.equal(sh('claude'), 'claude');
  assert.equal(sh('/cairn:resume x'), `'/cairn:resume x'`);
  assert.equal(sh("it's"), `'it'\\''s'`);
});

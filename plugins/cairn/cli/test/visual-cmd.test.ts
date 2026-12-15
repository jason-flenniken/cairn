import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { run } from '../src/main.ts';
import { loadState, saveState } from '../src/state.ts';
import { Refusal } from '../src/util.ts';
import { pd } from './plandir.ts';
import { DATA, PRD } from './visual-fixture.ts';

const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const repos: string[] = [];
after(() => repos.forEach((r) => rmSync(r, { recursive: true, force: true })));

function repoOf() {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-visual-')));
  repos.push(repo);
  g(repo, 'init', '-q', '-b', 'main');
  mkdirSync(join(repo, '.cairn'));
  writeFileSync(join(repo, '.cairn/config.json'), JSON.stringify({ test: 'true', maxParallel: 3, autoCommit: false }));
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'init');
  return repo;
}
/** A plan at the PRD stage with the given flags and prd.md. */
function plan(flags: string[] = ['--visual'], prd = PRD) {
  const repo = repoOf();
  const wt = run(['new', 'demo', '--title', 'Demo', '--level', 'standard', ...flags], repo).data!.worktree as string;
  const dir = pd(wt, 'demo');
  const s = loadState(dir);
  s.stage = 'prd';
  saveState(dir, s);
  const file = (name: string, text: string) => writeFileSync(join(dir, name), text);
  file('prd.md', prd);
  const asUser = () => {
    const secret = randomBytes(16).toString('hex');
    mkdirSync(join(repo, '.git/cairn'), { recursive: true });
    writeFileSync(join(repo, '.git/cairn', `approver-${createHash('sha256').update(secret).digest('hex')}`), '1', { mode: 0o600 });
    process.env.CAIRN_APPROVER = secret;
    try {
      return run(['approve', 'prd'], wt);
    } finally {
      delete process.env.CAIRN_APPROVER;
    }
  };
  const ready = () => run(['status'], wt).data!.ready as { page?: string } | undefined;
  return { repo, wt, dir, file, approve: asUser, ready, state: () => loadState(dir), page: join(dir, 'visual.html') };
}
const refused = (fn: () => unknown, pattern: RegExp) =>
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof Refusal, `expected a refusal, got ${e}`);
    assert.match([e.message, ...e.fixes].join('\n'), pattern);
    return true;
  });

test('with visuals off nothing asks for an approach or a page', () => {
  const p = plan([], PRD.replace(/## Approach[\s\S]*?(?=## Non-goals)/, ''));
  assert.equal(p.state().visual, undefined);
  assert.ok(p.ready());
  refused(() => run(['visual', 'build'], p.wt), /off for this plan/);
  refused(() => run(['step', 'drawing'], p.wt), /off for this plan/);
  run(['step', 'approving'], p.wt);
  p.approve();
  assert.ok(p.state().approvals.prd);
});

test('with visuals on the PRD is approved only with an approach and a page drawn from it', () => {
  const p = plan(['--visual'], PRD.replace(/## Approach[\s\S]*?(?=## Non-goals)/, ''));
  assert.equal(p.ready(), undefined);
  refused(() => run(['step', 'approving'], p.wt), /no ## Approach/);
  refused(() => p.approve(), /no ## Approach/);
  p.file('visual.yaml', DATA);
  refused(() => run(['visual', 'build'], p.wt), /no ## Approach/);

  p.file('prd.md', PRD);
  refused(() => p.approve(), /has not been built/);
  refused(() => run(['step', 'approving'], p.wt), /has not been built[\s\S]*run cairn visual build/);
  run(['step', 'drawing'], p.wt);
  assert.equal((run(['status', '--all'], p.repo).data!.plans as { stepText?: string }[])[0].stepText, 'drawing the visual brief');
  const built = run(['visual', 'build'], p.wt);
  assert.match(built.message, /3 drawings/);
  assert.equal(built.data!.page, p.page);
  assert.equal(p.ready(), undefined, 'still drawing');
  run(['step', 'approving'], p.wt);
  assert.equal(p.ready()?.page, p.page);

  // Any edit after that needs a new page, and the listing the pane reads says the same.
  p.file('prd.md', PRD.replace('ten minutes', 'twenty minutes'));
  assert.equal(p.ready(), undefined);
  const row = (run(['status', '--all'], p.repo).data!.plans as { ready?: unknown }[])[0];
  assert.equal(row.ready, undefined);
  refused(() => p.approve(), /older prd\.md/);
  run(['visual', 'build'], p.wt);
  p.file('visual.yaml', DATA.replace('title: Standing orders', 'title: Repeat orders'));
  refused(() => p.approve(), /older prd\.md or visual\.yaml/);
  run(['visual', 'build'], p.wt);
  p.approve();
  assert.ok(p.state().approvals.prd);
});

test('a page that fails its checks is not written, and every problem is listed at once', () => {
  const p = plan();
  refused(() => run(['visual', 'build'], p.wt), /no visual\.yaml/);
  p.file('visual.yaml', DATA.replace('to: month,', 'to: mont,').replace(', covers: [FR-03]', ''));
  refused(() => run(['visual', 'build'], p.wt), /2 problems[\s\S]*mont[\s\S]*FR-03/);
  assert.ok(!existsSync(p.page));
  assert.equal(p.state().visual?.page, undefined);
});

test('turning it off lets the PRD be approved from its text, and on again asks for the page', () => {
  const p = plan();
  assert.equal(p.ready(), undefined);
  run(['visual', 'off', '--note', 'the page failed twice'], p.wt);
  assert.match(p.state().log.at(-1)!.detail ?? '', /failed twice/);
  assert.ok(p.ready());
  run(['visual', 'on'], p.wt);
  assert.equal(p.ready(), undefined);
  run(['visual', 'off'], p.wt);
  p.approve();
  refused(() => run(['visual', 'on'], p.wt), /already approved/);
});

test('the numbers on the page can be looked up', () => {
  const p = plan();
  assert.match(run(['visual'], p.wt).message, /no page yet/);
  p.file('visual.yaml', DATA);
  run(['visual', 'build'], p.wt);
  const shown = run(['visual'], p.wt);
  const item = (shown.data!.items as { n: number; title: string }[]).find((i) => i.title === 'Nightly job')!;
  assert.match(shown.message, new RegExp(`${item.n}\\. Nightly job \\(How it fits the system; FR-02\\)`));
  assert.ok(readFileSync(p.page, 'utf8').includes(`data-n="${item.n}" data-where="How it fits the system" data-title="Nightly job"`));
});

test('an edit to an approved PRD can be approved again without a new page', () => {
  const p = plan();
  p.file('visual.yaml', DATA);
  run(['visual', 'build'], p.wt);
  p.approve();
  p.file('prd.md', PRD.replace('ten minutes', 'twenty minutes'));
  assert.equal(p.ready()?.page, undefined);
  p.approve();
});

test('only a feature plan can have one', () => {
  const repo = repoOf();
  refused(() => run(['new', 'bug', '--title', 'Bug', '--track', 'fix', '--visual'], repo), /no PRD to draw/);
});

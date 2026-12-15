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
import { addOrigin, fakeGh } from './handsoff-helpers.ts';
import { renderChangelog } from '../src/memory.ts';
import { planEntries } from '../src/commands/records.ts';
import { context } from '../src/locate.ts';
import { BUILT, DATA, PRD } from './visual-fixture.ts';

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
  assert.match(shown.message, new RegExp(`${item.n}\\. Nightly job \\(How it fits the system; FR-02; to judge after the build\\)`));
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

const RECORD = ['Links', 'Why', 'What was built', 'How it works', 'Findings', 'Follow-ups'].map((h) => `## ${h}\nx\n`).join('\n');

/** An approved plan whose build is over, with a task for each requirement; `left` names the ones whose task was set aside. */
function shipped(left: string[] = [], autoCommit = false) {
  const p = plan();
  writeFileSync(join(p.wt, '.cairn/config.json'), JSON.stringify({ test: 'true', maxParallel: 3, autoCommit }));
  p.file('visual.yaml', DATA);
  run(['visual', 'build'], p.wt);
  p.approve();
  const s = p.state();
  s.stage = 'ship';
  s.phases = [{ id: 1, name: 'All', status: 'done', tasks: ['FR-01', 'FR-02', 'FR-03'].map((id) => ({ id: id.toLowerCase(), name: `Task ${id}`, covers: [id], blockedBy: [], scope: [], complexity: 'standard', status: left.includes(id) ? 'blocked' : 'done', fixRound: 0, ...(left.includes(id) ? { note: 'no account' } : {}) })) }] as never;
  saveState(p.dir, s);
  p.file('visual-built.yaml', BUILT);
  return p;
}

test('after the build the approved page is updated once, and cairn adds what is not done by itself', () => {
  const early = plan();
  early.file('visual.yaml', DATA);
  run(['visual', 'build'], early.wt);
  refused(() => run(['visual', 'build', '--as-built'], early.wt), /not approved from a visual brief/);
  early.approve();
  refused(() => run(['visual', 'build', '--as-built'], early.wt), /once the build is over/);

  const p = shipped(['FR-03']);
  const r = run(['visual', 'build', '--as-built'], p.wt);
  assert.match(r.message, /1 built differently, 1 not built/);
  const html = readFileSync(p.page, 'utf8');
  assert.match(html, /Built differently: The job runs hourly/);
  assert.match(html, /Task FR-03/, 'from cairn\'s record, not the agent');
  assert.equal((run(['status'], p.wt).data!.visual as { asBuilt?: boolean }).asBuilt, true);
  refused(() => run(['visual', 'build'], p.wt), /approved from this page/);
  // The agent cannot call a part built that no finished task built.
  p.file('visual-built.yaml', BUILT.replace('19]', '19, 11]').replace(/missing:[\s\S]*/, ''));
  refused(() => run(['visual', 'build', '--as-built'], p.wt), /11 \(Paused\) is listed as built, and no finished task built FR-03/);
  assert.equal(readFileSync(p.page, 'utf8'), html, 'a refused file changes nothing');
});

test('once approved, the page keeps its numbers and its text, whatever happens to prd.md and visual.yaml', () => {
  const p = shipped([], true);
  refused(() => run(['visual', 'build'], p.wt), /approved from this page/);
  const numbers = () => (run(['visual'], p.wt).data!.items as { n: number; title: string }[]).map((i) => `${i.n} ${i.title}`);
  const before = numbers();
  p.file('prd.md', PRD.replace('## Approach', '- **FR-04** A shop can skip one. Check: it is skipped\n\n## Approach').replace('ten minutes', 'ninety minutes').replace('Assumed:', 'Assumed: One more -> yes\n- Assumed:'));
  assert.deepEqual(numbers(), before);
  run(['visual', 'build', '--as-built'], p.wt);
  const html = readFileSync(p.page, 'utf8');
  assert.match(html, /Added after you approved this page[\s\S]*FR-04/);
  assert.doesNotMatch(html, /ninety minutes/);
  assert.match(html, /prd\.md was edited later/);
  p.file('visual.yaml', DATA.replace('title: Standing orders', 'title: Repeat orders'));
  refused(() => run(['visual', 'build', '--as-built'], p.wt), /changed after the page was approved/);
});

test('a requirement the plan put off is not built, whoever says so', () => {
  const p = shipped();
  const s = p.state();
  s.phases[0].tasks = s.phases[0].tasks.filter((t) => !t.covers.includes('FR-03'));
  saveState(p.dir, s);
  p.file('visual-built.yaml', BUILT.replace('[1, 2', '[11, 1, 2').replace(/missing:[\s\S]*/, ''));
  refused(() => run(['visual', 'build', '--as-built'], p.wt), /11 \(Paused\) is listed as built, and no finished task built FR-03/);
});

test('where cairn leaves committing to the session, the updated page is still in what is pushed', () => {
  const p = shipped();
  addOrigin(p.repo);
  p.file('RECORD.md', RECORD);
  run(['visual', 'build', '--as-built'], p.wt);
  const gh = fakeGh();
  try {
    run(['pr', 'open'], p.wt);
  } finally {
    gh.restore();
  }
  const rel = p.page.slice(p.page.indexOf('docs/cairn'));
  assert.equal(execFileSync('git', ['show', `HEAD:${rel}`], { cwd: p.wt, encoding: 'utf8' }), readFileSync(p.page, 'utf8'));
});

test('pr open brings the page up to date, names it, and the changelog links to it', () => {
  const p = shipped();
  addOrigin(p.repo);
  p.file('RECORD.md', RECORD);
  run(['visual', 'build', '--as-built'], p.wt);
  run(['pr', 'not-done', 'Emails are not sent', '--why', 'no account'], p.wt);
  assert.doesNotMatch(readFileSync(p.page, 'utf8'), /Emails are not sent/);
  const gh = fakeGh();
  try {
    run(['pr', 'open'], p.wt);
    assert.match(readFileSync(p.page, 'utf8'), /Emails are not sent/);
    assert.match(readFileSync(gh.log, 'utf8'), /Visual brief, updated to what was built: `visual\.html` in the plan folder/);
    // A file nobody can read any more leaves the page as it was, and the pull request still opens.
    p.file('visual-built.yaml', '[');
    process.env.FAKE_PR_VIEW = 'https://example.test/pull/7 true OPEN';
    run(['pr', 'open'], p.wt);
    assert.match(readFileSync(p.page, 'utf8'), /Emails are not sent/);
  } finally {
    delete process.env.FAKE_PR_VIEW;
    gh.restore();
  }
  const s = p.state();
  s.stage = 'closed';
  saveState(p.dir, s);
  assert.match(renderChangelog(p.wt, planEntries(context(p.wt))), /\[Record\]\(plans\/[^)]+RECORD\.md\) · \[Visual brief\]\(plans\/[^)]+visual\.html\)/);
});

test('the private copy: only where the repo asks for it, and due again whenever the page changed', () => {
  const off = plan();
  off.file('visual.yaml', DATA);
  assert.doesNotMatch(run(['visual', 'build'], off.wt).message, /private copy/);
  assert.equal((run(['status'], off.wt).data!.visual as { copy?: unknown }).copy, undefined);
  refused(() => run(['visual', 'link', 'https://claude.ai/artifact/abc'], off.wt), /does not keep copies[\s\S]*"publish": "claude"/);

  const p = plan();
  // The setting added to the main checkout after the plan started counts for it too.
  writeFileSync(join(p.repo, '.cairn/config.json'), JSON.stringify({ test: 'true', maxParallel: 3, autoCommit: false, visual: { publish: 'claude' } }));
  const copy = () => (run(['status'], p.wt).data!.visual as { copy?: { url: string | null; due: boolean; guide: string } }).copy;
  assert.throws(() => run(['visual', 'link', 'https://claude.ai.example.test/x'], p.wt), /not the address of a claude\.ai page/);
  p.file('visual.yaml', DATA);
  assert.match(run(['visual', 'build'], p.wt).message, /keeps a private copy on claude\.ai: follow .*references\/visual-copy\.md now/);
  assert.deepEqual([copy()!.url, copy()!.due, existsSync(copy()!.guide)], [null, true, true]);
  run(['visual', 'link', 'https://claude.ai/artifact/abc'], p.wt);
  assert.deepEqual([copy()!.url, copy()!.due], ['https://claude.ai/artifact/abc', false]);
  assert.equal((p.ready() as { copy?: string }).copy, 'https://claude.ai/artifact/abc', 'the approval card shows it');
  p.file('visual.yaml', DATA.replace('title: Standing orders', 'title: Repeat orders'));
  run(['visual', 'build'], p.wt);
  assert.deepEqual([copy()!.url, copy()!.due], ['https://claude.ai/artifact/abc', true], 'the same page is updated');
});

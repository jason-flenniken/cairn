import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { withCairnPart } from '../src/commands/pr.ts';
import { hookSessionStart } from '../src/commands/hooks.ts';
import { prCacheFile, prState, targetBranch } from '../src/git.ts';
import { run } from '../src/main.ts';
import { loadState, saveState } from '../src/state.ts';
import type { LinearIssue, State } from '../src/types.ts';
import { Refusal } from '../src/util.ts';
import { pd } from './plandir.ts';

// What happens after the pull request opens: where it goes, what it says, and how its tickets end up right in Linear.

let repo: string;
let remote: string;
let stub: string;
const path = process.env.PATH;
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const url = (n: number) => `https://github.test/o/r/pull/${n}`;

/** What the fake GitHub holds: state, body and target per pull request. */
type Pr = { state: string; body?: string; base?: string; head?: string; /** GitHub refuses to change its base. */ locked?: boolean };
const prs = (all: Record<string, Pr>) => writeFileSync(join(stub, 'prs.json'), JSON.stringify(all));
const readPrs = () => JSON.parse(readFileSync(join(stub, 'prs.json'), 'utf8')) as Record<string, Pr>;
const calls = () => readFileSync(join(stub, 'log'), 'utf8').split('\n').filter(Boolean);
const forget = () => rmSync(prCacheFile(repo), { force: true });

before(() => {
  Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-settle-')));
  remote = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-settle-remote-')));
  stub = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-settle-gh-')));
  writeFileSync(
    join(stub, 'gh'),
    `#!/usr/bin/env node
const fs = require('fs'), f = ${JSON.stringify(join(stub, 'prs.json'))};
const a = process.argv.slice(2), prs = JSON.parse(fs.readFileSync(f, 'utf8'));
fs.appendFileSync(${JSON.stringify(join(stub, 'log'))}, a.slice(0, 3).join(' ') + '\\n');
const opt = (n) => a[a.indexOf(n) + 1];
const find = (x) => Object.entries(prs).find(([u, p]) => u === x || p.head === x);
if (a[1] === 'list') console.log(JSON.stringify(Object.entries(prs).map(([url, p]) => ({ url, state: p.state }))));
else if (a[1] === 'view') {
  const hit = find(a[2]);
  if (!hit) process.exit(1);
  const [u, p] = hit, want = opt('--json');
  if (want === 'state') console.log(p.state);
  else if (want === 'baseRefName') console.log(p.base || 'main');
  else if (want === 'body,baseRefName') console.log(JSON.stringify({ body: p.body || '', baseRefName: p.base || 'main' }));
  else console.log([u, 'false', p.state].join(' '));
} else if (a[1] === 'create') {
  const u = 'https://github.test/o/r/pull/' + (100 + Object.keys(prs).length);
  prs[u] = { state: 'OPEN', body: opt('--body'), base: opt('--base'), head: opt('--head') };
  fs.writeFileSync(f, JSON.stringify(prs));
  console.log(u);
} else if (a[1] === 'edit') {
  if (a.includes('--body')) find(a[2])[1].body = opt('--body');
  if (a.includes('--base')) { if (find(a[2])[1].locked) process.exit(1); find(a[2])[1].base = opt('--base'); }
  fs.writeFileSync(f, JSON.stringify(prs));
}
`,
  );
  chmodSync(join(stub, 'gh'), 0o755);
  process.env.PATH = `${stub}:${path}`;
  g(remote, 'init', '-q', '--bare', '-b', 'main');
  g(repo, 'init', '-q', '-b', 'main');
  mkdirSync(join(repo, '.cairn'));
  config();
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'init');
  g(repo, 'remote', 'add', 'origin', remote);
  g(repo, 'push', '-q', 'origin', 'main', 'main:develop');
  g(repo, 'fetch', '-q', 'origin');
});
beforeEach(() => {
  prs({});
  writeFileSync(join(stub, 'log'), '');
  forget();
});
after(() => {
  process.env.PATH = path;
  for (const d of [repo, remote, stub]) rmSync(d, { recursive: true, force: true });
});

function config(over: Record<string, unknown> = {}, linear: Record<string, unknown> = {}) {
  writeFileSync(join(repo, '.cairn/config.json'), JSON.stringify({ maxParallel: 3, linear: { team: 'SAV', statuses: { inReview: 'In Review' }, ...linear }, ...over }));
}

let at = 500;
/** A plan whose pull request is open: an epic with two built sub-issues (and one it did not finish), or lone tickets. */
function withPr(slug: string, n: number, shape: { epic?: boolean; unbuilt?: boolean } = {}): { wt: string; keys: string[]; issues: LinearIssue[] } {
  const wt = run(['new', slug, '--level', 'standard', '--no-proofs', '--title', slug], repo).data!.worktree as string;
  const k = () => `SAV-${++at}`;
  const epic = shape.epic ? k() : undefined;
  const leaf = [k(), k(), ...(shape.unbuilt ? [k()] : [])];
  const issue = (key: string, extra: Partial<LinearIssue> = {}): LinearIssue => ({ key, title: `Title ${key}`, url: `https://linear.app/acme/issue/${key}/x`, blockedBy: [], ...extra });
  const issues = [...(epic ? [issue(epic)] : []), ...leaf.map((x) => issue(x, epic ? { parent: epic } : {}))];
  const dir = pd(wt, slug);
  const s = loadState(dir);
  s.stage = 'closed';
  s.linear = { team: 'SAV', issues, known: [], importedAt: '2026-12-01T00:00:00Z', depends: [], changes: [], outbox: [] };
  s.phases = [{ id: 'p', name: 'p', status: 'done', tasks: leaf.slice(0, 2).map((key) => ({ id: key.toLowerCase(), name: key, covers: [], blockedBy: [], scope: ['x/**'], complexity: 'standard', status: 'done', fixRound: 0, issue: key })) }] as unknown as State['phases'];
  s.pullRequest = { url: url(n), draft: false, at: '2026-12-01T00:00:00Z', head: 'abc' };
  saveState(dir, s);
  writeFileSync(join(wt, `${slug}.txt`), 'code\n');
  g(wt, 'add', '-A');
  g(wt, 'commit', '-q', '-m', 'plan');
  return { wt, keys: [...(epic ? [epic] : []), ...leaf], issues };
}

/** The tickets as Linear has them: every one `stateType`, unless `over` says otherwise. */
const inLinear = (issues: LinearIssue[], stateType: string, over: Record<string, Partial<LinearIssue>> = {}, workspace = 'acme') =>
  JSON.stringify({ issues: issues.map((i) => ({ key: i.key, title: i.title, ...(i.parent ? { parent: i.parent } : {}), url: `https://linear.app/${workspace}/issue/${i.key}/x`, stateType, ...over[i.key] })) });
interface Answer {
  moves: { key: string; tool: string; payload: Record<string, string> }[];
  plans: { slug: string; outcome: string; settled: boolean; exceptions: { key: string; why: string }[]; unread: string[] }[];
}
const read = (slug: string, json: string, ...flags: string[]) => {
  const r = run(['linear', 'settle', slug, '--read', ...flags], repo, json);
  return { ...(r.data as unknown as Answer), message: r.message };
};
const states = (a: Answer) => a.moves.filter((m) => m.tool === 'save_issue').map((m) => `${m.key}:${m.payload.state}`);
const due = (slug?: string) => (run(['linear', 'settle', ...(slug ? [slug] : [])], repo).data!.plans as { slug: string; outcome: string }[]).map((p) => `${p.slug}:${p.outcome}`);

// ---------- What happened to the pull request ----------

test('a pull request is merged, closed, open or unknown, by its URL, and a merge is remembered for good', () => {
  prs({ [url(1)]: { state: 'MERGED' }, [url(2)]: { state: 'CLOSED' }, [url(3)]: { state: 'OPEN' } });
  const ask = (n: number, fresh = false) => prState(repo, { url: url(n), branch: 'gone' }, prCacheFile(repo), fresh);
  assert.deepEqual([ask(1), ask(2), ask(3), ask(4)], ['merged', 'closed', 'open', 'unknown']);
  prs({ [url(2)]: { state: 'OPEN' }, [url(3)]: { state: 'MERGED' } });
  assert.deepEqual([ask(1, true), ask(2), ask(3)], ['merged', 'closed', 'open'], 'within a minute the last answer stands');
  assert.deepEqual([ask(2, true), ask(3, true)], ['open', 'merged'], 'a closed one can be reopened');
  assert.equal(prState(repo, { url: 'https://evil.test/--flag', branch: '--flag' }, prCacheFile(repo)), 'unknown');
});

// ---------- Where the pull request goes ----------

test('a plan started on a workspace branch that was never pushed targets the default branch, and still starts from it', () => {
  g(repo, 'switch', '-q', '-c', 'me/workspace-1');
  try {
    const d = run(['new', 'orca', '--level', 'standard', '--title', 'o'], repo).data!;
    assert.deepEqual([d.base, d.target], ['me/workspace-1', 'main']);
    assert.equal(g(d.worktree as string, 'merge-base', 'HEAD', 'me/workspace-1'), g(repo, 'rev-parse', 'me/workspace-1'));
    config({ base: 'develop' });
    assert.equal(run(['new', 'orca2', '--level', 'standard', '--title', 'o'], repo).data!.target, 'develop', 'the config names it');
    assert.equal(run(['new', 'orca3', '--level', 'standard', '--title', 'o', '--from', 'origin/main'], repo).data!.target, 'main', '--from wins, without origin/');
    config({ base: '--bad' });
    assert.throws(() => run(['new', 'orca4', '--level', 'standard', '--title', 'o'], repo), /base in \.cairn\/config\.json must be a branch name/);
  } finally {
    config();
    g(repo, 'switch', '-q', 'main');
  }
  assert.equal(targetBranch(repo, 'refs/heads/develop'), 'develop');
  assert.equal(targetBranch(repo, 'origin/develop'), 'develop');
});

test('a stacked pull request moves off the other plan\'s branch once that plan has merged, and is not merged before', () => {
  const below = run(['new', 'below', '--level', 'standard', '--no-proofs', '--title', 'below'], repo).data!.worktree as string;
  const s = loadState(pd(below, 'below'));
  s.stage = 'verify';
  saveState(pd(below, 'below'), s);
  writeFileSync(join(below, 'below.txt'), 'x\n');
  g(below, 'add', '-A');
  g(below, 'commit', '-q', '-m', 'code');
  g(below, 'push', '-q', 'origin', 'feature/below');
  const above = run(['new', 'above', '--level', 'standard', '--no-proofs', '--title', 'above', '--after', 'below'], repo).data!.worktree as string;
  const dir = pd(above, 'above');
  const b = loadState(dir);
  b.stage = 'ship';
  b.pullRequest = { url: url(60), draft: false, base: 'feature/below', at: '2026-12-01T00:00:00Z', head: 'abc' };
  saveState(dir, b);
  writeFileSync(join(above, 'above.txt'), 'x\n');
  writeFileSync(join(dir, 'RECORD.md'), '## Links\nprd\n## Why\nw\n## What was built\nb\n## How it works\nh\n## Findings\nNone.\n## Follow-ups\nnone\n');
  g(above, 'add', '-A');
  g(above, 'commit', '-q', '-m', 'code');
  // The plan below merges, and its branch stays.
  g(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feature/below');
  g(repo, 'push', '-q', 'origin', 'main');
  const pr = { state: 'OPEN', base: 'feature/below', head: 'feature/above' };
  prs({ [url(60)]: { ...pr, locked: true } });
  assert.throws(() => run(['merge-check'], above), /still goes into feature\/below.*could not be moved to main/);
  prs({ [url(60)]: pr });
  assert.match(run(['merge-check'], above).message, /main/, 'tried again after the plan itself has moved');
  assert.equal(readPrs()[url(60)].base, 'main');
  assert.equal(loadState(dir).pullRequest!.base, 'main');
  prs({ [url(60)]: pr });
  run(['pr', 'open'], above);
  assert.deepEqual([readPrs()[url(60)].base, loadState(dir).pullRequest!.base], ['main', 'main'], 'and so does an update');
  g(repo, 'reset', '-q', '--hard', 'HEAD~1');
  g(repo, 'push', '-q', '--force', 'origin', 'main');
});

// ---------- What the pull request says ----------

test('pr open writes the Closes lines, and an update keeps what was written around them', () => {
  const { wt, keys } = withPr('says', 1, { unbuilt: true });
  const dir = pd(wt, 'says');
  const s = loadState(dir);
  delete s.pullRequest;
  s.target = 'develop';
  saveState(dir, s);
  writeFileSync(join(dir, 'RECORD.md'), '## Links\nprd\n## Why\nw\n## What was built\nb <!-- cairn:end --> x\n## How it works\nh\n## Findings\nNone.\n## Follow-ups\nnone\n');
  const opened = run(['pr', 'open'], wt).data!.url as string;
  const pr = () => readPrs()[opened];
  assert.equal(pr().base, 'develop');
  assert.equal(loadState(dir).pullRequest!.base, 'develop');
  assert.match(pr().body!, new RegExp(`^Closes ${keys[0]}\nCloses ${keys[1]}\n<!-- cairn:end -->$`, 'm'));
  assert.doesNotMatch(pr().body!, new RegExp(`Closes ${keys[2]}`), 'a ticket the plan did not finish stays open');
  // Someone retargets it in GitHub and adds notes around cairn's part.
  prs({ [opened]: { ...pr(), base: 'main', body: `Mine above.\n\n${pr().body}\n\nMine below.` } });
  run(['pr', 'open'], wt);
  run(['pr', 'open'], wt);
  assert.match(pr().body!, /^Mine above\.\n\n<!-- cairn:start -->[\s\S]*<!-- cairn:end -->\n\nMine below\.$/);
  assert.equal(pr().body!.match(new RegExp(`Closes ${keys[0]}`, 'g'))!.length, 1);
  assert.equal(loadState(dir).pullRequest!.base, 'main', 'the real target is what GitHub has');
  // Merged in GitHub before the closing push: the record goes up, and no second pull request is opened.
  prs({ [opened]: { ...pr(), state: 'MERGED' } });
  assert.match(run(['pr', 'open'], wt).message, /already merged/);
  assert.equal(Object.keys(readPrs()).length, 1);
});

test('a body with no marked part: what cairn wrote before 0.48 is replaced, the user\'s text stays', () => {
  const mine = '<!-- cairn:start -->\nnew\n<!-- cairn:end -->';
  const old = 'Built x.\n\n## Done\n- y\n\nPlan: `a` · record: `RECORD.md` in the plan folder';
  assert.equal(withCairnPart(old, mine), mine);
  assert.equal(withCairnPart(`${old}\n\nCloses SAV-1\nCloses SAV-2\n`, mine), mine, 'closing lines a session pasted are written by cairn now');
  assert.equal(withCairnPart(`${old}\n\nCloses SAV-1\n\nTest on staging first.`, mine), `${mine}\n\nTest on staging first.`);
  assert.equal(withCairnPart('Only my words.', mine), `${mine}\n\nOnly my words.`);
});

test('a ticket whose task was set aside gets no Closes line and is never moved to Done, closed plan or not', () => {
  const { wt, keys, issues } = withPr('aside', 40);
  const dir = pd(wt, 'aside');
  const s = loadState(dir);
  s.phases[0].tasks[1].status = 'blocked' as never;
  saveState(dir, s);
  assert.deepEqual(run(['linear', 'closes'], wt).data!.closes, [keys[0]]);
  prs({ [url(40)]: { state: 'MERGED' } });
  const r = read('aside', inLinear(issues, 'started'));
  assert.deepEqual(states(r), [`${keys[0]}:completed`]);
  assert.deepEqual(r.plans[0].exceptions, [{ key: keys[1], why: 'the plan merged without finishing it' }]);
  read('aside', inLinear(issues, 'started', { [keys[0]]: { stateType: 'completed' } }));
});

test('merged before the plan closed: next goes on with the record and names the ticket check beside it', () => {
  const { wt, issues } = withPr('early', 41);
  const s = loadState(pd(wt, 'early'));
  s.stage = 'learn';
  saveState(pd(wt, 'early'), s);
  prs({ [url(41)]: { state: 'MERGED' } });
  const n = run(['next'], wt);
  assert.match(n.data!.procedure as string, /learn\.md$/);
  assert.match(n.message, /Check them in the background: .*linear-settle\.md/);
  assert.ok(n.data!.settle);
  read('early', inLinear(issues, 'completed'));
});

// ---------- Putting the tickets right ----------

test('merged, with no worktree and no branch left: missed tickets go to Done, the epic last, and a second run is silent', () => {
  const { wt, keys, issues } = withPr('gone', 10, { epic: true });
  prs({ [url(10)]: { state: 'OPEN', head: 'feature/gone' } });
  assert.deepEqual(due('gone'), [], 'open: nothing to check');
  // `cairn pr open` is what remembers the tickets; the plan here was made by hand, so run it.
  writeFileSync(join(pd(wt, 'gone'), 'RECORD.md'), '## Links\nprd\n## Why\nw\n## What was built\nb\n## How it works\nh\n## Findings\nNone.\n## Follow-ups\nnone\n');
  run(['pr', 'open'], wt);
  g(repo, 'worktree', 'remove', '--force', wt);
  g(repo, 'branch', '-q', '-D', 'feature/gone');
  prs({ [url(10)]: { state: 'MERGED' } });
  assert.deepEqual(due('gone'), ['gone:merged']);
  const first = read('gone', inLinear(issues, 'started'));
  assert.deepEqual(states(first), [`${keys[1]}:completed`, `${keys[2]}:completed`, `${keys[0]}:completed`]);
  assert.equal(first.plans[0].settled, false, 'not until a fresh read shows it');
  assert.equal(read('gone', inLinear(issues, 'completed')).plans[0].settled, true);
  assert.deepEqual(due('gone'), []);
  assert.deepEqual(due(), []);
});

test('an epic stays open while a sub-issue is, and one whose sub-issues were not read is not decided', () => {
  const { keys, issues } = withPr('part', 11, { epic: true });
  prs({ [url(11)]: { state: 'MERGED' } });
  const extra: LinearIssue = { key: 'SAV-900', title: 'Later', parent: keys[0], blockedBy: [] };
  const r = read('part', inLinear([...issues, extra], 'completed', { [keys[0]]: { stateType: 'started' }, 'SAV-900': { stateType: 'unstarted' } }));
  assert.deepEqual([r.moves, r.plans[0].settled], [[], true]);

  const two = withPr('part2', 12, { epic: true });
  prs({ [url(11)]: { state: 'MERGED' }, [url(12)]: { state: 'MERGED' } });
  const missing = read('part2', inLinear(two.issues.slice(0, 2), 'completed'));
  assert.deepEqual([missing.plans[0].unread, missing.plans[0].settled], [[two.keys[2]], false]);

  // A sub-issue the plan did not take, moved out of the epic since: the listing asks for it by key, so it can be read.
  const three = withPr('part3', 42, { epic: true });
  const s = loadState(pd(three.wt, 'part3'));
  s.linear!.known = [{ key: 'SAV-77', title: 'Moved away', parent: three.keys[0], blockedBy: [] }];
  saveState(pd(three.wt, 'part3'), s);
  prs({ [url(11)]: { state: 'MERGED' }, [url(12)]: { state: 'MERGED' }, [url(42)]: { state: 'MERGED' } });
  assert.ok((run(['linear', 'settle', 'part3'], repo).data!.read as { issues: string[] }).issues.includes('SAV-77'));
  const away: LinearIssue = { key: 'SAV-77', title: 'Moved away', blockedBy: [] };
  assert.deepEqual(states(read('part3', inLinear([...three.issues, away], 'completed', { [three.keys[0]]: { stateType: 'started' }, 'SAV-77': { stateType: 'backlog' } }))), [`${three.keys[0]}:completed`]);
  read('part3', inLinear([...three.issues, away], 'completed'));
  read('part2', inLinear(two.issues, 'completed'));
});

test('closed without merging: tickets go back to Todo with one comment, done ones stay, and reopening brings them back', () => {
  const { keys, issues } = withPr('shut', 13, { epic: true, unbuilt: true });
  const [epic, a, b, c] = keys;
  prs({ [url(13)]: { state: 'CLOSED' } });
  assert.deepEqual(due('shut'), ['shut:closed']);
  const first = read('shut', inLinear(issues, 'started', { [b]: { stateType: 'completed', stateName: 'Done' } }));
  assert.deepEqual(states(first), [`${a}:unstarted`, `${c}:unstarted`], 'the epic still has a finished sub-issue');
  const comment = first.moves.find((m) => m.tool === 'save_comment' && m.key === a)!;
  assert.match(comment.payload.body, /closed without merging: https:\/\/github\.test\/o\/r\/pull\/13\. .*`feature\/shut`/);
  const retry = read('shut', inLinear(issues, 'started', { [b]: { stateType: 'completed', stateName: 'Done' } }));
  assert.ok(!retry.moves.some((m) => m.tool === 'save_comment'), 'a retry never comments twice');
  const todo = { [epic]: { stateType: 'started' }, [b]: { stateType: 'completed', stateName: 'Done' } };
  assert.equal(read('shut', inLinear(issues, 'unstarted', todo)).plans[0].settled, true);
  assert.deepEqual(due('shut'), []);

  prs({ [url(13)]: { state: 'OPEN' } });
  assert.deepEqual(due('shut'), ['shut:reopened']);
  assert.deepEqual(states(read('shut', inLinear(issues, 'unstarted', todo))), [`${a}:In Review`, `${c}:In Review`]);
  assert.equal(read('shut', inLinear(issues, 'started', { [b]: { stateType: 'completed' } })).plans[0].settled, true);
  assert.deepEqual(due('shut'), [], 'an ordinary open pull request again');
  prs({ [url(13)]: { state: 'MERGED' } });
  assert.deepEqual(due('shut'), ['shut:merged']);
  read('shut', inLinear(issues, 'completed'));
});

test('a closed pull request replaced by a new one brings the tickets back, whoever opened it', () => {
  // By cairn: a new pull request, a new URL.
  const { wt, keys, issues } = withPr('again', 43);
  writeFileSync(join(pd(wt, 'again'), 'RECORD.md'), '## Links\nprd\n## Why\nw\n## What was built\nb\n## How it works\nh\n## Findings\nNone.\n## Follow-ups\nnone\n');
  prs({ [url(43)]: { state: 'CLOSED', head: 'feature/again' } });
  read('again', inLinear(issues, 'started'));
  read('again', inLinear(issues, 'unstarted'));
  const opened = run(['pr', 'open'], wt).data!.url as string;
  assert.notEqual(opened, url(43));
  assert.deepEqual(due('again'), ['again:reopened']);
  assert.deepEqual(states(read('again', inLinear(issues, 'unstarted'))), keys.map((k) => `${k}:In Review`));
  read('again', inLinear(issues, 'started'));
  assert.deepEqual(due('again'), []);

  // By hand: cairn only knows the old one, and finds the new one by its branch.
  const two = withPr('byhand', 44);
  prs({ [opened]: { state: 'OPEN', head: 'feature/again' }, [url(45)]: { state: 'OPEN', head: 'feature/byhand' }, [url(44)]: { state: 'CLOSED' } });
  assert.deepEqual(due('byhand'), [], 'its tickets stay in review');
  prs({ [opened]: { state: 'OPEN', head: 'feature/again' }, [url(45)]: { state: 'MERGED', head: 'feature/byhand' }, [url(44)]: { state: 'CLOSED' } });
  assert.deepEqual(due('byhand'), ['byhand:merged']);
  read('byhand', inLinear(two.issues, 'completed'));
});

test('a ticket in the review status is not done, even when Linear files that status under Completed', () => {
  const { keys, issues } = withPr('review', 14);
  prs({ [url(14)]: { state: 'MERGED' } });
  const inReview = { stateType: 'completed', stateName: 'In Review' };
  assert.deepEqual(states(read('review', inLinear(issues, 'completed', { [keys[0]]: inReview }))), [`${keys[0]}:completed`]);
  read('review', inLinear(issues, 'completed'));
});

test('left alone, said once: a canceled ticket, one called something else, one Linear does not have, one another plan is building', () => {
  const { wt, keys, issues } = withPr('odd', 15, { unbuilt: true });
  const other = run(['new', 'still', '--level', 'standard', '--title', 'still'], repo).data!.worktree as string;
  prs({ [url(15)]: { state: 'MERGED' } });
  const gone = JSON.parse(inLinear(issues.slice(0, 1), 'started', { [keys[0]]: { title: 'Something unrelated' } }));
  const r = read('odd', JSON.stringify({ ...gone, missing: [keys[1]] }));
  assert.deepEqual(r.moves, []);
  assert.deepEqual(r.plans[0].exceptions.map((e) => e.key), keys);
  assert.match(r.message, /it is called "Something unrelated" in Linear/);
  assert.match(r.message, /Linear has no such ticket/);
  assert.match(r.message, /the plan merged without finishing it/);
  assert.deepEqual(due('odd'), [], 'reported once, then settled');

  // Every ticket gone: the workspace has to be named, or a wrong one would look just like this.
  const none = withPr('allgone', 46);
  prs({ [url(15)]: { state: 'MERGED' }, [url(46)]: { state: 'MERGED' } });
  const empty = JSON.stringify({ issues: [], missing: none.keys });
  assert.throws(() => read('allgone', empty), /every ticket is missing/);
  assert.throws(() => run(['linear', 'settle', 'allgone', '--read', '--workspace', 'oldco'], repo, empty), /signed in to the workspace "oldco"/);
  assert.equal((run(['linear', 'settle', 'allgone', '--read', '--workspace', 'acme'], repo, empty).data as unknown as Answer).plans[0].settled, true);

  const two = withPr('odd2', 16);
  prs({ [url(15)]: { state: 'MERGED' }, [url(16)]: { state: 'MERGED' } });
  const s = loadState(pd(other, 'still'));
  s.linear = { ...loadState(pd(wt, 'odd')).linear!, issues: [two.issues[0]] };
  saveState(pd(other, 'still'), s);
  const busy = read('odd2', inLinear(two.issues, 'started', { [two.keys[1]]: { stateType: 'canceled' } }));
  assert.deepEqual([busy.moves, busy.plans[0].exceptions], [[], [{ key: two.keys[0], why: 'plan still is still working on it' }]]);
});

test("GitHub's answer decides: a plan local git calls merged moves nothing while its pull request is open", () => {
  const { wt, issues } = withPr('wrongbase', 17);
  g(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feature/wrongbase');
  prs({ [url(17)]: { state: 'OPEN' } });
  assert.deepEqual(due('wrongbase'), []);
  assert.doesNotMatch(hookSessionStart({ cwd: repo }), /wrongbase/, 'session start keeps to GitHub\'s last answer too');
  g(repo, 'reset', '-q', '--hard', 'HEAD~1');
  // No pull request on record: local history is all there is.
  const s = loadState(pd(wt, 'wrongbase'));
  delete s.pullRequest;
  saveState(pd(wt, 'wrongbase'), s);
  assert.deepEqual(due('wrongbase'), []);
  g(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feature/wrongbase');
  g(repo, 'push', '-q', 'origin', 'main');
  assert.deepEqual(due('wrongbase'), ['wrongbase:merged']);
  read('wrongbase', inLinear(issues, 'completed'));
});

test('--dry-run shows the moves and records nothing', () => {
  const { keys, issues } = withPr('dry', 18);
  prs({ [url(18)]: { state: 'MERGED' } });
  const r = read('dry', inLinear(issues, 'started'), '--dry-run');
  assert.deepEqual(states(r), [`${keys[0]}:completed`, `${keys[1]}:completed`]);
  assert.match(r.message, /Nothing was sent or recorded/);
  read('dry', inLinear(issues, 'completed'), '--dry-run');
  assert.deepEqual(due('dry'), ['dry:merged']);
  read('dry', inLinear(issues, 'completed'));
});

test('many plans are looked up with one listing', () => {
  const made = [20, 21, 22, 23, 24].map((n) => withPr(`many${n}`, n));
  prs(Object.fromEntries([20, 21, 22, 23, 24].map((n) => [url(n), { state: 'MERGED' }])));
  writeFileSync(join(stub, 'log'), '');
  assert.equal(due().filter((x) => x.startsWith('many')).length, 5);
  assert.equal(calls().filter((c) => c.startsWith('pr list')).length, 1);
  assert.ok(!calls().some((c) => /pr view .*\/2\d$/.test(c)));
  // The first run in a repo can find dozens: they are handed out a few at a time, and a read is judged only against its own plans.
  const more = [25, 26, 27, 28].map((n) => withPr(`many${n}`, n));
  prs(Object.fromEntries([20, 21, 22, 23, 24, 25, 26, 27, 28].map((n) => [url(n), { state: 'MERGED' }])));
  const some = run(['linear', 'settle'], repo).data!;
  assert.deepEqual([(some.plans as unknown[]).length, some.more], [8, 1]);
  assert.equal((run(['linear', 'settle', '--all'], repo).data!.plans as unknown[]).length, 9);
  const one = run(['linear', 'settle', '--read'], repo, inLinear(more[0].issues, 'completed')).data!.plans as { slug: string }[];
  assert.deepEqual(one.map((p) => p.slug), ['many25']);
  more.slice(1).forEach((m, i) => read(`many2${i + 6}`, inLinear(m.issues, 'completed')));
  made.forEach((m, i) => read(`many2${i}`, inLinear(m.issues, 'completed')));
});

// ---------- The right workspace ----------

test('a read from another workspace is refused, by the setting or by the links the tickets came with', () => {
  const { keys, issues } = withPr('space', 30);
  prs({ [url(30)]: { state: 'MERGED' } });
  const bad = (json: string, re: RegExp) => assert.throws(() => read('space', json), (e: Error) => e instanceof Refusal && re.test(e.message));
  bad(inLinear(issues, 'started', {}, 'oldco'), /signed in to the workspace "oldco", but tickets here were read from "acme"/);
  bad(JSON.stringify({ issues: [{ key: keys[0], title: 'x', stateType: 'started' }] }), /needs its url/);
  config({}, { workspace: 'newco' });
  bad(inLinear(issues, 'started'), /signed in to the workspace "acme", but this repo's tickets are in "newco"/);
  assert.equal(read('space', inLinear(issues, 'started', {}, 'newco')).moves.length, 2, 'the repo moved: the setting wins over old links');
  read('space', inLinear(issues, 'completed', {}, 'newco'));
  config();
});

test('a claim for the wrong workspace hands nothing out, and an import from one stores nothing', () => {
  const { wt, issues } = withPr('claim', 31);
  const dir = pd(wt, 'claim');
  const s = loadState(dir);
  s.linear!.outbox = [{ id: 'l1', kind: 'comment', target: issues[0].key, payload: { issueId: issues[0].key, body: 'b' }, why: 'w', dedupe: 'c', queuedAt: '2026-12-01T00:00:00Z' }];
  saveState(dir, s);
  prs({ [url(31)]: { state: 'OPEN' } });
  const claim = (...f: string[]) => run(['linear', 'pending', '--claim', ...f], wt);
  assert.throws(() => claim(), /say which Linear workspace/);
  assert.throws(() => claim('--workspace', 'oldco'), /signed in to the workspace "oldco"/);
  assert.equal(loadState(dir).linear!.outbox[0].claimedAt, undefined);
  assert.equal(run(['linear', 'pending'], wt).data!.probe, issues[0].key);
  assert.equal((claim('--workspace', 'Acme').data!.pending as unknown[]).length, 1);

  // Tickets cairn filed itself have no link: with no setting either, nothing can tell the right workspace.
  const bare = loadState(dir);
  for (const i of bare.linear!.issues) delete i.url;
  delete bare.linear!.outbox[0].claimedAt;
  saveState(dir, bare);
  assert.throws(() => claim('--workspace', 'acme'), /nothing here says which Linear workspace/);

  // Set in the main checkout after the plan started: the plan's own copy of the config does not have it yet.
  writeFileSync(join(wt, '.cairn/config.json'), JSON.stringify({ linear: { team: 'SAV' } }));
  config({}, { workspace: 'acme' });
  assert.equal((claim('--workspace', 'acme').data!.pending as unknown[]).length, 1);

  config({}, { workspace: 'newco' });
  const fresh = run(['new', 'imports', '--level', 'standard', '--title', 'i'], repo).data!.worktree as string;
  writeFileSync(join(fresh, '.cairn/config.json'), readFileSync(join(repo, '.cairn/config.json')));
  assert.throws(() => run(['linear', 'import'], fresh, inLinear(issues, 'unstarted')), /signed in to the workspace "acme"/);
  assert.equal(loadState(pd(fresh, 'imports')).linear, undefined);
  config();
});

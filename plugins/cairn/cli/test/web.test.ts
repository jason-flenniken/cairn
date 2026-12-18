import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { run } from '../src/main.ts';
import { hookSessionStart } from '../src/commands/hooks.ts';
import { startServer } from '../src/commands/serve.ts';
import { addRepo, folderOf, listedRepos, noteSession, readView, runningServer, sessionNotes, signature, syncRepos } from '../src/web.ts';
import { pd } from './plandir.ts';

const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
let base: string;
let repo: string;
let wt: string;
let server: { port: number; close: () => Promise<void> };
const SID = 'aaaaaaaa-1111-2222-3333-444444444444';

function makeRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  g(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), 'hi\n');
  mkdirSync(join(dir, '.cairn'));
  writeFileSync(join(dir, '.cairn/config.json'), JSON.stringify({ autoCommit: true }));
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'init');
  return realpathSync(dir);
}

/** A GET (or another method) to the test server, with the Host header a browser would send unless one is given. */
function get(path: string, init: { method?: string; host?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port: server.port, path, method: init.method ?? 'GET', headers: { host: init.host ?? `localhost:${server.port}` } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => done({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', fail);
    req.end();
  });
}

before(async () => {
  Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
  base = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-web-')));
  process.env.CAIRN_HOME = join(base, 'home');
  process.env.CLAUDE_CONFIG_DIR = join(base, 'claude');
  repo = makeRepo(join(base, 'shop'));
  wt = run(['new', 'pay', '--level', 'standard', '--no-proofs', '--title', 'Pay <b>now</b>'], repo).data!.worktree as string;
  server = await startServer(0);
});
after(async () => {
  await server.close();
  rmSync(base, { recursive: true, force: true });
});

test('a session note is written for a real session id only, and not again from the same folder within 30 s', () => {
  const at = 1_000_000;
  noteSession('/x/one', { CLAUDE_CODE_SESSION_ID: '../../evil' }, at);
  noteSession('/x/one', { CLAUDE_CODE_SESSION_ID: '' }, at);
  noteSession('/x/one', {}, at);
  assert.equal(sessionNotes(at).length, 0);
  noteSession('/x/one', { CLAUDE_CODE_SESSION_ID: 'bbbbbbbb-0000' }, at);
  noteSession('/x/one', { CLAUDE_CODE_SESSION_ID: 'bbbbbbbb-0000' }, at + 10_000);
  assert.equal(sessionNotes(at + 10_000)[0]?.at, at);
  noteSession('/x/two', { CLAUDE_CODE_SESSION_ID: 'bbbbbbbb-0000' }, at + 10_000);
  assert.deepEqual(sessionNotes(at + 10_000).map((n) => [n.cwd, n.at]), [['/x/two', at + 10_000]]);
  // Two weeks on it no longer counts, and the server's start removes it.
  assert.equal(sessionNotes(at + 15 * 24 * 3600_000, true).length, 0);
  assert.equal(sessionNotes(at + 10_000).length, 0);
});

test('repos join the list by main worktree, once; two of the same folder name get their own ids; a non-repo is refused', () => {
  assert.equal(addRepo(wt), repo, 'a plan worktree adds its main worktree');
  assert.equal(addRepo(repo), repo);
  const twin = makeRepo(join(base, 'other', 'shop'));
  addRepo(twin);
  assert.equal(addRepo(join(base, 'home')), undefined);
  assert.deepEqual(listedRepos(), [repo, twin]);
  assert.deepEqual(syncRepos().map((r) => r.id), ['shop', 'shop-2']);
});

test('session start lists a repo that uses cairn and names the running web view', () => {
  const fresh = makeRepo(join(base, 'fresh'));
  const out = hookSessionStart({ cwd: fresh });
  assert.ok(listedRepos().includes(fresh));
  // The test server wrote the run file, so session start names it.
  assert.match(out, new RegExp(`cairn web view .*http://localhost:${server.port}/`));
});

test('the pages: every plan escaped, a plan page, records, and the JSON', async () => {
  const home = await get('/');
  assert.equal(home.status, 200);
  assert.match(home.body, /Pay &lt;b&gt;now&lt;\/b&gt;/);
  assert.doesNotMatch(home.body, /<b>now<\/b>/);
  assert.match(home.body, /href="\/r\/shop\/plan\/pay"/);
  const plan = await get('/r/shop/plan/pay');
  assert.equal(plan.status, 200);
  assert.match(plan.body, /Pay &lt;b&gt;now&lt;\/b&gt;/);
  assert.equal((await get('/r/shop/records')).status, 200);
  const all = JSON.parse((await get('/api/status.json')).body) as { repos: { id: string; plans: { state: { slug: string } }[] }[] };
  assert.deepEqual(all.repos.find((r) => r.id === 'shop')?.plans.map((p) => p.state.slug), ['pay']);
});

test('only localhost, only GET, and a bad or unknown path is an error page, not a crash', async () => {
  assert.equal((await get('/', { host: 'evil.example' })).status, 403);
  assert.equal((await get('/', { host: `evil.example:${server.port}` })).status, 403);
  assert.equal((await get('/', { method: 'POST' })).status, 405);
  assert.equal((await get('/%E0')).status, 400);
  assert.equal((await get('/r/nope/plan/pay')).status, 404);
  assert.equal((await get('/r/shop/plan/nope')).status, 404);
  assert.equal((await get('/r/shop/plan/pay.json')).status, 404);
  assert.equal((await get('/')).status, 200, 'still answering');
});

/** A transcript Claude Code would have written for `sid`, started in `cwd`, with one subagent. */
function transcript(cwd: string, sid: string): string {
  const dir = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', folderOf(cwd));
  mkdirSync(join(dir, sid, 'subagents'), { recursive: true });
  const file = join(dir, `${sid}.jsonl`);
  writeFileSync(file, '{}\n');
  writeFileSync(join(dir, sid, 'subagents', 'agent-a1.meta.json'), JSON.stringify({ agentType: 'cairn:implementer', description: 'Build · pay' }));
  writeFileSync(join(dir, sid, 'subagents', 'agent-a1.jsonl'), '{}\n');
  return file;
}

test('a plan’s session is the one that ran cairn in it, even from the repo root; else the newest started in its worktree', async () => {
  const api = async () => JSON.parse((await get('/api/r/shop/plan/pay.json')).body) as { session: { sessionId: string; alive: boolean } | null };
  assert.equal((await api()).session, null);
  // A session started in the worktree that never ran cairn: found by its folder.
  transcript(wt, 'cccccccc-0000-0000-0000-000000000000');
  assert.equal((await api()).session?.sessionId, 'cccccccc-0000-0000-0000-000000000000');
  // An orchestrator at the repo root that runs `cd <worktree> && cairn next`: found by its note, ahead of the folder.
  transcript(repo, SID);
  const was = process.env.CLAUDE_CODE_SESSION_ID;
  process.env.CLAUDE_CODE_SESSION_ID = SID;
  try {
      // Only reading the plan, as the pane does for every plan, does not make a session the plan's.
    run(['status'], wt);
    assert.throws(() => run(['milestone', 'status'], wt), /no milestone run/);
    assert.equal(existsSync(join(process.env.CAIRN_HOME!, 'web', 'sessions', `${SID}.json`)), false);
    run(['next'], wt);
  } finally {
    process.env.CLAUDE_CODE_SESSION_ID = was;
  }
  assert.equal(JSON.parse(readFileSync(join(process.env.CAIRN_HOME!, 'web', 'sessions', `${SID}.json`), 'utf8')).cwd, wt);
  const s = (await api()).session;
  assert.equal(s?.sessionId, SID);
  assert.equal(s?.alive, true);
});

test('the change check moves when only a subagent writes, so a working agent’s card does not hold still', () => {
  const r = syncRepos().find((x) => x.id === 'shop')!;
  const view = readView(r);
  const notes = sessionNotes();
  const before = signature(r, view, notes);
  assert.equal(signature(r, view, notes), before, 'nothing moved');
  const sub = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', folderOf(repo), SID, 'subagents', 'agent-a1.jsonl');
  const later = new Date(Date.now() + 5_000);
  utimesSync(sub, later, later);
  assert.notEqual(signature(r, view, notes), before);
  // And the plan's own state file.
  const mid = signature(r, view, notes);
  utimesSync(join(pd(wt, 'pay'), 'state.json'), later, new Date(Date.now() + 9_000));
  assert.notEqual(signature(r, view, notes), mid);
});

test('cairn serve status names the running server and the list; serve adds the repo it runs in', () => {
  const status = run(['serve', 'status'], repo);
  assert.equal(status.data?.running, true);
  assert.equal(status.data?.url, `http://localhost:${server.port}/`);
  const another = makeRepo(join(base, 'another'));
  const r = run(['serve'], another);
  assert.equal(r.data?.started, false, 'one server for the machine: the running one is reused');
  assert.deepEqual(r.data?.added, [another]);
  assert.match(r.message, /The web view is running/);
  assert.throws(() => run(['serve', '--port', 'abc'], another), /--port must be a port number/);
});

/** Runs `fn` with the per-user folder somewhere fresh, so the test server's own files stay as they are. */
function inOtherHome<T>(fn: (home: string) => T): T {
  const was = process.env.CAIRN_HOME;
  const home = mkdtempSync(join(base, 'home-'));
  process.env.CAIRN_HOME = home;
  try {
    return fn(home);
  } finally {
    process.env.CAIRN_HOME = was;
  }
}

test('until someone runs cairn serve on the machine, cairn writes nothing under ~/.cairn', () => {
  inOtherHome((home) => {
    rmSync(home, { recursive: true, force: true });
    noteSession(wt, { CLAUDE_CODE_SESSION_ID: SID });
    const out = hookSessionStart({ cwd: repo });
    assert.equal(existsSync(home), false);
    assert.doesNotMatch(out, /web view/);
  });
});

test('a run file left by a restart or a reused pid is not the server, and serve stop never signals it', async () => {
  const sleeper = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    inOtherHome((home) => {
      mkdirSync(join(home, 'web'), { recursive: true });
      const write = (startedAt: string) => writeFileSync(join(home, 'web', 'serve.json'), JSON.stringify({ port: 4999, pid: sleeper.pid, startedAt }));
      write('2000-01-01T00:00:00.000Z');
      assert.equal(runningServer(), undefined, 'older than the last boot');
      write(new Date().toISOString());
      assert.equal(runningServer(), undefined, 'a live process, but not a cairn server');
      assert.equal(run(['serve', 'status'], repo).data?.running, false);
      assert.equal(run(['serve', 'stop'], repo).data?.stopped, false);
    });
    assert.equal(sleeper.exitCode, null, 'the unrelated process is still running');
  } finally {
    sleeper.kill();
  }
});

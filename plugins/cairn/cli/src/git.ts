import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DOCS_DIR } from './paths.ts';
import { CliError } from './util.ts';

/**
 * Git forks `maintenance run --auto --detach` after commit, merge and similar commands. That
 * background process can repack or prune while the CLI's next git command runs in the same
 * repo, so every CLI git call turns auto maintenance off. The user's own git commands are unaffected.
 */
const NO_AUTO_MAINTENANCE = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];

type Ran = { status: number | null; stdout: string; stderr: string };
let remembered: Map<string, Ran> | undefined;

/**
 * Runs `work`, which only reads, asking git each question once: reading every plan asks the same ones several times
 * over, and the pane waits on all of them while builds load the machine. Never around anything that writes.
 */
export function readingOnce<T>(work: () => T): T {
  if (remembered) return work();
  remembered = new Map();
  try {
    return work();
  } finally {
    remembered = undefined;
  }
}

function run(args: string[], cwd: string, env?: NodeJS.ProcessEnv): Ran {
  const key = JSON.stringify([cwd, args]);
  const known = remembered?.get(key);
  if (known) return known;
  const r = spawnSync('git', [...NO_AUTO_MAINTENANCE, ...args], { cwd, encoding: 'utf8', ...(env ? { env } : {}) });
  const ran = { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  remembered?.set(key, ran);
  return ran;
}

export function git(args: string[], cwd: string): string {
  const r = run(args, cwd);
  if (r.status !== 0) throw new CliError(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

/** Nothing here may prompt for credentials. */
const quietEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' });

/** Like `git`, but returns the outcome instead of throwing, and never prompts for credentials. */
export function gitTry(args: string[], cwd: string): { ok: boolean; out: string } {
  const r = run(args, cwd, quietEnv());
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() };
}

export function gitOk(args: string[], cwd: string): boolean {
  return run(args, cwd).status === 0;
}

export interface Worktree {
  path: string;
  branch?: string;
}

export function worktrees(cwd: string): Worktree[] {
  const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd, encoding: 'utf8' });
  const list: Worktree[] = [];
  for (const block of out.split('\n\n')) {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (!path) continue;
    const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
    list.push({ path, branch });
  }
  return list;
}

export const currentBranch = (cwd: string): string => git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
export const topLevel = (cwd: string): string => git(['rev-parse', '--show-toplevel'], cwd);
export const commonDir = (cwd: string): string => git(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd);

export const branchExists = (name: string, cwd: string): boolean =>
  gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], cwd);

/**
 * Never stage a plan folder's lock or an atomic write's temp file, even while another command holds one. The excludes
 * are anchored to the path: with an unanchored exclude, git stages nothing at all from a new untracked folder.
 */
const scratch = (path: string): string[] => [`:(exclude)${path}/.lock`, `:(exclude,glob)${path}/*.tmp`];

/**
 * Commit one file onto a branch that no worktree has checked out, without touching any worktree or its index. Throws
 * when git refuses any step; the branch is only moved, from the commit it was read at, once the new commit exists.
 */
export function commitOnto(cwd: string, branch: string, path: string, content: string, message: string): void {
  if (worktrees(cwd).some((w) => w.branch === branch)) throw new CliError(`${branch} is checked out in a worktree`);
  const dir = mkdtempSync(join(tmpdir(), 'cairn-index-'));
  const at = (args: string[], input?: string): string => {
    const r = spawnSync('git', [...NO_AUTO_MAINTENANCE, ...args], { cwd, encoding: 'utf8', env: { ...quietEnv(), GIT_INDEX_FILE: join(dir, 'index') }, ...(input === undefined ? {} : { input }) });
    if (r.status !== 0) throw new CliError(`git ${args[0]} failed: ${(r.stderr || r.stdout || '').trim()}`);
    return r.stdout.trim();
  };
  try {
    const head = at(['rev-parse', '--verify', `refs/heads/${branch}`]);
    at(['read-tree', head]);
    const blob = at(['hash-object', '-w', '--stdin', '--no-filters'], content);
    at(['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`]);
    const tree = at(['write-tree']);
    if (tree === at(['rev-parse', `${head}^{tree}`])) return;
    const sign = gitTry(['config', '--bool', 'commit.gpgsign'], cwd).out === 'true' ? ['-S'] : [];
    const commit = at(['commit-tree', tree, '-p', head, ...sign, '-m', message]);
    at(['update-ref', `refs/heads/${branch}`, commit, head]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** How many times, and how far apart, a commit retries while another git command in the worktree holds its index. */
export const INDEX_LOCK_TRIES = 5;
const INDEX_LOCK_PAUSE_MS = 250;

/**
 * `git`, retried while another command holds the worktree's index.lock. In the plan stage two writers work in one
 * worktree (the proof-writer commits its proof code while cairn commits the plan folder), and their commits can meet.
 */
function gitIndexed(args: string[], cwd: string): string {
  for (let i = 1; ; i++) {
    try {
      return git(args, cwd);
    } catch (e) {
      if (i >= INDEX_LOCK_TRIES || !/index\.lock/.test((e as Error).message)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, INDEX_LOCK_PAUSE_MS);
    }
  }
}

/** What a file held in each commit that changed it on this branch, newest first, byte for byte. */
export function fileVersions(cwd: string, path: string): string[] {
  const shas = gitTry(['log', '--format=%H', '--', path], cwd);
  return (shas.ok ? shas.out.split('\n').filter(Boolean) : []).flatMap((sha) => {
    const r = run(['show', `${sha}:${path}`], cwd);
    return r.status === 0 ? [r.stdout] : [];
  });
}

/** Commit only the given path, if it has changes. */
export function commitPath(cwd: string, path: string, message: string): boolean {
  gitIndexed(['add', '-A', '--', path, ...scratch(path)], cwd);
  if (gitOk(['diff', '--cached', '--quiet', '--', path], cwd)) return false;
  gitIndexed(['commit', '-q', '-m', message, '--', path], cwd);
  return true;
}

/** Like `commitPath`, over several paths. */
export function commitPaths(cwd: string, paths: string[], message: string): boolean {
  gitIndexed(['add', '-A', '--', ...paths], cwd);
  if (gitOk(['diff', '--cached', '--quiet', '--', ...paths], cwd)) return false;
  gitIndexed(['commit', '-q', '-m', message, '--', ...paths], cwd);
  return true;
}

/**
 * Non-merge commits on `head`'s first-parent history since `base`, each with the files it changed. A task branch
 * merged with `--no-ff` hangs off the second parent, so only work committed directly on `head` (or merged by
 * fast-forward) shows up here.
 */
export function directCommits(cwd: string, base: string, head: string): { sha: string; files: string[] }[] {
  // One log call. With -z each commit reads: \x01, sha, NUL, then (when it touched files) a newline and its NUL-separated paths.
  const out = git(['log', '--first-parent', '--no-merges', '--name-only', '-z', '--format=%x01%H', `${base}..${head}`], cwd);
  return out.split('\x01').filter(Boolean).map((chunk) => {
    const [sha = '', ...paths] = chunk.split('\0');
    return { sha: sha.slice(0, 7), files: paths.map((f, i) => (i === 0 ? f.replace(/^\n/, '') : f)).filter(Boolean) };
  });
}

/** What a close writes outside the plan folder: OVERVIEW.md and USAGE.md, plus the decision and area folders that 0.6 closes wrote. They do not count as new work after a merge. */
export const CLOSE_PUBLISHED = [`${DOCS_DIR}/decisions`, `${DOCS_DIR}/system`, `${DOCS_DIR}/OVERVIEW.md`, `${DOCS_DIR}/USAGE.md`];

export type MergeState = 'merged' | 'open' | 'unknown';


/** A branch or base name that is safe to hand to git: state.json is committed, so it is untrusted. */
export function safeRef(cwd: string, name: string): boolean {
  if (!name || name.startsWith('-') || name.includes('@{')) return false;
  return gitOk(['check-ref-format', '--branch', name], cwd);
}

/**
 * Whether `branch` has landed in `base`, judged locally with no network. Prefers `origin/<base>` when that ref
 * exists, else the local base. Commits that touch only the plan folder (the record, findings and PR link written
 * after the merge) do not count. Invalid or missing refs are `unknown`.
 */
export function mergeState(cwd: string, branch: string, base: string, planRel: string): MergeState {
  if (!safeRef(cwd, branch) || !safeRef(cwd, base) || !branchExists(branch, cwd)) return 'unknown';
  let ref: string;
  if (gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${base}`], cwd)) ref = `origin/${base}`;
  else if (branchExists(base, cwd)) ref = base;
  else return 'unknown';
  const quiet = [planRel, ...CLOSE_PUBLISHED].map((p) => `:(exclude,top,literal)${p}`);
  const args = ['rev-list', '-n', '1', '--end-of-options', `${ref}..${branch}`, '--', ':/', ...quiet];
  const r = spawnSync('git', [...NO_AUTO_MAINTENANCE, ...args], { cwd, encoding: 'utf8', env: quietEnv() });
  if (r.status !== 0) return 'unknown';
  return r.stdout.trim() === '' ? 'merged' : 'open';
}

/** The cached answers from `gh` about pull requests, in the repo's shared git folder. */
export const prCacheFile = (mainRoot: string): string => join(commonDir(mainRoot), 'cairn-pr-state.json');

/** What GitHub says about a pull request. `unknown`: none was found, or `gh` could not say. */
export type PrState = 'merged' | 'closed' | 'open' | 'unknown';

/** The pull request to look up: by its URL when one was recorded (it outlives the branch), else by the branch. */
export interface PrRef {
  url?: string;
  branch: string;
}

const PR_CACHE_TTL_MS = 60_000;
type PrCache = Record<string, { state?: PrState; /** Written before 0.48. */ merged?: boolean; at: number }>;

/** A pull request URL that is safe to hand to `gh`: plan state is committed, so it is untrusted. */
export const prUrl = (url: string | undefined): string | undefined => (url && /^https:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/\d+$/.test(url) ? url : undefined);
const prKey = (pr: PrRef): string => prUrl(pr.url) ?? pr.branch;

function readPrCache(file: string): PrCache {
  try {
    const c = JSON.parse(readFileSync(file, 'utf8'));
    return c && typeof c === 'object' && !Array.isArray(c) ? c : {};
  } catch {
    return {};
  }
}

function writePrCache(file: string, add: PrCache): void {
  try {
    writeFileSync(file, JSON.stringify({ ...readPrCache(file), ...add }));
  } catch {
    // An unwritable cache only costs another call.
  }
}

const cachedState = (hit: PrCache[string] | undefined): PrState | undefined => hit?.state ?? (hit?.merged ? 'merged' : undefined);
const recent = (hit: PrCache[string] | undefined): boolean => !!hit && Date.now() - hit.at < PR_CACHE_TTL_MS;

/** The last answer about a pull request, however old, with no network: for hooks. */
export const cachedPrState = (pr: PrRef, cacheFile: string): PrState | undefined => cachedState(readPrCache(cacheFile)[prKey(pr)]);

/** Record what cairn itself just did to a pull request, so the next read does not see a stale answer. */
export const rememberPrState = (pr: PrRef, state: PrState, cacheFile: string): void => writePrCache(cacheFile, { [prKey(pr)]: { state, at: Date.now() } });

const toPrState = (s: string): PrState => (s === 'MERGED' ? 'merged' : s === 'CLOSED' ? 'closed' : s === 'OPEN' ? 'open' : 'unknown');

const quietGh = (args: string[], cwd: string, timeout: number) => spawnSync('gh', args, { cwd, encoding: 'utf8', timeout, env: quietEnv() });

/**
 * What `gh` says about a pull request (a squash merge, and one closed without merging, show only here). The answer is
 * cached so the pane's polling never waits on the network: merged for good, anything else for a minute, since a closed
 * pull request can be reopened. `fresh` asks again unless it is already known to be merged.
 */
export function prState(cwd: string, pr: PrRef, cacheFile: string, fresh = false): PrState {
  const hit = readPrCache(cacheFile)[prKey(pr)];
  const known = cachedState(hit);
  if (known === 'merged') return known;
  if (recent(hit) && !fresh) return known ?? 'unknown';
  const what = prUrl(pr.url) ?? (safeRef(cwd, pr.branch) ? pr.branch : undefined);
  if (!what) return 'unknown';
  const r = quietGh(['pr', 'view', what, '--json', 'state', '-q', '.state'], cwd, 5000);
  const state = r.status === 0 ? toPrState(r.stdout.trim()) : 'unknown';
  rememberPrState(pr, state, cacheFile);
  return state;
}

/**
 * A plan's pull request, looked at the way a person would: one that was closed and replaced by another from the same
 * branch is judged by the replacement. With `offline`, only answers already on disk.
 */
export function planPrState(cwd: string, pr: PrRef, cacheFile: string, look: { fresh?: boolean; offline?: boolean } = {}): PrState {
  const ask = (p: PrRef): PrState => (look.offline ? (cachedPrState(p, cacheFile) ?? 'unknown') : prState(cwd, p, cacheFile, look.fresh));
  const state = ask(pr);
  if (state !== 'closed' || !prUrl(pr.url)) return state;
  const latest = ask({ branch: pr.branch });
  return latest === 'open' || latest === 'merged' ? latest : state;
}

/** From this many pull requests to look up, one listing is asked for instead of a call each. */
const PR_LIST_FROM = 4;

/** Fill the cache for many pull requests with one `gh` call. One the listing leaves out is looked up on its own later. */
export function primePrStates(cwd: string, prs: PrRef[], cacheFile: string, fresh = false): void {
  const cache = readPrCache(cacheFile);
  const want = prs.filter((p) => prUrl(p.url) && cachedState(cache[prKey(p)]) !== 'merged' && (fresh || !recent(cache[prKey(p)])));
  if (want.length < PR_LIST_FROM) return;
  const r = quietGh(['pr', 'list', '--state', 'all', '--limit', '500', '--json', 'url,state'], cwd, 20_000);
  const at = Date.now();
  const add: PrCache = {};
  // `gh` is down: keep what was known for a minute, rather than waiting on it once per plan.
  if (r.status !== 0) for (const p of want) add[prKey(p)] = { state: cachedState(cache[prKey(p)]) ?? 'unknown', at };
  else {
    try {
      const listed = new Map((JSON.parse(r.stdout) as { url: string; state: string }[]).map((x) => [x.url, toPrState(x.state)]));
      for (const p of want) if (listed.has(prKey(p))) add[prKey(p)] = { state: listed.get(prKey(p))!, at };
    } catch {
      // Not a listing: each is looked up on its own.
    }
  }
  if (Object.keys(add).length) writePrCache(cacheFile, add);
}

/**
 * Where a plan's branch stands: merged by local history, else what its pull request says, else local history's answer.
 * For labels and ordering only. Tickets move on GitHub's own answer (`commands/settle.ts`).
 */
export function landedState(cwd: string, pr: PrRef, base: string, planRel: string, cacheFile: string): MergeState | 'closed' {
  // Merged is for good: a pull request already known to be needs no look at the branch.
  if (prUrl(pr.url) && cachedPrState(pr, cacheFile) === 'merged') return 'merged';
  const local = mergeState(cwd, pr.branch, base, planRel);
  if (local === 'merged' || (local === 'unknown' && !prUrl(pr.url))) return local;
  const remote = planPrState(cwd, pr, cacheFile);
  return remote === 'unknown' ? local : remote;
}

/** `origin/develop` and `refs/heads/develop` both name the branch `develop`. */
export const branchName = (ref: string): string => ref.replace(/^refs\/heads\//, '').replace(/^(?:refs\/remotes\/)?origin\//, '');

const onOrigin = (cwd: string, branch: string): boolean => gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`], cwd);

/**
 * The branch a plan's pull request goes into, given the branch it started from. A workspace branch that was never pushed
 * (Orca makes one per workspace) is no target, so origin's default branch is used instead. Local refs only, no fetch.
 * With no origin, or nothing known about its branches, the starting branch stays the target. `preferred` (the config's
 * `base`) comes before origin's default branch.
 */
export function targetBranch(cwd: string, start: string, preferred?: string): string {
  const here = branchName(start);
  if (!gitOk(['remote', 'get-url', 'origin'], cwd) || onOrigin(cwd, here)) return here;
  if (preferred) return branchName(preferred);
  const head = gitTry(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], cwd);
  if (head.ok && head.out) return branchName(head.out);
  return ['main', 'master'].find((b) => onOrigin(cwd, b)) ?? here;
}

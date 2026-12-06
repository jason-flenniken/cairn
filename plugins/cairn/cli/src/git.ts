import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { DOCS_DIR } from './paths.ts';
import { CliError } from './util.ts';

/**
 * Git forks `maintenance run --auto --detach` after commit, merge and similar commands. That
 * background process can repack or prune while the CLI's next git command runs in the same
 * repo, so every CLI git call turns auto maintenance off. The user's own git commands are unaffected.
 */
const NO_AUTO_MAINTENANCE = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];

export function git(args: string[], cwd: string): string {
  const r = spawnSync('git', [...NO_AUTO_MAINTENANCE, ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new CliError(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

/** Nothing here may prompt for credentials. */
const quietEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' });

/** Like `git`, but returns the outcome instead of throwing, and never prompts for credentials. */
export function gitTry(args: string[], cwd: string): { ok: boolean; out: string } {
  const r = spawnSync('git', [...NO_AUTO_MAINTENANCE, ...args], { cwd, encoding: 'utf8', env: quietEnv() });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

export function gitOk(args: string[], cwd: string): boolean {
  return spawnSync('git', [...NO_AUTO_MAINTENANCE, ...args], { cwd, encoding: 'utf8' }).status === 0;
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

const PR_CACHE_TTL_MS = 60_000;
type PrCache = Record<string, { merged: boolean; at: number }>;

/**
 * Whether `gh` says the branch's pull request is merged (a squash or rebase merge shows only here). The answer is
 * cached so the pane's polling never waits on the network; a failed call counts as not merged.
 */
export function prMerged(cwd: string, branch: string, cacheFile: string): boolean {
  let cache: PrCache = {};
  try {
    cache = JSON.parse(readFileSync(cacheFile, 'utf8'));
  } catch {
    // No cache yet.
  }
  const hit = cache[branch];
  if (hit && (hit.merged || Date.now() - hit.at < PR_CACHE_TTL_MS)) return hit.merged;
  if (!safeRef(cwd, branch)) return false;
  const r = spawnSync('gh', ['pr', 'view', branch, '--json', 'state', '-q', '.state'], { cwd, encoding: 'utf8', timeout: 5000, env: quietEnv() });
  const merged = r.status === 0 && r.stdout.trim() === 'MERGED';
  try {
    writeFileSync(cacheFile, JSON.stringify({ ...cache, [branch]: { merged, at: Date.now() } }));
  } catch {
    // An unwritable cache only costs another call.
  }
  return merged;
}

/** Merged by local ancestry, else by the pull request's state. Display only: nothing gates on it. */
export function landedState(cwd: string, branch: string, base: string, planRel: string, cacheFile: string): MergeState {
  const local = mergeState(cwd, branch, base, planRel);
  return local === 'open' && prMerged(cwd, branch, cacheFile) ? 'merged' : local;
}

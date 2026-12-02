// Agent workspaces cairn works through when one is installed and holds the repository: Orca today. cairn stays the
// only writer of plan state; the workspace only gets what it shows: plan worktrees on its board, plan sessions in its
// terminals, and each plan's stage on its card. Every call here is best effort: a missing or failing workspace means
// cairn does the thing itself, as it does without one.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { gitTry } from './git.ts';
import type { Config } from './types.ts';

/** `orca`, or a stand-in named by CAIRN_ORCA (tests). */
export const orcaBin = () => process.env.CAIRN_ORCA || 'orca';

type Reply = { ok: true; result: Record<string, unknown> } | { ok: false; error: string };

// Orca's JSON can carry raw control characters inside strings (terminal previews); outside strings they are only spacing.
const parse = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return JSON.parse(s.replace(/[\u0000-\u001f]/g, ' '));
  }
};

/** One `orca … --json` call; never throws. */
export function orca(args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Reply {
  const r = spawnSync(orcaBin(), [...args, '--json'], { encoding: 'utf8', timeout: opts.timeoutMs ?? 20_000, ...(opts.cwd ? { cwd: opts.cwd } : {}) });
  if (r.error || typeof r.stdout !== 'string') return { ok: false, error: r.error?.message ?? 'no output' };
  try {
    const v = parse(r.stdout) as { ok?: boolean; result?: Record<string, unknown>; error?: { message?: string } };
    return v.ok === true ? { ok: true, result: v.result ?? {} } : { ok: false, error: v.error?.message ?? (r.stderr || 'failed').trim() };
  } catch {
    return { ok: false, error: (r.stderr || r.stdout || 'not JSON').trim().slice(0, 300) };
  }
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

const repos = new Map<string, string | undefined>();
/** Forget what Orca said about each repository (tests). */
export const forgetOrca = () => repos.clear();

/**
 * The id Orca knows this repository by, when cairn should work through Orca: Orca runs and the repository was added
 * to it. Undefined otherwise, or when the config's `host` is "local" (or CAIRN_HOST=local). Asked once per process.
 */
export function orcaRepo(cfg: Pick<Config, 'host'>, mainRoot: string): string | undefined {
  if (cfg.host === 'local' || process.env.CAIRN_HOST === 'local') return undefined;
  if (repos.has(mainRoot)) return repos.get(mainRoot);
  const list = orca(['repo', 'list'], { timeoutMs: 5_000 });
  const me = real(mainRoot);
  const all = list.ok && Array.isArray(list.result.repos) ? (list.result.repos as { id?: unknown; path?: unknown }[]) : [];
  const hit = all.find((x) => typeof x.path === 'string' && typeof x.id === 'string' && real(x.path) === me);
  const id = typeof hit?.id === 'string' ? hit.id : undefined;
  repos.set(mainRoot, id);
  return id;
}

/**
 * A new plan worktree, made by Orca so it shows on Orca's board as a child of the workspace cairn runs in: on
 * `branch`, from `base`. Undefined when Orca could not make it exactly so; anything it made is taken away again.
 */
export function orcaWorktree(repo: string, o: { name: string; branch: string; base: string; cwd: string }): string | undefined {
  const want = gitTry(['rev-parse', '--verify', `${o.base}^{commit}`], o.cwd);
  if (!want.ok) return undefined;
  const r = orca(['worktree', 'create', '--repo', `id:${repo}`, '--name', o.name, '--branch', o.branch, '--base-branch', o.base, '--setup', 'skip'], { cwd: o.cwd, timeoutMs: 120_000 });
  const path = r.ok ? (r.result.worktree as { path?: unknown } | undefined)?.path : undefined;
  if (typeof path !== 'string') return undefined;
  const head = gitTry(['rev-parse', '--abbrev-ref', 'HEAD'], path);
  const at = gitTry(['rev-parse', 'HEAD'], path);
  if (existsSync(path) && head.out === o.branch && at.out === want.out) return path;
  orca(['worktree', 'rm', '--worktree', `path:${path}`, '--force']);
  gitTry(['worktree', 'remove', '--force', path], o.cwd);
  gitTry(['branch', '-D', o.branch], o.cwd);
  return undefined;
}

/** What a plan's card on Orca's board says. */
export interface Card {
  status: 'todo' | 'in-progress' | 'in-review' | 'completed';
  comment: string;
  issue?: string;
  pr?: number;
  unread?: boolean;
}

/** Put a plan's stage on its worktree's card. The Linear link goes alone: Orca without Linear refuses it, and the rest still lands. */
export function orcaCard(wt: string, c: Card): boolean {
  const at = ['--worktree', `path:${wt}`];
  const set = orca(['worktree', 'set', ...at, '--workspace-status', c.status, '--comment', c.comment, ...(c.pr ? ['--pr', String(c.pr)] : []), ...(c.unread ? ['--unread'] : [])]);
  if (c.issue) orca(['worktree', 'set', ...at, '--linear-issue', c.issue]);
  return set.ok;
}

/** Run `command` in a new Orca terminal in the worktree; its handle, or undefined when Orca did not start it. */
export function orcaTerminal(wt: string, title: string, command: string): string | undefined {
  const r = orca(['terminal', 'create', '--worktree', `path:${wt}`, '--title', title, '--command', command]);
  const h = r.ok ? (r.result.terminal as { handle?: unknown } | undefined)?.handle : undefined;
  return typeof h === 'string' ? h : undefined;
}

/** Whether someone closed the terminal in Orca. Undefined when Orca cannot say (it restarted, or is gone). */
export function orcaClosed(handle: string): boolean | undefined {
  const r = orca(['terminal', 'show', '--terminal', handle]);
  if (!r.ok) return undefined;
  const t = r.result.terminal as { exitCause?: { kind?: unknown }; connected?: unknown } | undefined;
  if (t?.exitCause?.kind === 'operator_close') return true;
  return t?.connected === true ? false : undefined;
}

/** Show the terminal in Orca. */
export const orcaShow = (handle: string) => orca(['terminal', 'switch', '--terminal', handle]).ok;

/** Shell-quote one word; plain words stay bare, so a `claude` the shell wraps (Orca does) is still the wrapper. */
export const sh = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`);

/** The process running a session, found by the session id on its command line; undefined if none within `waitMs`. */
export function pidOf(sessionId: string, waitMs = 15_000): number | undefined {
  const until = Date.now() + waitMs;
  for (;;) {
    const ps = spawnSync('ps', ['-A', '-ww', '-o', 'pid=,args='], { encoding: 'utf8' });
    for (const line of (ps.stdout ?? '').split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      // The shell that runs the pipeline carries the id too; the session is the process it starts.
      if (m && m[2]!.includes(`--session-id ${sessionId}`) && !/^(\S*\/)?(sh|bash|zsh|dash)\s/.test(m[2]!)) return Number(m[1]);
    }
    if (Date.now() >= until) return undefined;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  }
}

/**
 * An agent workspace cairn can work through. Each step is optional in effect: undefined (or false) means the
 * workspace did not do it, and cairn does it itself. Orca is the one today; another (Paseo) adds an entry to `HOSTS`.
 */
export interface Host {
  name: 'orca';
  /** A new plan worktree on `branch` from `base`, made so the workspace shows it. */
  makeWorktree(o: { name: string; branch: string; base: string; cwd: string }): string | undefined;
  /** Run a session's shell command line in a new terminal of the worktree: its handle and the session's process. */
  startSession(o: { worktree: string; title: string; command: string; sessionId: string }): { handle: string; pid: number } | undefined;
  /** Put where a plan stands on its card. */
  card(worktree: string, c: Card): boolean;
  /** Whether a person stopped the session in the workspace; undefined when it cannot say. */
  stopped(handle: string): boolean | undefined;
  /** Bring the session's terminal to the front. */
  show(handle: string): boolean;
}

function orcaHost(repo: string): Host {
  return {
    name: 'orca',
    makeWorktree: (o) => orcaWorktree(repo, o),
    startSession: (o) => {
      const handle = orcaTerminal(o.worktree, o.title, o.command);
      if (handle === undefined) return undefined;
      const pid = pidOf(o.sessionId);
      if (pid !== undefined) return { handle, pid };
      // The session never showed: close the terminal, so it cannot start late beside the one cairn starts instead.
      orca(['terminal', 'close', '--terminal', handle]);
      return undefined;
    },
    card: orcaCard,
    stopped: orcaClosed,
    show: orcaShow,
  };
}

/** The workspace cairn works through for this repository, if any: Orca when it runs and holds it. */
export function hostFor(cfg: Pick<Config, 'host'>, mainRoot: string): Host | undefined {
  const repo = orcaRepo(cfg, mainRoot);
  return repo === undefined ? undefined : orcaHost(repo);
}

/** The workspace a session was started in, by the name its launch kept: to ask about that session, whatever runs now. */
export const hostNamed = (name: Host['name']): Host => ({ orca: orcaHost('') })[name];

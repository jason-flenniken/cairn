// What the web view reads (docs/plans/2026-12-17-web-view-design.md): the machine's list of repos, which session works
// on which plan, each repo's plans, and the session of a plan from Claude Code's own transcripts. Writes only under the
// per-user folder `~/.cairn/web/`; never a plan's state. web-page.ts draws it, commands/serve.ts serves it.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, uptime } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { cmdStatus } from './commands/status.ts';
import { context } from './locate.ts';
import { readAgents, readHead, transcriptOf, type AgentDetail } from './sessions.ts';
import { isActive, type Row, type Times } from '../../hooks/mod/plan-text.ts';

/** A status row as `status --all --json` gives it, with the fields the page reads beyond plan-text's `Row`. */
export type PlanRow = Row & {
  state: Row['state'] & { drift?: unknown };
  worktree?: string;
  dir?: string;
  epic?: string;
  levelLabel?: string;
  linearDue?: number;
  needsUser?: boolean;
  next?: { text?: string };
};
export type View = Times & { plans: PlanRow[] };

/** One repo the server shows: its main worktree, the short name its URLs use, and its last status read. */
export type Repo = { id: string; root: string; cached?: { view: View; at: number }; error?: string };

/** A transcript written to within this long is a session at work; so is one that ran a cairn command that recently. */
export const LIVE_MS = 120_000;
/** Read status again at least this often, for what no state file shows (a pull request merged on GitHub). */
export const STALE_MS = 30_000;
/** A session note this old no longer names a plan's session, and is removed when the server starts. */
const NOTE_KEEP_MS = 14 * 24 * 3600_000;
/** A command run from the same folder this soon after the last note does not write another. */
const NOTE_EVERY_MS = 30_000;

// ---- the per-user folder -------------------------------------------------------------------------------------------

/** cairn's per-user folder. `CAIRN_HOME` moves it (tests). */
export const home = () => process.env.CAIRN_HOME || join(homedir(), '.cairn');
const webDir = () => join(home(), 'web');
const reposFile = () => join(webDir(), 'repos.json');
export const runFile = () => join(webDir(), 'serve.json');
export const logFile = () => join(webDir(), 'serve.log');
const notesDir = () => join(webDir(), 'sessions');

/**
 * True once someone has run `cairn serve` on this machine (it makes `~/.cairn/web/`). Until then cairn writes nothing
 * under `~/.cairn`: the web view is opt-in, and a plugin that many people install keeps out of their home folder.
 */
export const webInUse = () => existsSync(webDir());

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The repos the web view shows, by main worktree, in the order they were added. */
export function listedRepos(): string[] {
  const j = readJson(reposFile()) as { repos?: unknown } | undefined;
  return Array.isArray(j?.repos) ? j.repos.filter((x): x is string => typeof x === 'string') : [];
}

/** Adds the repo `path` is in (by its main worktree) to the list; returns that root, or undefined outside git. */
export function addRepo(path: string): string | undefined {
  let root: string;
  try {
    root = context(resolve(path)).mainRoot;
  } catch {
    return undefined;
  }
  const repos = listedRepos();
  if (!repos.includes(root)) {
    mkdirSync(webDir(), { recursive: true });
    writeFileSync(reposFile(), JSON.stringify({ repos: [...repos, root] }, null, 2) + '\n');
  }
  return root;
}

/**
 * The running server, when its file names it and it is still the same process. A pid alone is not enough: after a
 * restart (or a server killed outright) the file stays and the pid can belong to anything, which `serve stop` must never
 * signal. So the file must be newer than the last boot, and the process must still be a `serve --foreground`.
 */
export function runningServer(): { port: number; pid: number } | undefined {
  const j = readJson(runFile()) as { port?: unknown; pid?: unknown; startedAt?: unknown } | undefined;
  if (typeof j?.port !== 'number' || typeof j.pid !== 'number' || typeof j.startedAt !== 'string') return undefined;
  const started = Date.parse(j.startedAt);
  if (!Number.isFinite(started) || started < Date.now() - uptime() * 1000) return undefined;
  try {
    process.kill(j.pid, 0);
  } catch {
    return undefined;
  }
  if (j.pid !== process.pid && !isServeProcess(j.pid)) return undefined;
  return { port: j.port, pid: j.pid };
}

/** Whether `pid` is a cairn web server, by its command line. Where `ps` can't say, the boot check above stands alone. */
function isServeProcess(pid: number): boolean {
  const r = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  if (r.error !== undefined || r.status === null) return true;
  return r.status === 0 && /\bserve\b.*--foreground/.test(r.stdout);
}

// ---- which session works on which plan -----------------------------------------------------------------------------

type Note = { sessionId: string; cwd: string; at: number };
const SESSION_ID = /^[A-Za-z0-9-]{8,80}$/;

/**
 * Notes that the Claude Code session running this command works in `cwd`. Claude Code gives every command it runs the
 * session's id (`CLAUDE_CODE_SESSION_ID`), so `cd <plan worktree> && cairn …` names the plan's session exactly, from any
 * client, with or without the mod. Never throws: a note that can't be written only means the page finds less.
 */
export function noteSession(cwd: string, env: NodeJS.ProcessEnv = process.env, nowMs = Date.now()): void {
  const id = env.CLAUDE_CODE_SESSION_ID;
  if (id === undefined || !SESSION_ID.test(id) || !webInUse()) return;
  try {
    const file = join(notesDir(), `${id}.json`);
    const was = readJson(file) as Partial<Note> | undefined;
    if (was?.cwd === cwd && typeof was.at === 'number' && nowMs - was.at < NOTE_EVERY_MS) return;
    mkdirSync(notesDir(), { recursive: true });
    // A session's first note clears out the old ones, so the folder stays small without a server running.
    if (was === undefined) sessionNotes(nowMs, true);
    writeFileSync(file, JSON.stringify({ sessionId: id, cwd, at: nowMs } satisfies Note) + '\n');
  } catch {
    // The page falls back to the plan worktree's newest transcript.
  }
}

/** Every session note, newest first; ones older than the keep time are removed when `prune` is set. */
export function sessionNotes(nowMs = Date.now(), prune = false): Note[] {
  let names: string[] = [];
  try {
    names = readdirSync(notesDir()).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const notes = names.flatMap((n): Note[] => {
    const j = readJson(join(notesDir(), n)) as Partial<Note> | undefined;
    if (typeof j?.sessionId !== 'string' || typeof j.cwd !== 'string' || typeof j.at !== 'number') return [];
    if (nowMs - j.at > NOTE_KEEP_MS) {
      if (prune) rmSync(join(notesDir(), n), { force: true });
      return [];
    }
    return [{ sessionId: j.sessionId, cwd: j.cwd, at: j.at }];
  });
  return notes.sort((a, b) => b.at - a.at);
}

/** What plan a folder belongs to, by its git branch, cached for a while: a worktree's branch rarely changes. */
const placeCache = new Map<string, { at: number; place?: { root: string; slug: string } }>();
const PLACE_TTL_MS = 300_000;

function placeOf(cwd: string, nowMs: number): { root: string; slug: string } | undefined {
  const hit = placeCache.get(cwd);
  if (hit !== undefined && nowMs - hit.at < PLACE_TTL_MS) return hit.place;
  let place: { root: string; slug: string } | undefined;
  try {
    const ctx = context(cwd);
    if (ctx.plan !== undefined) place = { root: ctx.mainRoot, slug: ctx.plan.slug };
  } catch {
    // Gone, or not a repo any more.
  }
  placeCache.set(cwd, { at: nowMs, place });
  return place;
}

/** Where Claude Code keeps a session's transcript, remembered once found (finding it walks every project folder). */
const transcriptCache = new Map<string, string>();
function transcriptFor(sessionId: string): string | undefined {
  const hit = transcriptCache.get(sessionId);
  if (hit !== undefined) return hit;
  const found = transcriptOf(sessionId);
  if (found !== undefined) transcriptCache.set(sessionId, found);
  return found;
}

const projectsDir = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
/** Claude Code's folder for a working directory: every character not a letter or digit becomes a dash. */
export const folderOf = (dir: string) => dir.replace(/[^A-Za-z0-9]/g, '-');

export type Found = { file: string; sessionId: string; mtime: number; notedAt?: number };

function mtimeOf(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

/** The newest transcript Claude Code started in `dir`. */
function newestIn(dir: string): Found | undefined {
  const at = join(projectsDir(), folderOf(dir));
  let names: string[] = [];
  try {
    names = readdirSync(at).filter((n) => n.endsWith('.jsonl'));
  } catch {
    return undefined;
  }
  return names
    .map((n) => ({ file: join(at, n), sessionId: n.replace(/\.jsonl$/, ''), mtime: mtimeOf(join(at, n)) }))
    .sort((a, b) => b.mtime - a.mtime)[0];
}

/**
 * The session working on a plan: the one that most recently ran a cairn command inside the plan (its worktree or one of
 * its task worktrees), else the newest transcript started in the plan's worktree (a session that hasn't run cairn yet).
 */
export function planSession(repo: Repo, row: PlanRow, notes: Note[], nowMs = Date.now()): Found | undefined {
  const slug = row.state.slug;
  for (const n of notes) {
    const place = placeOf(n.cwd, nowMs);
    if (place?.root !== repo.root || place.slug !== slug) continue;
    const file = transcriptFor(n.sessionId);
    // A subagent's id has no transcript of its own at the top: its session's note is the one to use.
    if (file !== undefined) return { file, sessionId: n.sessionId, mtime: mtimeOf(file), notedAt: n.at };
  }
  return row.worktree === undefined ? undefined : newestIn(row.worktree);
}

export type SessionNow = { sessionId: string; alive: boolean; lastSeenSec?: number; activity?: string; isBusy: boolean; usd?: number; agents: AgentDetail[] };

/** Where the plan's session stands now, with its subagents in full. */
export function sessionNow(repo: Repo, row: PlanRow, nowMs = Date.now(), notes = sessionNotes(nowMs)): SessionNow | undefined {
  const f = planSession(repo, row, notes, nowMs);
  if (f === undefined) return undefined;
  const last = Math.max(f.mtime, f.notedAt ?? 0);
  const alive = nowMs - last < LIVE_MS;
  const head = readHead({ sessionId: f.sessionId, pid: 0 }, nowMs, f.file, alive);
  return { sessionId: f.sessionId, ...head, agents: readAgents({ sessionId: f.sessionId, pid: 0 }, alive) };
}

// ---- the repos and their plans -------------------------------------------------------------------------------------

const repos = new Map<string, Repo>();

/** The repos as the list has them now, each under a name from its folder (`-2` on a clash), in the list's order. */
export function syncRepos(): Repo[] {
  const byRoot = new Map([...repos.values()].map((r) => [r.root, r]));
  repos.clear();
  for (const root of listedRepos()) {
    const base = basename(root).toLowerCase().replace(/[^a-z0-9._-]/g, '-') || 'repo';
    let id = base;
    for (let n = 2; repos.has(id); n++) id = `${base}-${n}`;
    repos.set(id, { ...(byRoot.get(root) ?? { root }), id, root });
  }
  return [...repos.values()];
}

/** The repo a `/r/<id>/…` path names, as the list has it now. */
export function repoById(id: string): Repo | undefined {
  syncRepos();
  return repos.get(id);
}

/** A repo's plans as `cairn status --all` reads them, kept for STALE_MS. A repo that can't be read shows why. */
export function readView(repo: Repo, nowMs = Date.now()): View {
  if (repo.cached !== undefined && nowMs - repo.cached.at < STALE_MS) return repo.cached.view;
  let view: View;
  try {
    const data = (cmdStatus(context(repo.root), { all: true, json: true }).data ?? {}) as { plans?: PlanRow[]; history?: Times['history'] };
    view = { plans: data.plans ?? [], history: data.history, readAt: nowMs };
    delete repo.error;
  } catch (e) {
    repo.error = e instanceof Error ? e.message : String(e);
    view = { plans: [], readAt: nowMs };
  }
  repo.cached = { view, at: nowMs };
  return view;
}

/**
 * What changes a repo's pages, from stats alone: each plan's state file, its session's transcript and each of that
 * session's subagent transcripts (a working agent writes only its own file while the main session waits on it).
 */
export function signature(repo: Repo, view: View, notes: Note[], nowMs = Date.now()): string {
  const parts: string[] = [repo.root, repo.error ?? ''];
  for (const r of view.plans) {
    if (r.dir !== undefined) parts.push(`${r.dir}:${mtimeOf(join(r.dir, 'state.json'))}`);
    const f = isActive(r) ? planSession(repo, r, notes, nowMs) : undefined;
    if (f === undefined) continue;
    parts.push(`${f.file}:${f.mtime}:${f.notedAt ?? ''}`);
    const sub = join(f.file.replace(/\.jsonl$/, ''), 'subagents');
    try {
      for (const n of readdirSync(sub)) parts.push(`${n}:${mtimeOf(join(sub, n))}`);
    } catch {
      // No subagents yet.
    }
  }
  return parts.join('|');
}

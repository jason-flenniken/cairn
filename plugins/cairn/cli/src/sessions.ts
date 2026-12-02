// What a plan's background `claude -p` session is doing, read from outside it: whether its process is alive, and
// from Claude Code's own transcript of it, its last tool call, its subagents and its cost. The transcript format is
// Claude Code's, not cairn's: everything here reads it leniently, and a missing or odd file only means less detail.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** One launch of a plan's session, as the run record keeps it. */
export interface Attempt {
  plan: string;
  n: number;
  sessionId: string;
  pid: number;
  startedAt: string;
  log: string;
  /** Set the first time cairn finds its process gone. */
  endedAt?: string;
  /** What the session cost, kept once it ended. */
  usd?: number;
  /** Where it runs: absent for a process cairn started detached itself; "orca" for one in an Orca terminal. */
  host?: 'orca';
  /** The Orca terminal it runs in. */
  terminal?: string;
}

export interface SessionAgent {
  description: string;
  model?: string;
  finished: boolean;
  activity?: string;
}

export interface SessionView {
  alive: boolean;
  /** Seconds since the transcript last changed; undefined with no transcript. */
  lastSeenSec?: number;
  /** The last tool call: `Bash npm test`, `Edit auth.ts`. */
  activity?: string;
  /** True when the last tool call has no result yet: a long test run is quiet but busy. */
  isBusy: boolean;
  agents: SessionAgent[];
  usd?: number;
}

const TAIL_BYTES = 64 * 1024;

/** The last `bytes` of a file as whole lines: the first, cut line is dropped. */
export function tailLines(file: string, bytes = TAIL_BYTES): string[] {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    return start > 0 ? lines.slice(1) : lines;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const parse = (line: string): Record<string, unknown> | undefined => {
  try {
    const v = JSON.parse(line) as unknown;
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

const base = (p: string) => p.split('/').filter(Boolean).at(-1) ?? p;

/** A tool call in a few words: its name, then the part of its input that says what it touches. */
export function toolPhrase(name: string, input: unknown): string {
  const i = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof i[k] === 'string' ? (i[k] as string) : undefined);
  const what = str('file_path') !== undefined ? base(str('file_path')!) : (str('command') ?? str('description') ?? str('pattern') ?? str('url') ?? '');
  const short = what.replace(/\s+/g, ' ').trim().slice(0, 40);
  return short === '' ? name : `${name} ${short}`;
}

/** From transcript lines: the last tool call, whether it still waits on its result, and the last cost reading. */
export function readLines(lines: readonly string[]): { activity?: string; isBusy: boolean; usd?: number } {
  let activity: string | undefined;
  let openId: string | undefined;
  let usd: number | undefined;
  for (const line of lines) {
    const o = parse(line);
    if (o === undefined) continue;
    if (o.type === 'cost-state' && typeof o.totalCostUSD === 'number') usd = o.totalCostUSD;
    const content = (o.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content as Record<string, unknown>[]) {
      if (o.type === 'assistant' && b.type === 'tool_use' && typeof b.name === 'string') {
        activity = toolPhrase(b.name, b.input);
        openId = typeof b.id === 'string' ? b.id : undefined;
      }
      if (o.type === 'user' && b.type === 'tool_result' && b.tool_use_id === openId) openId = undefined;
    }
  }
  return { ...(activity === undefined ? {} : { activity }), isBusy: openId !== undefined, ...(usd === undefined ? {} : { usd }) };
}

// Claude Code puts large request records between turns (200 KB is common): look further back until a tool call shows.
const TAILS = [TAIL_BYTES, 512 * 1024, 2 * 1024 * 1024];

/** `readLines` over the end of a transcript, reading further back while no tool call is in reach. */
function readTail(file: string): ReturnType<typeof readLines> {
  let read: ReturnType<typeof readLines> = { isBusy: false };
  for (const bytes of TAILS) {
    read = readLines(tailLines(file, bytes));
    if (read.activity !== undefined) break;
  }
  return read;
}

/** Claude Code's config folder: where it keeps every session's transcript. */
const configDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

/** The transcript Claude Code writes for a session id, in whichever project folder it chose; undefined when none yet. */
export function transcriptOf(sessionId: string): string | undefined {
  const root = join(configDir(), 'projects');
  let dirs: string[] = [];
  try {
    dirs = readdirSync(root);
  } catch {
    return undefined;
  }
  for (const d of dirs) {
    const f = join(root, d, `${sessionId}.jsonl`);
    if (existsSync(f)) return f;
  }
  return undefined;
}

/** True while the attempt's process runs. A pid another user owns (EPERM) was reused: not ours. */
export function isAlive(a: Pick<Attempt, 'pid'>): boolean {
  if (!Number.isInteger(a.pid) || a.pid <= 0) return false;
  try {
    process.kill(a.pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The subagents a session ran, each with its last tool call while it works. */
function agentsOf(transcript: string): SessionAgent[] {
  const dir = join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith('.meta.json')).sort();
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const meta = parse(readFileSync(join(dir, name), 'utf8'));
    if (meta === undefined) return [];
    const finished = meta.finished === true;
    // A finished agent's last call is history: only a working one's is read.
    const activity = finished ? undefined : readTail(join(dir, name.replace(/\.meta\.json$/, '.jsonl'))).activity;
    const description = typeof meta.description === 'string' ? meta.description : typeof meta.agentType === 'string' ? meta.agentType : 'agent';
    return [{ description, ...(typeof meta.model === 'string' ? { model: meta.model } : {}), finished, ...(activity === undefined ? {} : { activity }) }];
  });
}

/** Where a launched session stands, now. */
export function readSession(a: Attempt, nowMs = Date.now()): SessionView {
  const alive = isAlive(a);
  const transcript = transcriptOf(a.sessionId);
  if (transcript === undefined) return { alive, isBusy: false, agents: [] };
  let mtime: number | undefined;
  try {
    mtime = statSync(transcript).mtimeMs;
  } catch {
    // Gone between the look and the stat.
  }
  const read = readTail(transcript);
  return {
    alive,
    ...(mtime === undefined ? {} : { lastSeenSec: Math.max(0, Math.round((nowMs - mtime) / 1000)) }),
    ...(read.activity === undefined ? {} : { activity: read.activity }),
    isBusy: alive && read.isBusy,
    agents: agentsOf(transcript),
    ...(read.usd === undefined ? {} : { usd: read.usd }),
  };
}

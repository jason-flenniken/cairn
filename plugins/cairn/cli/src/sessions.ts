// What a plan's background `claude -p` session is doing, read from outside it: whether its process is alive, and
// from Claude Code's own transcript of it, its last tool call, its subagents and its cost. The transcript format is
// Claude Code's, not cairn's: everything here reads it leniently, and a missing or odd file only means less detail.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { briefOf, HANDBACK, toolCall } from '../../hooks/mod/call.ts';
import { estimateUsd, type PriceUsage } from '../../hooks/mod/prices.ts';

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
  /** The last tool call, worded as on the pane's cards: `Bash npm test`, `Edit src/auth.ts`. */
  activity?: string;
  /** True when the last tool call has no result yet: a long test run is quiet but busy. */
  isBusy: boolean;
  agents: SessionAgent[];
  usd?: number;
}

/** A subagent read from its whole transcript, in the shape of the pane's agent card (`AgentCard` in types/index.d.ts). */
export interface AgentDetail {
  agentId: string;
  /** Its place in the order they started, from 1. */
  number: number;
  title: string;
  type: string;
  model: string;
  startedAt: number;
  steps: number;
  /** The tool call under way; the last one that ended. */
  call?: string;
  lastCall?: string;
  status: 'working' | 'done' | 'failed';
  brief?: string;
  endedAt?: number;
  durationMs?: number;
  tokens?: number;
  tokensLive?: number;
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

/** A tool call for a session's own log and terminal: its name, then the part of its input that says what it touches. The pane words it with `toolCall`, which never shows a command's arguments. */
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
        activity = toolCall({ ...(b.input as Record<string, unknown> | null), tool: b.name });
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
  const transcript = transcriptOf(a.sessionId);
  return { ...readHead(a, nowMs, transcript), agents: transcript === undefined ? [] : agentsOf(transcript) };
}

/** The session itself, without its subagents. */
export function readHead(a: Pick<Attempt, 'sessionId' | 'pid'>, nowMs = Date.now(), transcript = transcriptOf(a.sessionId), alive = isAlive(a)): Omit<SessionView, 'agents'> {
  if (transcript === undefined) return { alive, isBusy: false };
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
    ...(read.usd === undefined ? {} : { usd: read.usd }),
  };
}

/** What one subagent's transcript says: when it was asked, its calls, its brief, and what it used. */
export function readAgentLines(lines: readonly string[]): Pick<AgentDetail, 'steps' | 'call' | 'lastCall' | 'brief' | 'usd'> & { startedAt?: number; lastAt?: number; model?: string; tokens?: number } {
  let startedAt: number | undefined;
  let lastAt: number | undefined;
  let model: string | undefined;
  let brief: string | undefined;
  let lastCall: string | undefined;
  let steps = 0;
  const open = new Map<string, string>();
  const handbacks = new Set<string>();
  let messageId: unknown;
  const usage = new Map<string, { model: string; usage: PriceUsage }>();
  for (const line of lines) {
    // Most of a transcript is request records: only the turns are worth parsing.
    if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) continue;
    const o = parse(line);
    if (o === undefined || (o.type !== 'assistant' && o.type !== 'user')) continue;
    const at = Date.parse(String(o.timestamp));
    if (!Number.isNaN(at)) lastAt = at;
    const m = (o.message ?? {}) as { id?: unknown; model?: unknown; usage?: unknown; content?: unknown };
    const blocks = (Array.isArray(m.content) ? m.content : typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : []) as Record<string, unknown>[];
    if (o.type === 'user') {
      for (const b of blocks) {
        if (b.type === 'text' && typeof b.text === 'string') {
          // The first prompt starts it: the lines before carry what it was handed, with older times.
          if (startedAt === undefined && !Number.isNaN(at)) startedAt = at;
          brief ??= briefOf(b.text);
        }
        if (b.type !== 'tool_result') continue;
        const id = String(b.tool_use_id);
        if (handbacks.has(id)) continue;
        steps++;
        lastCall = open.get(id) ?? lastCall;
        open.delete(id);
      }
      continue;
    }
    // A new message means the calls before it are over, whatever became of their results.
    if (m.id !== messageId) open.clear();
    messageId = m.id;
    if (typeof m.model === 'string' && !m.model.startsWith('<')) model = m.model;
    // One message is written on several lines, each with its usage so far: the last one stands for it.
    if (typeof m.id === 'string' && typeof m.usage === 'object' && m.usage !== null) usage.set(m.id, { model: model ?? '', usage: m.usage as PriceUsage });
    for (const b of blocks) {
      if (b.type !== 'tool_use' || typeof b.name !== 'string') continue;
      if (b.name === HANDBACK) handbacks.add(String(b.id));
      else open.set(String(b.id), toolCall({ ...(b.input as Record<string, unknown> | null), tool: b.name }));
    }
  }
  const used = [...usage.values()];
  const costs = used.map((u) => estimateUsd(u.model, u.usage));
  const call = [...open.values()].at(-1);
  return {
    steps,
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(lastAt === undefined ? {} : { lastAt }),
    ...(model === undefined ? {} : { model }),
    ...(brief === undefined ? {} : { brief }),
    ...(call === undefined ? {} : { call }),
    ...(lastCall === undefined ? {} : { lastCall }),
    ...(used.length === 0 ? {} : { tokens: used.reduce((n, u) => n + (u.usage.input_tokens ?? 0) + (u.usage.output_tokens ?? 0), 0) }),
    // As on the pane's own cards: a model with no price shows tokens only.
    ...(costs.every((c) => c === undefined) ? {} : { usd: costs.reduce<number>((n, c) => n + (c ?? 0), 0) }),
  };
}

/**
 * Every subagent of a launched session in full, for the one plan the pane shows in full. It reads whole transcripts,
 * which `readSession` (every plan of a run, every few seconds) must not. `alive` defaults to the launch's pid; a session found
 * with no pid of its own (the web view's) passes what its transcript's age says.
 */
export function readAgents(a: Pick<Attempt, 'sessionId' | 'pid'>, alive = isAlive(a)): AgentDetail[] {
  const transcript = transcriptOf(a.sessionId);
  if (transcript === undefined) return [];
  const dir = join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith('.meta.json'));
  } catch {
    return [];
  }
  const found = names.flatMap((name): AgentDetail[] => {
    const stem = name.replace(/\.meta\.json$/, '');
    let meta: Record<string, unknown> | undefined;
    let lines: string[] = [];
    try {
      meta = parse(readFileSync(join(dir, name), 'utf8'));
      lines = readFileSync(join(dir, `${stem}.jsonl`), 'utf8').split('\n');
    } catch {
      // Being written, or gone: what could be read is what there is.
    }
    if (meta === undefined) return [];
    const { startedAt, lastAt, model, tokens, call, lastCall, ...rest } = readAgentLines(lines);
    // Not asked anything yet: there is no time to show it by.
    if (startedAt === undefined) return [];
    const type = typeof meta.agentType === 'string' ? meta.agentType : 'agent';
    const base = {
      agentId: stem.replace(/^agent-/, ''),
      number: 0,
      title: typeof meta.description === 'string' ? meta.description : type,
      type,
      model: model ?? (typeof meta.model === 'string' ? meta.model : ''),
      startedAt,
      ...rest,
    };
    if (meta.finished !== true && alive) return [{ ...base, status: 'working', ...(call === undefined ? {} : { call }), ...(lastCall === undefined ? {} : { lastCall }), ...(tokens === undefined ? {} : { tokensLive: tokens }) }];
    const endedAt = lastAt ?? startedAt;
    const last = call ?? lastCall;
    // Cut off with its session: it did not finish.
    return [{ ...base, status: meta.finished === true ? 'done' : 'failed', endedAt, durationMs: Math.max(0, endedAt - startedAt), ...(last === undefined ? {} : { lastCall: last }), ...(tokens === undefined ? {} : { tokens }) }];
  });
  return found.sort((x, y) => x.startedAt - y.startedAt || x.agentId.localeCompare(y.agentId)).map((x, i) => ({ ...x, number: i + 1 }));
}

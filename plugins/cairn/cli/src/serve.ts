// SPIKE (docs/plans/2026-12-17-web-view-design.md): the pane's plan view as a local web page, for sessions held in a
// chat client with no cairn mod. Read-only, 127.0.0.1 only, one server for the whole machine. Not wired into `cairn` yet:
// `node plugins/cairn/cli/src/serve.ts [--port N] [--repo <path>]…` adds the repo it runs in (and each --repo) to the
// machine's list, then starts the server, or, when one already runs, leaves it to pick the new repos up.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { cmdStatus } from './commands/status.ts';
import { listRecords } from './commands/records.ts';
import { context } from './locate.ts';
import { isAlive, readAgents, readHead, tailLines, type AgentDetail } from './sessions.ts';
import { esc } from './visual-page.ts';
import {
  fmtDuration, handsOffLines, isActive, isAsking, lateTail, list, phasesOf, prRange, prText, stageDoing, stageElapsed, stageOf, stageTime, taskSteps,
  tasksOf, waitingOn, type Row, type Task, type Times,
} from '../../hooks/mod/plan-text.ts';

/** A status row as `status --all --json` gives it, with the fields the page reads beyond plan-text's `Row`. */
type PlanRow = Row & {
  state: Row['state'] & { drift?: unknown };
  worktree?: string;
  dir?: string;
  epic?: string;
  levelLabel?: string;
  linearDue?: number;
  needsUser?: boolean;
  next?: { text?: string };
};
type View = Times & { plans: PlanRow[]; modActive?: boolean };

const POLL_MS = 2_000;
/** A transcript written to within this long is a session still at work: a session found by its folder has no pid to ask. */
const LIVE_MS = 120_000;
/** Read status again at least this often, for what no state file shows (a pull request merged on GitHub). */
const STALE_MS = 30_000;

// ---- the machine's repos -------------------------------------------------------------------------------------------

/** cairn's per-user folder: the list of repos and the running server's port. `CAIRN_HOME` moves it (tests). */
const home = () => process.env.CAIRN_HOME || join(homedir(), '.cairn');
const reposFile = () => join(home(), 'web', 'repos.json');
const runFile = () => join(home(), 'web', 'serve.json');

/** One repo the server shows: its main worktree, the short name its URLs use, and its last status read. */
type Repo = { id: string; root: string; cached?: { view: View; at: number }; error?: string };

function listed(): string[] {
  try {
    const j = JSON.parse(readFileSync(reposFile(), 'utf8')) as { repos?: unknown };
    return Array.isArray(j.repos) ? j.repos.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Adds a repo's main worktree to the list; a path outside git is skipped and said so. */
function register(path: string): string | undefined {
  let root: string;
  try {
    root = context(resolve(path)).mainRoot;
  } catch {
    process.stderr.write(`cairn web view: ${path} is not inside a git repository; skipped\n`);
    return undefined;
  }
  const repos = listed();
  if (!repos.includes(root)) {
    mkdirSync(join(home(), 'web'), { recursive: true });
    writeFileSync(reposFile(), JSON.stringify({ repos: [...repos, root] }, null, 2) + '\n');
  }
  return root;
}

const repos = new Map<string, Repo>();

/** The repos as the list has them now, each under a name from its folder (`-2` on a clash), in the list's order. */
function syncRepos(): Repo[] {
  const roots = listed();
  const byRoot = new Map([...repos.values()].map((r) => [r.root, r]));
  repos.clear();
  for (const root of roots) {
    const base = basename(root).toLowerCase().replace(/[^a-z0-9._-]/g, '-') || 'repo';
    let id = base;
    for (let n = 2; repos.has(id); n++) id = `${base}-${n}`;
    repos.set(id, { ...(byRoot.get(root) ?? { root }), id, root });
  }
  return [...repos.values()];
}

// ---- reading -------------------------------------------------------------------------------------------------------

function readView(repo: Repo): View {
  const now = Date.now();
  if (repo.cached !== undefined && now - repo.cached.at < STALE_MS) return repo.cached.view;
  try {
    const r = cmdStatus(context(repo.root), { all: true, json: true });
    const data = (r.data ?? {}) as { plans?: PlanRow[]; history?: Times['history']; modActive?: boolean };
    const view: View = { plans: data.plans ?? [], history: data.history, modActive: data.modActive, readAt: now };
    repo.cached = { view, at: now };
    delete repo.error;
    return view;
  } catch (e) {
    // A repo moved or deleted since it was listed: shown with the reason, and tried again later.
    repo.error = e instanceof Error ? e.message : String(e);
    const view: View = { plans: [], readAt: now };
    repo.cached = { view, at: now };
    return view;
  }
}

const projectsDir = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
/** Claude Code's folder for a working directory: every character not a letter or digit becomes a dash. */
const folderOf = (dir: string) => dir.replace(/[^A-Za-z0-9]/g, '-');

type Found = { file: string; sessionId: string; mtime: number };

function transcriptsIn(dir: string): Found[] {
  const at = join(projectsDir(), folderOf(dir));
  let names: string[] = [];
  try {
    names = readdirSync(at).filter((n) => n.endsWith('.jsonl'));
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    try {
      return [{ file: join(at, n), sessionId: n.replace(/\.jsonl$/, ''), mtime: statSync(join(at, n)).mtimeMs }];
    } catch {
      return [];
    }
  });
}

/**
 * The session working on a plan, found with no ledger and no pid: the newest transcript started in the plan's worktree,
 * else the newest one at the repo root whose recent lines name the plan (an orchestrator stays at the root and `cd`s in).
 */
function planSession(repo: Repo, row: PlanRow): Found | undefined {
  const wt = row.worktree;
  if (wt === undefined) return undefined;
  const inWorktree = transcriptsIn(wt).sort((a, b) => b.mtime - a.mtime)[0];
  if (inWorktree !== undefined) return inWorktree;
  // Naming the slug is not enough (any session that looked at the plan does); running cairn inside its worktree is.
  const drives = (l: string) => l.includes(`cd ${wt}`) && /&&\s*cairn\b/.test(l);
  const atRoot = transcriptsIn(repo.root).sort((a, b) => b.mtime - a.mtime).slice(0, 8);
  return atRoot.find((f) => tailLines(f.file, 32 * 1024).some(drives));
}

type SessionNow = { sessionId: string; alive: boolean; lastSeenSec?: number; activity?: string; isBusy: boolean; usd?: number; agents: AgentDetail[] };

function sessionNow(repo: Repo, row: PlanRow, now: number): SessionNow | undefined {
  const f = planSession(repo, row);
  if (f === undefined) return undefined;
  const alive = now - f.mtime < LIVE_MS;
  const head = readHead({ sessionId: f.sessionId, pid: 0 }, now, f.file, alive);
  return { sessionId: f.sessionId, ...head, agents: readAgents({ sessionId: f.sessionId, pid: 0 }, alive) };
}

/** What changes the page: each plan's state file, and the transcripts of the plans' sessions. Read from the cached rows: only stats. */
function signature(repo: Repo, view: View): string {
  const parts: string[] = [repo.root];
  for (const r of view.plans) {
    if (r.dir !== undefined) parts.push(`${r.dir}:${mtimeOf(join(r.dir, 'state.json'))}`);
    const f = isActive(r) ? planSession(repo, r) : undefined;
    if (f !== undefined) parts.push(`${f.file}:${f.mtime}`, ...subagentStamps(f.file));
  }
  return parts.join('|');
}

/**
 * Each subagent's transcript and when it last changed. A working agent writes only its own file while the main session
 * waits on it, so without these its card would hold still until the main transcript moved.
 */
function subagentStamps(transcript: string): string[] {
  const dir = join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.jsonl') || n.endsWith('.meta.json'));
  } catch {
    return [];
  }
  return names.map((n) => `${n}:${mtimeOf(join(dir, n))}`);
}

function mtimeOf(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

// ---- drawing -------------------------------------------------------------------------------------------------------

const STAGE_HUE: Record<string, string> = {
  discover: '#0ea5b7', repro: '#dc2626', prd: '#c026d3', plan: '#2563eb', execute: '#ca8a04', verify: '#16a34a',
  review: '#a855f7', ship: '#0891b2', learn: '#4f46e5', closed: '#6b7280',
};
const hue = (r: PlanRow) => STAGE_HUE[r.state.stage ?? ''] ?? '#6b7280';
const safeUrl = (u: string) => (/^https:\/\/[^\s"'<>]+$/.test(u) ? u : undefined);
const money = (usd?: number) => (typeof usd === 'number' ? `$${usd.toFixed(2)}` : '');
const tokens = (n?: number) => (typeof n !== 'number' ? '' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M tok` : n >= 1e3 ? `${Math.round(n / 1e3)}k tok` : `${n} tok`);

/** A line that may end in a pull request link: the URL becomes a link only when it is a plain https one. */
function lineWithLink(text: string): string {
  const m = /^(.*?: )(https:\/\/\S+)$/.exec(text);
  const url = m === null ? undefined : safeUrl(m[2] as string);
  return m === null || url === undefined ? esc(text) : `${esc(m[1] as string)}<a href="${esc(url)}">${esc(url)}</a>`;
}

/**
 * A time that goes on counting in the browser between reads, as the pane's clocks do every second: the page's script
 * redraws each `.tick` from its `data-start` (epoch ms). `isCoarse` shows whole minutes, as the stage time does.
 */
function clock(startMs: number, nowMs: number, isCoarse = false): string {
  return `<span class="tick" data-start="${Math.round(startMs)}"${isCoarse ? ' data-coarse="1"' : ''}>${esc(fmtDuration(nowMs - startMs, isCoarse))}</span>`;
}

/** `/r/<repo>/plan/<slug>`: a plan's page. */
const planHref = (repo: Repo, slug?: string) => `/r/${encodeURIComponent(repo.id)}/plan/${encodeURIComponent(slug ?? '')}`;

function planHeader(r: PlanRow, times: Times, now: number, link?: string): string {
  const s = r.state;
  const tasks = tasksOf(s);
  const done = tasks.filter((t) => t.status === 'done').length;
  const title = `${r.epic ? `${r.epic} ` : ''}${s.title ?? s.slug}`;
  const stage = `${stageOf(s, prText(r))}${lateTail(r, 0)}${r.levelLabel ? ` · ${r.levelLabel}` : ''}`;
  const range = prRange(r, times, now);
  // A paused plan's stage time holds still, so only a running one counts on in the browser.
  const inStage = stageElapsed(r, times, now);
  const stageClock = inStage === undefined ? undefined : s.paused ? esc(stageTime(r, times, now) ?? '') : `${clock(now - inStage, now, true)} ${esc(stageDoing(r))}`;
  const time = [stageClock, range !== undefined && esc(`PR in roughly ${range}`)].filter(Boolean).join(' · ');
  const steps = taskSteps(tasks);
  const wants = r.ready != null ? 'Waiting on you' : isAsking(r) ? 'Asking in its session' : undefined;
  const pct = tasks.length === 0 ? 0 : Math.round((done / tasks.length) * 100);
  return `<header class="plan" style="--hue:${hue(r)}">
  <h2>${link !== undefined ? `<a href="${esc(link)}">${esc(title)}</a>` : esc(title)}</h2>
  <div class="stage"><span class="dot"></span>${esc(stage)}</div>
  ${handsOffLines(r).map((l) => `<div class="handsoff">${lineWithLink(l)}</div>`).join('')}
  ${s.paused ? `<div class="warn">Paused since ${esc((s.paused?.at ?? '?').slice(0, 10))}</div>` : ''}
  ${wants ? `<div class="wants">${esc(wants)}</div>` : ''}
  ${tasks.length > 0 ? `<div class="bar"><div style="width:${pct}%"></div></div><div class="meta">${done} of ${tasks.length} tasks merged${steps ? ` · ${esc(steps)}` : ''}</div>` : ''}
  ${time ? `<div class="meta">${time}</div>` : ''}
  ${r.next?.text && r.state.stage !== 'closed' ? `<div class="meta next">Next: ${esc(r.next.text)}</div>` : ''}
</header>`;
}

function page(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body><nav><a href="/">All plans</a><span id="live" title="updates live">●</span></nav>
<main id="main">${body}</main><script>${LIVE_JS}</script></body></html>`;
}

/** Every repo on the machine: what waits on the person first, wherever it is, then each repo's active plans. */
function overview(): string {
  const now = Date.now();
  const all = syncRepos().map((repo) => ({ repo, view: readView(repo) }));
  const waiting = all.flatMap(({ repo, view }) => waitingOn(view.plans, undefined).map((r) => ({ repo, r })));
  const active = all.reduce((n, { view }) => n + view.plans.filter(isActive).length, 0);
  const repoBlock = ({ repo, view }: { repo: Repo; view: View }) => {
    const live = view.plans.filter(isActive);
    const closed = view.plans.filter((r) => !isActive(r));
    return `<section class="repo"><h2 class="reponame">${esc(repo.id)} <span class="meta">${esc(repo.root)} · <a href="/r/${encodeURIComponent(repo.id)}/records">records</a></span></h2>
${repo.error !== undefined ? `<p class="warn">${esc(repo.error)}</p>` : ''}
${live.map((r) => `<article class="card">${planHeader(r, view, now, planHref(repo, r.state.slug))}</article>`).join('') || '<p class="meta">No active plans.</p>'}
${closed.length > 0 ? `<details><summary>${closed.length} closed</summary>${closed.map((r) => `<div class="closed"><a href="${esc(planHref(repo, r.state.slug))}">${esc(r.state.title ?? r.state.slug ?? '')}</a> <span class="meta">${esc(prText(r) ?? '')}</span></div>`).join('')}</details>` : ''}</section>`;
  };
  // Repos with work going on first; the list's order otherwise.
  const ordered = [...all].sort((a, b) => Number(b.view.plans.some(isActive)) - Number(a.view.plans.some(isActive)));
  return `${waiting.length > 0 ? `<section class="waiting"><h3>Waiting on you</h3>${waiting.map(({ repo, r }) => `<div><span class="meta">${esc(repo.id)}</span> <a href="${esc(planHref(repo, r.state.slug))}">${esc(r.state.title ?? r.state.slug ?? '')}</a> · ${esc(r.ready != null ? 'document ready to approve' : 'asking in its session')}</div>`).join('')}</section>` : ''}
<h1>${active} active plan${active === 1 ? '' : 's'} in ${all.length} repo${all.length === 1 ? '' : 's'}</h1>
${all.length === 0 ? '<p class="meta">No repos yet. Run the server once from inside a repo, or pass --repo.</p>' : ordered.map(repoBlock).join('')}`;
}

const TASK_CLASS: Record<string, string> = { done: 'done', in_progress: 'running' };

function taskRow(t: Task, agents: AgentDetail[]): string {
  const own = agents.filter((a) => a.brief !== undefined && a.brief.startsWith(`${t.id ?? '?'}-`));
  const where = t.status === 'done' ? 'merged' : t.substep ?? (t.status === 'in_progress' ? 'started' : 'not started');
  return `<li class="task ${TASK_CLASS[t.status ?? ''] ?? 'todo'}"><span class="tname">${esc(t.name ?? t.id ?? '?')}</span>
  <span class="meta">${esc(where)}${t.fixRound ? ` · fix round ${t.fixRound}` : ''}${t.complexity ? ` · ${esc(t.complexity)}` : ''}</span>
  ${own.filter((a) => a.status === 'working').map((a) => agentCard(a)).join('')}</li>`;
}

function agentCard(a: AgentDetail): string {
  const call = a.call ?? a.lastCall;
  const took = a.durationMs !== undefined ? esc(fmtDuration(a.durationMs)) : clock(a.startedAt, Date.now());
  return `<div class="agent ${a.status}"><div><b>#${a.number} ${esc(a.title)}</b> <span class="meta">${esc(a.type)}${a.model ? ` · ${esc(a.model)}` : ''}</span></div>
  ${call ? `<div class="call">${a.status === 'working' ? '▸ ' : ''}${esc(call)}</div>` : ''}
  <div class="meta">${esc(a.status)} · ${took} · ${a.steps} steps${tokens(a.tokens ?? a.tokensLive) ? ` · ${tokens(a.tokens ?? a.tokensLive)}` : ''}${money(a.usd) ? ` · ${money(a.usd)}` : ''}</div></div>`;
}

function planPage(repo: Repo, slug: string): string | undefined {
  const v = readView(repo);
  const r = v.plans.find((p) => p.state.slug === slug);
  if (r === undefined) return undefined;
  const now = Date.now();
  const session = isActive(r) ? sessionNow(repo, r, now) : undefined;
  const agents = session?.agents ?? [];
  const phases = phasesOf(r.state);
  const drift = list<{ path?: string; acked?: unknown }>(r.state.drift).filter((d) => !d.acked);
  const working = agents.filter((a) => a.status === 'working');
  const loose = working.filter((a) => !tasksOf(r.state).some((t) => a.brief?.startsWith(`${t.id ?? '?'}-`)));
  const ended = agents.filter((a) => a.status !== 'working').slice(-12).reverse();
  return `<p class="meta crumb">${esc(repo.id)}</p>${planHeader(r, v, now)}
${session === undefined ? (isActive(r) ? '<p class="meta">No session found for this plan on this machine.</p>' : '') : `<section class="session ${session.alive ? 'alive' : 'idle'}">
  <h3>Session <span class="meta">${session.alive ? (session.isBusy ? 'working' : 'live') : `idle${session.lastSeenSec !== undefined ? ` · last seen ${clock(now - session.lastSeenSec * 1000, now, true)} ago` : ''}`}${money(session.usd) ? ` · ${money(session.usd)}` : ''}</span></h3>
  ${session.activity ? `<div class="call">${session.isBusy ? '▸ ' : ''}${esc(session.activity)}</div>` : ''}
  ${loose.map(agentCard).join('')}
</section>`}
${phases.map((p) => `<section><h3>${esc(p.name ?? 'Phase')} <span class="meta">${esc(p.status ?? '')}</span></h3><ul>${list<Task>(p.tasks).map((t) => taskRow(t, agents)).join('')}</ul></section>`).join('')}
${r.linearDue ? `<p class="meta">↑ ${r.linearDue} Linear update${r.linearDue === 1 ? '' : 's'} waiting to be sent</p>` : ''}
${drift.length > 0 ? `<section><h3 class="warn">${drift.length} out-of-scope edit${drift.length === 1 ? '' : 's'}</h3><ul>${drift.slice(0, 20).map((d) => `<li class="meta">${esc(d.path ?? '?')}</li>`).join('')}</ul></section>` : ''}
${ended.length > 0 ? `<details><summary>${ended.length} finished agent${ended.length === 1 ? '' : 's'}</summary>${ended.map(agentCard).join('')}</details>` : ''}`;
}

function recordsPage(repo: Repo): string {
  const recs = listRecords(context(repo.root));
  return `<p class="meta crumb">${esc(repo.id)}</p><h1>Records</h1>${recs.map((r) => `<div class="closed"><b>${esc(r.title || r.slug)}</b> <span class="meta">${esc(r.date)}</span>${r.why ? `<div class="meta">${esc(r.why)}</div>` : ''}</div>`).join('')}`;
}

// ---- serving -------------------------------------------------------------------------------------------------------

const clients = new Set<ServerResponse>();
const isLocalHost = (h: string | undefined) => h !== undefined && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h);
const HTML = 'text/html; charset=utf-8';

function send(res: ServerResponse, code: number, type: string, body: string): void {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'" });
  res.end(body);
}

/** The repo a `/r/<id>/…` path names, as the list has it now. */
function repoOf(id: string): Repo | undefined {
  syncRepos();
  return repos.get(id);
}

function handle(req: IncomingMessage, res: ServerResponse): void {
  // A page another site loads through a rebound name carries that name as its Host: only our own names are answered.
  if (!isLocalHost(req.headers.host)) return send(res, 403, 'text/plain', 'localhost only');
  if (req.method !== 'GET') return send(res, 405, 'text/plain', 'read-only');
  let path: string;
  try {
    path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
  } catch {
    return send(res, 400, 'text/plain', 'bad path');
  }
  try {
    if (path === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': hello\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (path === '/') return send(res, 200, HTML, page('cairn', overview()));
    if (path === '/api/status.json') {
      return send(res, 200, 'application/json', JSON.stringify({ repos: syncRepos().map((r) => ({ id: r.id, root: r.root, ...(r.error ? { error: r.error } : {}), ...readView(r) })) }));
    }
    const m = /^(\/api)?\/r\/([^/]+)\/(records|plan\/([^/]+?)(\.json)?)$/.exec(path);
    const repo = m === null ? undefined : repoOf(m[2] as string);
    if (m === null || repo === undefined) return send(res, 404, 'text/plain', 'not found');
    const [, api, , what, slug] = m;
    if (what === 'records' && api === undefined) return send(res, 200, HTML, page(`cairn · ${repo.id} records`, recordsPage(repo)));
    if (slug === undefined) return send(res, 404, 'text/plain', 'not found');
    if (api !== undefined) {
      const row = readView(repo).plans.find((p) => p.state.slug === slug);
      return row === undefined ? send(res, 404, 'application/json', '{}') : send(res, 200, 'application/json', JSON.stringify({ repo: repo.id, row, session: sessionNow(repo, row, Date.now()) ?? null }));
    }
    const body = planPage(repo, slug);
    return body === undefined ? send(res, 404, 'text/plain', 'no such plan') : send(res, 200, HTML, page(`cairn · ${slug}`, body));
  } catch (e) {
    send(res, 500, 'text/plain', e instanceof Error ? e.message : String(e));
  }
}

function already(): number | undefined {
  if (!existsSync(runFile())) return undefined;
  try {
    const j = JSON.parse(readFileSync(runFile(), 'utf8')) as { port?: number; pid?: number };
    return typeof j.port === 'number' && typeof j.pid === 'number' && isAlive({ pid: j.pid }) ? j.port : undefined;
  } catch {
    return undefined;
  }
}

/** Every 2 s: re-read the repo list, stat each repo's plans and sessions, and tell the open pages when anything moved. */
function watch(): void {
  const last = new Map<string, string>();
  const tick = () => {
    let moved = false;
    const seen = new Set<string>();
    for (const repo of syncRepos()) {
      seen.add(repo.root);
      try {
        // Stat first, as the pane does; the status read (most of a second) runs only when something changed, or when stale.
        let sig = signature(repo, readView(repo));
        if (last.get(repo.root) === sig) continue;
        if (last.has(repo.root)) {
          delete repo.cached;
          sig = signature(repo, readView(repo));
        }
        last.set(repo.root, sig);
        moved = true;
      } catch {
        // A plan mid-write reads as odd once; the next tick reads it whole.
      }
    }
    for (const root of [...last.keys()]) if (!seen.has(root)) (last.delete(root), (moved = true));
    if (moved) for (const c of clients) c.write('event: change\ndata: {}\n\n');
  };
  tick();
  setInterval(tick, POLL_MS).unref();
}

function start(port: number, triesLeft: number): void {
  const server = createServer(handle);
  server.once('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE' && triesLeft > 0) return start(port + 1, triesLeft - 1);
    process.stderr.write(`cairn web view: ${e.message}\n`);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    mkdirSync(join(home(), 'web'), { recursive: true });
    writeFileSync(runFile(), JSON.stringify({ port, pid: process.pid, startedAt: new Date().toISOString() }) + '\n');
    process.stdout.write(`cairn web view: http://localhost:${port}/ (${listed().length} repo${listed().length === 1 ? '' : 's'})\n`);
    watch();
  });
  const stop = () => {
    try {
      if (already() === port) rmSync(runFile());
    } catch {
      // Gone already.
    }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

const argv = process.argv.slice(2);
const flag = (name: string) => argv.flatMap((a, i) => (a === name && argv[i + 1] !== undefined ? [argv[i + 1] as string] : []));
// The repo it is run from joins the list (when it is one), and so does every --repo.
const before = new Set(listed());
const added = [process.cwd(), ...flag('--repo')].flatMap((p, i) => {
  if (i === 0) {
    try {
      context(p);
    } catch {
      return []; // Run from outside any repo: nothing to add, and nothing to say.
    }
  }
  const root = register(p);
  return root === undefined || before.has(root) ? [] : [root];
});
const running = already();
if (running !== undefined) {
  process.stdout.write(`cairn web view already running: http://localhost:${running}/${added.length > 0 ? ` (now showing ${added.join(', ')} too)` : ''}\n`);
} else {
  const port = Number(flag('--port')[0] ?? 4747);
  start(Number.isInteger(port) && port > 0 ? port : 4747, 10);
}

// ---- page assets ---------------------------------------------------------------------------------------------------

const CSS = `
:root{color-scheme:light dark;--bg:#fafafa;--fg:#18181b;--dim:#71717a;--card:#fff;--line:#e4e4e7}
@media (prefers-color-scheme:dark){:root{--bg:#0b0b0e;--fg:#e4e4e7;--dim:#a1a1aa;--card:#16161a;--line:#27272a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 ui-sans-serif,system-ui,-apple-system,sans-serif}
nav{display:flex;gap:18px;padding:12px 24px;border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--bg)}
nav a{color:var(--fg);text-decoration:none;font-weight:600}#live{margin-left:auto;color:var(--dim);font-size:12px}#live.on{color:#16a34a}
main{max-width:920px;margin:0 auto;padding:20px 24px 60px}h1{font-size:20px;margin:8px 0 16px}h2{font-size:18px;margin:0}h3{font-size:15px;margin:18px 0 8px}
a{color:inherit}.meta{color:var(--dim);font-size:13px}.warn{color:#d97706}.wants{color:#c026d3;font-weight:600;margin-top:4px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:0 0 12px}
.plan{border-left:4px solid var(--hue);padding-left:12px}.stage{color:var(--hue);font-weight:600;margin:2px 0}.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--hue);margin-right:6px}
.handsoff{color:var(--hue);font-size:13px}.bar{height:8px;background:var(--line);border-radius:4px;overflow:hidden;margin:8px 0 4px;max-width:420px}.bar div{height:100%;background:var(--hue)}
.next{margin-top:4px}ul{list-style:none;padding:0;margin:0}.task{padding:8px 10px;border:1px solid var(--line);border-radius:8px;margin-bottom:6px;background:var(--card)}
.task.done .tname{color:var(--dim);text-decoration:line-through}.task.running{border-color:#ca8a04}.tname{font-weight:600;margin-right:8px}
.agent{border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin:6px 0;background:var(--card)}.agent.working{border-color:#16a34a}.agent.failed{border-color:#dc2626}
.call{font:13px ui-monospace,SFMono-Regular,Menlo,monospace;margin:2px 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.session{border:1px solid var(--line);border-radius:10px;padding:4px 14px 10px;margin:14px 0}.session.alive{border-color:#16a34a}
.waiting{border:1px solid #c026d3;border-radius:10px;padding:4px 14px 10px;margin-bottom:16px}.closed{padding:6px 0;border-bottom:1px solid var(--line)}
details{margin-top:16px}summary{cursor:pointer;color:var(--dim)}
.repo{margin:0 0 32px}.reponame{font-size:16px;margin:24px 0 10px;padding-bottom:6px;border-bottom:1px solid var(--line)}.reponame .meta{font-weight:400}.crumb{margin:0 0 6px}`;

// The page is whole without this. It swaps in a fresh copy of itself when the server says something changed (a change
// that lands during a swap is fetched right after, never dropped), and counts each `.tick` on every second in between,
// worded as fmtDuration words it.
const LIVE_JS = `(()=>{const dot=document.getElementById('live');let busy=false,again=false;
const fmt=(ms,coarse)=>{const t=Math.max(0,Math.round(ms/1000)),h=Math.floor(t/3600),m=Math.floor(t%3600/60);
if(h>0)return h+'h '+String(m).padStart(2,'0')+'m';if(coarse)return Math.max(1,Math.round(t/60))+'m';return m>0?m+'m '+(t%60)+'s':t+'s'};
const tick=()=>{const now=Date.now();for(const e of document.querySelectorAll('.tick')){const s=Number(e.dataset.start);
if(Number.isFinite(s))e.textContent=fmt(now-s,e.dataset.coarse==='1')}};setInterval(tick,1000);
const swap=async()=>{if(busy){again=true;return}busy=true;try{const r=await fetch(location.href,{cache:'no-store'});
const d=new DOMParser().parseFromString(await r.text(),'text/html');const m=d.getElementById('main');
if(m){const open=[...document.querySelectorAll('details')].map(x=>x.open);document.getElementById('main').replaceWith(m);
document.querySelectorAll('details').forEach((x,i)=>{if(open[i])x.open=true});tick()}}catch{}finally{busy=false;if(again){again=false;swap()}}};
const es=new EventSource('/events');es.onopen=()=>dot.classList.add('on');es.onerror=()=>dot.classList.remove('on');
es.addEventListener('change',swap);})();`;

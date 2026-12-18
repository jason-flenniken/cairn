// `cairn serve`: the web view (docs/plans/2026-12-17-web-view-design.md). One read-only server for the whole machine,
// on 127.0.0.1 only, showing every repo in `~/.cairn/web/repos.json`. Started by hand; it runs until stopped or reboot.
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import type { Opts, Result } from '../shared.ts';
import { CliError } from '../util.ts';
import { overview, page, planPage, recordsPage } from '../web-page.ts';
import { addRepo, listedRepos, logFile, readView, repoById, runFile, runningServer, sessionNotes, sessionNow, signature, syncRepos } from '../web.ts';

export const DEFAULT_PORT = 4747;
const POLL_MS = 2_000;
const HTML = 'text/html; charset=utf-8';
/** How many ports above the asked one to try when it is taken. */
const PORT_TRIES = 10;

const url = (port: number) => `http://localhost:${port}/`;
const isLocalHost = (h: string | undefined) => h !== undefined && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h);

function send(res: ServerResponse, code: number, type: string, body: string): void {
  res.writeHead(code, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
  });
  res.end(body);
}

/** One request. Exported for the tests; the server is `startServer`. */
export function handle(req: IncomingMessage, res: ServerResponse, clients: Set<ServerResponse>): void {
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
    const repo = m === null ? undefined : repoById(m[2] as string);
    if (m === null || repo === undefined) return send(res, 404, 'text/plain', 'not found');
    const [, api, , what, slug, ext] = m;
    if (what === 'records' && api === undefined) return send(res, 200, HTML, page(`cairn · ${repo.id} records`, recordsPage(repo)));
    if (slug === undefined || (api !== undefined) !== (ext !== undefined)) return send(res, 404, 'text/plain', 'not found');
    if (api !== undefined) {
      const row = readView(repo).plans.find((p) => p.state.slug === slug);
      return row === undefined ? send(res, 404, 'application/json', '{}') : send(res, 200, 'application/json', JSON.stringify({ repo: repo.id, row, session: sessionNow(repo, row) ?? null }));
    }
    const body = planPage(repo, slug);
    return body === undefined ? send(res, 404, 'text/plain', 'no such plan') : send(res, 200, HTML, page(`cairn · ${slug}`, body));
  } catch (e) {
    send(res, 500, 'text/plain', e instanceof Error ? e.message : String(e));
  }
}

/** Every 2 s: re-read the repo list, stat each repo's plans and sessions, and tell the open pages when anything moved. */
function watch(clients: Set<ServerResponse>): NodeJS.Timeout {
  const last = new Map<string, string>();
  const tick = () => {
    const now = Date.now();
    const notes = sessionNotes(now);
    let moved = false;
    const seen = new Set<string>();
    for (const repo of syncRepos()) {
      seen.add(repo.root);
      try {
        // Stat first, as the pane does: the status read (most of a second) runs only when something changed, or when stale.
        let sig = signature(repo, readView(repo, now), notes, now);
        if (last.get(repo.root) === sig) continue;
        if (last.has(repo.root)) {
          delete repo.cached;
          sig = signature(repo, readView(repo, now), notes, now);
        }
        last.set(repo.root, sig);
        moved = true;
      } catch {
        // A plan mid-write reads as odd once; the next tick reads it whole.
      }
    }
    for (const root of [...last.keys()]) {
      if (!seen.has(root)) {
        last.delete(root);
        moved = true;
      }
    }
    if (moved) for (const c of clients) c.write('event: change\ndata: {}\n\n');
  };
  tick();
  return setInterval(tick, POLL_MS);
}

/**
 * Serves the web view in this process: on `port` or the next free one above it (port 0 picks any, for tests). Writes the
 * run file the other commands read, and removes it again on close or SIGINT/SIGTERM.
 */
export function startServer(port: number, writeRun = true): Promise<{ port: number; close: () => Promise<void> }> {
  sessionNotes(Date.now(), true);
  const clients = new Set<ServerResponse>();
  return new Promise((resolveStart, reject) => {
    const attempt = (p: number, triesLeft: number) => {
      const server: Server = createServer((req, res) => handle(req, res, clients));
      server.once('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'EADDRINUSE' && triesLeft > 0 && p !== 0) attempt(p + 1, triesLeft - 1);
        else reject(e);
      });
      server.listen(p, '127.0.0.1', () => {
        const address = server.address();
        const bound = typeof address === 'object' && address !== null ? address.port : p;
        if (writeRun) {
          mkdirSync(dirname(runFile()), { recursive: true });
          writeFileSync(runFile(), JSON.stringify({ port: bound, pid: process.pid, startedAt: new Date().toISOString() }) + '\n');
        }
        const timer = watch(clients);
        const close = () =>
          new Promise<void>((done) => {
            clearInterval(timer);
            for (const c of clients) c.end();
            if (writeRun && runningServer()?.pid === process.pid) rmSync(runFile(), { force: true });
            server.close(() => done());
          });
        const stop = () => void close().then(() => process.exit(0));
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        resolveStart({ port: bound, close });
      });
    };
    attempt(port, PORT_TRIES);
  });
}

/** Sleeps without returning to the event loop: the CLI's commands are synchronous. */
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function waitFor<T>(read: () => T | undefined, ms: number): T | undefined {
  for (let waited = 0; waited <= ms; waited += 100) {
    const v = read();
    if (v !== undefined) return v;
    pause(100);
  }
  return undefined;
}

/**
 * `cairn serve [<path>…] [--port N] [--foreground]` adds the repo it runs in (and each path) to the web view's list, then
 * starts the server in the background, or says where the running one is. `cairn serve status` and `cairn serve stop`.
 */
export function cmdServe(cwd: string, args: string[], opts: Opts): Result {
  const [sub, ...rest] = args;
  if (sub === 'status') return serveStatus();
  if (sub === 'stop') return serveStop();
  const paths = sub === undefined ? [] : [sub, ...rest];
  const added: string[] = [];
  const skipped: string[] = [];
  const before = new Set(listedRepos());
  // The folder it runs in joins quietly when it is a repo; a path asked for by name is reported when it is not one.
  const here = addRepo(cwd);
  if (here !== undefined && !before.has(here)) added.push(here);
  for (const p of paths) {
    const root = addRepo(p);
    if (root === undefined) skipped.push(p);
    else if (!before.has(root) && !added.includes(root)) added.push(root);
  }
  const notes = [
    ...added.map((r) => `Added ${r}.`),
    ...skipped.map((p) => `Skipped ${p}: not inside a git repository.`),
  ];
  const portOpt = opts.port;
  const port = portOpt === undefined ? DEFAULT_PORT : Number(portOpt);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new CliError(`--port must be a port number, not "${String(portOpt)}"`);

  if (opts.foreground === true) {
    startServer(port).then(
      (s) => process.stdout.write(`cairn web view: ${url(s.port)} (${listedRepos().length} repo${listedRepos().length === 1 ? '' : 's'}; Ctrl-C stops it)\n`),
      (e: Error) => {
        process.stderr.write(`cairn serve: ${e.message}\n`);
        process.exit(1);
      },
    );
    return { message: notes.join('\n') };
  }

  const running = runningServer();
  if (running !== undefined) {
    return { message: [`The web view is running: ${url(running.port)}`, ...notes].join('\n'), data: { url: url(running.port), pid: running.pid, started: false, added } };
  }
  mkdirSync(dirname(logFile()), { recursive: true });
  const log = openSync(logFile(), 'a');
  // The server notes no session of its own: it reads plans for every session and works for none.
  const child = spawn(process.execPath, [process.argv[1] as string, 'serve', '--foreground', '--port', String(port)], {
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: '' },
  });
  child.unref();
  const up = waitFor(() => {
    const r = runningServer();
    return r !== undefined && r.pid === child.pid ? r : undefined;
  }, 5_000);
  if (up === undefined) throw new CliError(`the web view did not start; see ${logFile()}`);
  return { message: [`Started the web view: ${url(up.port)}`, ...notes, 'It runs until `cairn serve stop` or a restart.'].join('\n'), data: { url: url(up.port), pid: up.pid, started: true, added } };
}

function serveStatus(): Result {
  const running = runningServer();
  const repos = listedRepos();
  const list = repos.length > 0 ? repos.map((r) => `  ${r}`).join('\n') : '  (none yet: run `cairn serve` inside a repo)';
  const head = running === undefined ? 'The web view is not running. Start it with `cairn serve`.' : `The web view is running: ${url(running.port)} (pid ${running.pid})`;
  return { message: `${head}\nRepos:\n${list}`, data: { running: running !== undefined, ...(running ? { url: url(running.port), pid: running.pid } : {}), repos } };
}

function serveStop(): Result {
  const running = runningServer();
  if (running === undefined) return { message: 'The web view is not running.', data: { stopped: false } };
  try {
    process.kill(running.pid, 'SIGTERM');
  } catch {
    // Gone between the look and the kill.
  }
  const gone = waitFor(() => (runningServer() === undefined ? true : undefined), 3_000);
  if (gone === undefined) throw new CliError(`the web view (pid ${running.pid}) did not stop`);
  rmSync(runFile(), { force: true });
  return { message: 'Stopped the web view.', data: { stopped: true } };
}

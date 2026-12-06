// What a proof run stands on: the worktree's port kept free, the project's setup run once, and one app server
// shared by every proof of the run. Before this, each proof booted its own server (most of a run's time went to
// that), a stopped run could leave its server on the port, and nothing made sure the local stack was up.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import { CliError } from './util.ts';

/** How long `proofServer` has to accept connections on CAIRN_PORT before the run gives up. */
export const SERVER_WAIT_MINUTES = 5;

/** The last lines of a command's output, for a refusal that has to say what went wrong. */
const tailOf = (text: string, n = 15): string => text.trim().split('\n').slice(-n).join('\n');

const listeners = (port: number): number[] =>
  (spawnSync('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout ?? '')
    .split('\n')
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);

/** The folder a process runs in, or undefined when it can't be read. */
function cwdOf(pid: number): string | undefined {
  const line = (spawnSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' }).stdout ?? '').split('\n').find((l) => l.startsWith('n'));
  if (!line) return undefined;
  try {
    return realpathSync(line.slice(1));
  } catch {
    return line.slice(1);
  }
}

/**
 * Stop what listens on the worktree's proof port and runs inside the worktree: a server that a stopped or timed-out
 * run left behind. Ports come from a hash of the worktree's path, so another worktree can land on the same one: a
 * listener running elsewhere is never stopped, only reported.
 */
export function freePort(port: number, root: string): { stopped: number[]; foreign: number[] } {
  let top = root;
  try {
    top = realpathSync(root);
  } catch {}
  const stopped: number[] = [];
  const foreign: number[] = [];
  for (const pid of listeners(port)) {
    const dir = cwdOf(pid);
    if (!dir || !(dir === top || dir.startsWith(`${top}/`))) {
      foreign.push(pid);
      continue;
    }
    try {
      process.kill(pid, 'SIGKILL');
      stopped.push(pid);
    } catch {}
  }
  if (stopped.length) waitClosed(port, 5_000);
  return { stopped, foreign };
}

/** True once something accepts connections on the port, polled from a child node (this process runs synchronously). */
export function waitForPort(port: number, ms: number): boolean {
  const probe = `const net=require('net');const end=Date.now()+${ms};(function t(){const s=net.connect(${port},'localhost');s.on('connect',()=>{s.destroy();process.exit(0)});s.on('error',()=>{s.destroy();if(Date.now()>end)process.exit(1);setTimeout(t,300)})})()`;
  return spawnSync(process.execPath, ['-e', probe], { timeout: ms + 5_000 }).status === 0;
}

function waitClosed(port: number, ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!listeners(port).length) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

/** Run `proofSetup` once, in the proof's own worktree. A setup that fails stops the run: no proof result would mean anything. */
export function runSetup(cmd: string, cwd: string, env: NodeJS.ProcessEnv, log: string, minutes: number): void {
  const r = spawnSync('sh', ['-c', cmd], { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: minutes * 60_000, killSignal: 'SIGKILL' });
  const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  writeFileSync(log, output);
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') throw new CliError(`proof setup (${cmd}) ran past ${minutes} min and was stopped; no proof ran. Its output: ${log}`);
  if (r.status !== 0) throw new CliError(`proof setup (${cmd}) failed with exit ${r.status ?? r.signal}; no proof ran.\n${tailOf(output)}\nFull output: ${log}`);
}

/**
 * Start `proofServer` in its own process group and wait until it accepts connections on the port. Returns its pid,
 * the group to stop with stopServer. A server that never opens the port is stopped and the run refused.
 */
export function startServer(cmd: string, cwd: string, env: NodeJS.ProcessEnv, port: number, log: string): number {
  const out = openSync(log, 'w');
  const child = spawn('sh', ['-c', cmd], { cwd, env, detached: true, stdio: ['ignore', out, out] });
  closeSync(out);
  if (child.pid === undefined) throw new CliError(`could not start the proof server (${cmd}); see ${log}`);
  child.unref();
  if (!waitForPort(port, SERVER_WAIT_MINUTES * 60_000)) {
    stopServer(child.pid, port, cwd);
    throw new CliError(`the proof server (${cmd}) did not accept connections on port ${port} within ${SERVER_WAIT_MINUTES} min; no proof ran. Its output: ${log}`);
  }
  return child.pid;
}

/** Stop the server's whole process group (the shell, the runner it started, and their children), then free the port. */
export function stopServer(pid: number, port: number, root: string): void {
  const group = (sig: NodeJS.Signals): boolean => {
    try {
      process.kill(-pid, sig);
      return true;
    } catch {
      return false;
    }
  };
  // Wait on the port, not on the group: the shell is this process's child and stays a zombie until reaped.
  if (group('SIGTERM')) {
    waitClosed(port, 5_000);
    group('SIGKILL');
  }
  freePort(port, root);
}

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Local dev stacks a task worktree may have started, and how to stop each one. A stack is torn down only when its
 * marker folder is in the worktree and its tool is installed, so a repo that doesn't use the tool is never touched.
 */
const STACKS: { marker: string; cmd: string[]; label: string }[] = [
  // plat (Supabase-compatible local stack): `plat dev` writes .plat/; `plat dev --drop` removes its containers and database volume.
  { marker: '.plat', cmd: ['plat', 'dev', '--drop', '--json'], label: 'plat' },
];

/**
 * Stops the local dev stacks a task worktree started, before cairn removes the worktree. Once the folder is gone the
 * tool can no longer find the stack, so its containers would keep running. Never throws: returns one line per stack
 * it found, saying whether it stopped. `bin` overrides the command name, for tests.
 */
export function teardownDevStacks(worktree: string, bin?: (cmd: string) => string): string[] {
  const lines: string[] = [];
  for (const s of STACKS) {
    if (!existsSync(join(worktree, s.marker))) continue;
    const [cmd, ...args] = s.cmd;
    const r = spawnSync(bin ? bin(cmd) : cmd, args, { cwd: worktree, encoding: 'utf8', timeout: 180_000 });
    if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') continue; // tool not installed here
    lines.push(r.status === 0 ? `Stopped the task's local ${s.label} stack.` : `Could not stop the task's local ${s.label} stack (\`${s.cmd.join(' ')}\` in ${worktree}): ${(r.stderr || r.error?.message || '').trim().split('\n').pop()}`);
  }
  return lines;
}

/** True when the worktree holds a marker of a stack cairn knows how to stop. */
export const hasDevStack = (worktree: string): boolean => STACKS.some((s) => existsSync(join(worktree, s.marker)));

const q = (x: string): string => `'${x.replace(/'/g, `'\\''`)}'`;

/**
 * Stops the worktree's stacks and then runs `after` (the worktree and branch removal), all in a detached process, so
 * a task's merge does not wait on containers stopping. Nothing is reported back: a stack that could not be stopped is
 * left for the tool's own prune. `CAIRN_SYNC_TEARDOWN=1` makes the caller use the waiting path instead. `bin` overrides
 * the command name, for tests.
 */
export function teardownInBackground(worktree: string, after: string[][], bin?: (cmd: string) => string): void {
  const stops = STACKS.filter((s) => existsSync(join(worktree, s.marker))).map((s) => `(cd ${q(worktree)} && ${[bin ? bin(s.cmd[0]) : s.cmd[0], ...s.cmd.slice(1)].map(q).join(' ')}) >/dev/null 2>&1`);
  const script = [...stops, ...after.map((c) => `${c.map(q).join(' ')} >/dev/null 2>&1`)].join('; ');
  spawn('sh', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
}

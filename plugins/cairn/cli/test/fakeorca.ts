// A stand-in for the `orca` CLI: knows one repository, makes worktrees with git, runs a terminal's command with sh,
// and logs every call. A file named `closed` in its folder makes every terminal read as closed by a person.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type OrcaCall = string[];

/** Write the fake into `dir`; it knows the repository at `repoPath`. `badBase` makes it start worktrees from the wrong commit. */
export function fakeOrca(dir: string, repoPath: string, opts: { badBase?: boolean } = {}): { bin: string; calls: () => OrcaCall[]; close: () => void } {
  const bin = join(dir, 'orca');
  const log = join(dir, 'orca-calls.jsonl');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), cp = require('child_process');
const argv = process.argv.slice(2).filter((a) => a !== '--json');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + '\\n');
const flag = (f) => { const i = argv.indexOf(f); return i < 0 ? undefined : argv[i + 1]; };
const say = (result) => { process.stdout.write(JSON.stringify({ id: 'x', ok: true, result })); process.exit(0); };
const fail = (message) => { process.stdout.write(JSON.stringify({ id: 'x', ok: false, error: { message } })); process.exit(1); };
const cmd = argv.slice(0, 2).join(' ');
if (cmd === 'repo list') say({ repos: [{ id: 'repo-1', path: ${JSON.stringify(repoPath)}, kind: 'git' }] });
if (cmd === 'worktree create') {
  const wt = path.join(${JSON.stringify(dir)}, 'workspaces', flag('--name'));
  const base = ${opts.badBase ? "'HEAD^'" : "flag('--base-branch')"};
  cp.execFileSync('git', ['worktree', 'add', '-q', '-b', flag('--branch'), wt, base], { cwd: ${JSON.stringify(repoPath)}, stdio: 'ignore' });
  say({ worktree: { path: wt, branch: 'refs/heads/' + flag('--branch') } });
}
if (cmd === 'worktree set' || cmd === 'worktree rm' || cmd === 'terminal close' || cmd === 'terminal switch') say({});
if (cmd === 'terminal create') {
  const wt = flag('--worktree').replace(/^path:/, '');
  const child = cp.spawn('/bin/sh', ['-c', flag('--command')], { cwd: wt, detached: true, stdio: 'ignore' });
  child.unref();
  say({ terminal: { handle: 'term_1', processId: child.pid } });
}
if (cmd === 'terminal show') {
  if (fs.existsSync(path.join(${JSON.stringify(dir)}, 'closed'))) say({ terminal: { handle: flag('--terminal'), connected: false, exitCause: { kind: 'operator_close' } } });
  say({ terminal: { handle: flag('--terminal'), connected: true } });
}
fail('unknown command ' + cmd);
`,
  );
  chmodSync(bin, 0o755);
  return {
    bin,
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as OrcaCall) : []),
    close: () => writeFileSync(join(dir, 'closed'), ''),
  };
}

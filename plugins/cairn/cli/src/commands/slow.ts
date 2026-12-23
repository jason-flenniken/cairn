import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { worktreeRoot } from '../config.ts';
import { teardownDevStacks } from '../devstack.ts';
import { git, gitOk, gitTry } from '../git.ts';
import { matchesAny } from '../glob.ts';
import { ensureExcluded, mutate, runSetup, runSuite, type Opts, type PlanCtx, type Result } from '../shared.ts';
import { cairnPathspecExcludes } from '../paths.ts';
import { loadState, log } from '../state.ts';
import type { State } from '../types.ts';
import { now, readText, Refusal } from '../util.ts';
import { failingLines, workDir } from './brief.ts';

/**
 * The files the plan itself changed after `sha`: its commits and task merges, without what a merge of the base brought in
 * (`vouched`, the merges cairn made), and without cairn's own folders. Undefined when `sha` is no longer in the history.
 */
function ownChanges(cwd: string, sha: string, vouched: readonly string[]): string[] | undefined {
  if (!gitOk(['merge-base', '--is-ancestor', sha, 'HEAD'], cwd)) return undefined;
  const files = new Set<string>();
  for (const c of git(['rev-list', '--first-parent', `${sha}..HEAD`], cwd).split('\n').filter(Boolean)) {
    if (vouched.includes(c)) continue;
    // --no-renames: a file moved out of a slow path still changed that path.
    for (const f of git(['diff', '--name-only', '--no-renames', '-z', `${c}^1`, c, '--', '.', ...cairnPathspecExcludes()], cwd).split('\0')) if (f) files.add(f);
  }
  return [...files];
}

/**
 * Where the slow suite (`testSlow`) stands for the code as it is now. `unneeded`: none is configured, or the plan changed
 * nothing under `testSlowPaths`. A run counts until the plan changes such a file again.
 */
export type SlowStanding = 'unneeded' | 'not run' | 'stale' | 'green' | 'red';

export function slowStanding(pc: PlanCtx, s: State): SlowStanding {
  const { testSlow, testSlowPaths } = pc.cfg;
  if (!testSlow) return 'unneeded';
  const wt = pc.plan.worktree;
  const counts = (files: string[]) => (testSlowPaths?.length ? files.some((f) => matchesAny(f, testSlowPaths)) : files.length > 0);
  const vouched = s.baseMerges ?? [];
  const base = [s.base, `origin/${s.base}`].map((b) => gitTry(['merge-base', b, 'HEAD'], wt)).find((r) => r.ok)?.out;
  const mine = base ? ownChanges(wt, base, vouched) : undefined;
  // With no base to compare with, the plan is taken to have changed something: running once too often is the safe side.
  if (mine && !counts(mine)) return 'unneeded';
  const last = s.lastSlow;
  if (!last || last.cmd !== testSlow) return 'not run';
  const since = ownChanges(wt, last.commit, vouched);
  if (!since || counts(since)) return 'stale';
  return last.ok ? 'green' : 'red';
}

/** What is wrong with the slow suite, for the review's end and the pull request; undefined when it is green or not needed. */
export function slowProblem(pc: PlanCtx, s: State): string | undefined {
  const standing = slowStanding(pc, s);
  if (standing === 'unneeded' || standing === 'green') return undefined;
  const cmd = `\`${pc.cfg.testSlow}\``;
  if (standing === 'red') return `the slow tests failed (${cmd} → ${s.lastSlow?.tail})`;
  return standing === 'stale' ? `the slow tests (${cmd}) have not run on the current code` : `the slow tests (${cmd}) have not run`;
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * `cairn test --slow`: the slow suite, once, in a worktree of its own at the plan branch's commit. Reviews are recorded and
 * fixes merged while it runs, and neither may change the code under it.
 */
export function runSlow(pc: PlanCtx, opts: Opts): Result {
  const { cfg, ctx, plan } = pc;
  const cmd = cfg.testSlow;
  if (!cmd) return { message: 'No slow test command configured (testSlow): nothing was run.', data: { ran: false } };
  const standing = slowStanding(pc, loadState(plan.dir));
  if (!opts.fresh && standing === 'unneeded') return { message: 'Slow tests not needed: the plan changed nothing under testSlowPaths.', data: { ran: false, needed: false } };
  if (!opts.fresh && standing === 'green') return { message: `Slow tests green (\`${cmd}\` → green on this code already, not re-run).`, data: { ran: false, ok: true } };

  const dirty = git(['status', '--porcelain', '--untracked-files=no', '--', '.', ...cairnPathspecExcludes()], plan.worktree);
  if (dirty) throw new Refusal('the plan worktree has uncommitted changes, and the slow tests run on the last commit', ['commit them, then run cairn test --slow again']);
  const dir = join(worktreeRoot(cfg, ctx.mainRoot), `${basename(plan.worktree)}--slow-tests`);
  const pidFile = join(workDir(pc), 'slow-tests.pid');
  const pid = Number(readText(pidFile));
  if (pid > 0 && isAlive(pid)) throw new Refusal('the slow tests are already running for this plan', ['wait for that run to finish']);
  const clear = () => {
    if (existsSync(dir)) {
      teardownDevStacks(dir);
      gitTry(['worktree', 'remove', '--force', dir], ctx.mainRoot);
    }
    rmSync(pidFile, { force: true });
  };
  // A run that was killed leaves its worktree behind.
  clear();
  writeFileSync(pidFile, String(process.pid));
  try {
    const commit = git(['rev-parse', 'HEAD'], plan.worktree);
    mkdirSync(dirname(dir), { recursive: true });
    ensureExcluded(ctx.mainRoot, '.claude/worktrees/');
    git(['worktree', 'add', '-q', '--detach', dir, commit], plan.worktree);
    const setup = runSetup(cfg, dir, ctx.mainRoot).trim();
    if (setup.startsWith('Setup failed')) throw new Refusal(`the slow tests did not start. ${setup}`, ['fix the setup command, then run cairn test --slow again']);
    const t = runSuite(cmd, cfg, dir);
    const logPath = t.ok ? undefined : join(workDir(pc), 'reports', 'slow-tests.log');
    if (logPath) {
      mkdirSync(dirname(logPath), { recursive: true });
      writeFileSync(logPath, `${t.output ?? ''}\n`);
    }
    const failing = t.ok ? [] : failingLines(t.output ?? '');
    return mutate(pc, undefined, (s) => {
      s.lastSlow = { commit, ok: t.ok, at: now(), cmd, tail: t.tail, ...(logPath ? { log: logPath, failing } : {}) };
      log(s, `slow tests ${t.ok ? 'green' : 'red'}`, `${cmd} → ${t.tail}`);
      const more = logPath ? `${failing.map((l) => `\n  ${l}`).join('')}\nFull output: ${logPath}` : '';
      return { message: `Slow tests ${t.ok ? 'green' : 'RED'} (\`${cmd}\` → ${t.tail}) at ${commit.slice(0, 7)}.${more}`, data: { ran: t.ran, ok: t.ok, command: cmd, summary: t.tail, commit, ...(logPath ? { log: logPath, failing } : {}) } };
    });
  } finally {
    clear();
  }
}

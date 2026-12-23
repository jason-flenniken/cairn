import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { slowCommand, slowSteps, worktreeRoot } from '../config.ts';
import { teardownDevStacks } from '../devstack.ts';
import { git, gitOk, gitTry } from '../git.ts';
import { matchesAny } from '../glob.ts';
import { ensureExcluded, mutate, runSetup, runSuite, type Opts, type PlanCtx, type Result } from '../shared.ts';
import { cairnPathspecExcludes } from '../paths.ts';
import { loadState, log } from '../state.ts';
import type { Config, SlowRun, SlowStep, State } from '../types.ts';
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

/** Whether a change to these files needs the step. With no globs, any change does. */
function needs(cfg: Config, step: SlowStep, files: string[]): boolean {
  const globs = step.paths ?? cfg.testSlowPaths;
  return globs?.length ? files.some((f) => matchesAny(f, globs)) : files.length > 0;
}

/** Where the plan's own changes start: its merge base. */
const planBase = (pc: PlanCtx, s: State): string | undefined => [s.base, `origin/${s.base}`].map((b) => gitTry(['merge-base', b, 'HEAD'], pc.plan.worktree)).find((r) => r.ok)?.out;

/** The steps the plan's changes need. With no base to compare with, all of them: running once too often is the safe side. */
function neededSteps(pc: PlanCtx, s: State): SlowStep[] {
  const base = planBase(pc, s);
  const mine = base ? ownChanges(pc.plan.worktree, base, s.baseMerges ?? []) : undefined;
  return slowSteps(pc.cfg).filter((x) => !mine || needs(pc.cfg, x, mine));
}

/**
 * Where the slow suite (`testSlow`) stands for the code as it is now. `unneeded`: none is configured, or the plan changed
 * nothing its steps cover. A green run counts until the plan changes such a file again; a red one stays red until what
 * failed has run again.
 */
export type SlowStanding = 'unneeded' | 'not run' | 'stale' | 'green' | 'red';

export function slowStanding(pc: PlanCtx, s: State): SlowStanding {
  if (!slowSteps(pc.cfg).length) return 'unneeded';
  const steps = neededSteps(pc, s);
  if (!steps.length) return 'unneeded';
  const last = s.lastSlow;
  if (!last || last.cmd !== slowCommand(pc.cfg)) return 'not run';
  if (!last.ok) return 'red';
  const since = ownChanges(pc.plan.worktree, last.commit, s.baseMerges ?? []);
  return !since || steps.some((x) => needs(pc.cfg, x, since)) ? 'stale' : 'green';
}

/** What is wrong with the slow suite, for the end of ship and the pull request; undefined when it is green or not needed. */
export function slowProblem(pc: PlanCtx, s: State): string | undefined {
  const standing = slowStanding(pc, s);
  if (standing === 'unneeded' || standing === 'green') return undefined;
  const cmd = `\`${slowCommand(pc.cfg)}\``;
  if (standing === 'red') return `the slow tests failed (${cmd} → ${s.lastSlow?.tail})`;
  return standing === 'stale' ? `the slow tests (${cmd}) have not run on the current code` : `the slow tests (${cmd}) have not run`;
}

const some = (xs: string[]) => `${xs.slice(0, 5).join(', ')}${xs.length > 5 ? ` and ${xs.length - 5} more` : ''}`;

/** The green slow run in the pull request's words. It says when the whole suite did not run again after a fix. */
export function slowDone(s: State): string {
  const r = s.lastSlow;
  const fixed = r?.fixed?.length ? ` An earlier run failed in ${some(r.fixed)}; that was fixed and passes now.${r.partial ? ' Only what failed ran again after the fix, not the whole suite.' : ' The whole suite ran again after the fix.'}` : '';
  const flaky = r?.flaky?.length ? ` Failed once and passed on a rerun of the same code: ${some(r.flaky)}.` : '';
  return `Slow tests: green (${r?.tail})${fixed || flaky ? '.' : ''}${fixed}${flaky}`;
}

/** The pull request was opened so the slow tests could run on it, and ship is not over: the plan is still at work. */
export const awaitingSlow = (s: State): boolean => s.stage === 'ship' && !!s.pullRequest?.draft && !!s.pullRequest.awaitingSlow;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const FAIL_LINE = /^(?:FAIL(?:ED)?|not ok|✗|✖|×)(?=[\s:])/;
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

const UNHANDLED = /^[⎯\s]*Unhandled (?:Errors?|Rejections?)[⎯\s]*$/;

/**
 * The test files a red run names, as repo paths: on each line that starts with FAIL, `not ok` or a cross, the first word
 * after it, when that is a tracked file or the end of one's path (runners print paths from their own root). Empty when
 * none is named, or when something failed outside any test: then nobody can say which files to run again.
 */
export function failedFiles(output: string, tracked: readonly string[]): string[] {
  const lines = output.replace(ANSI, '').split('\n').map((l) => l.trim());
  if (lines.some((l) => UNHANDLED.test(l))) return [];
  const found = new Set<string>();
  for (const l of lines) {
    const mark = FAIL_LINE.exec(l)?.[0];
    if (!mark) continue;
    // Vitest puts a project's name first, as |name|.
    const w = (l.slice(mark.length).replace(/^[\s:]+(?:\|[^|]*\|\s*)?/, '').split(/[\s:,]/)[0] ?? '').replace(/^\.\//, '');
    if (!/[^/]\.\w+$/.test(w)) continue;
    for (const f of tracked) if (f === w || f.endsWith(`/${w}`)) found.add(f);
  }
  const files = [...found];
  // The names travel in one space-separated variable.
  return files.some((f) => /\s/.test(f)) ? [] : files;
}

/** `a/b.stack.test.ts` -> `.stack.test.ts`: what the test files of one suite share. */
const kind = (f: string): string => /\..+$/.exec(basename(f))?.[0] ?? '';

type Job = { step: SlowStep; /** Unset: the whole step. */ files?: string[] };

/** After a fix: what was red, the test files of the same kind the fix changed, and any step whose `rerunAll` it touched. */
function rerunJobs(pc: PlanCtx, last: SlowRun, since: string[], tracked: readonly string[]): Job[] {
  return slowSteps(pc.cfg).flatMap((step): Job[] => {
    if (step.rerunAll?.length && since.some((f) => matchesAny(f, step.rerunAll!))) return [{ step }];
    const red = last.failed?.find((f) => f.step === step.name);
    if (!red) return [];
    const kinds = new Set(red.files.map(kind));
    const files = [...new Set([...red.files, ...since.filter((f) => kinds.has(kind(f)))])].filter((f) => tracked.includes(f));
    return [step.rerun && files.length ? { step, files } : { step }];
  });
}

/**
 * `cairn test --slow`: the slow suite in a worktree of its own at the plan branch's commit, so nothing done on the branch
 * disturbs it and its local stack starts clean. The first run goes through every step, whatever fails on the way. A red
 * step's files run once more on the same code, so a flaky one sends nobody to fix it. After a fix, only what failed runs.
 */
export function runSlow(pc: PlanCtx, opts: Opts): Result {
  const { cfg, ctx, plan } = pc;
  if (!slowSteps(cfg).length) return { message: 'No slow test command configured (testSlow): nothing was run.', data: { ran: false } };
  const cmd = slowCommand(cfg);
  const s0 = loadState(plan.dir);
  const last = s0.lastSlow;
  const standing = slowStanding(pc, s0);
  if (!opts.fresh && standing === 'unneeded') return { message: 'Slow tests not needed: the plan changed nothing they cover.', data: { ran: false, needed: false } };
  if (!opts.fresh && standing === 'green') return { message: `Slow tests green (\`${cmd}\` → green on this code already, not re-run).`, data: { ran: false, ok: true } };
  if (!opts.fresh && !['ship', 'learn', 'closed'].includes(s0.stage))
    throw new Refusal(`the slow tests run once, at ship, on the finished code; the plan is in ${s0.stage}`, ['run only the slow test files your change touches, by name', 'when the user asked for a full run now: cairn test --slow --fresh']);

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
  const logPath = join(workDir(pc), 'reports', 'slow-tests.log');
  const writeLog = (text: string) => {
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(logPath, `${text}\n`);
  };
  // A run that was killed leaves its worktree behind.
  clear();
  writeFileSync(pidFile, String(process.pid));
  try {
    const commit = git(['rev-parse', 'HEAD'], plan.worktree);
    const tracked = git(['ls-tree', '-r', '--name-only', '-z', commit], plan.worktree).split('\0').filter(Boolean);
    const since = last ? ownChanges(plan.worktree, last.commit, s0.baseMerges ?? []) : undefined;
    const partial = !opts.fresh && standing === 'red' && !!last?.failed?.length && last.failed.every((f) => slowSteps(cfg).some((x) => x.name === f.step));
    let jobs: Job[];
    if (partial) jobs = rerunJobs(pc, last!, since ?? [], tracked);
    else {
      const needed = opts.fresh ? slowSteps(cfg) : neededSteps(pc, s0);
      // Green before, and the plan went on: only the steps the new changes need.
      jobs = (standing === 'stale' && !opts.fresh && since ? needed.filter((x) => needs(cfg, x, since)) : needed).map((step) => ({ step }));
    }

    mkdirSync(dirname(dir), { recursive: true });
    ensureExcluded(ctx.mainRoot, '.claude/worktrees/');
    git(['worktree', 'add', '-q', '--detach', dir, commit], plan.worktree);
    const setup = runSetup(cfg, dir, ctx.mainRoot).trim();
    if (setup.startsWith('Setup failed')) throw new Refusal(`the slow tests did not start. ${setup}`, ['fix the setup command, then run cairn test --slow again']);
    if (cfg.testSlowSetup) {
      const up = runSuite(cfg.testSlowSetup, cfg, dir);
      if (!up.ok) {
        writeLog(up.output ?? up.tail);
        throw new Refusal(`the slow tests did not start: testSlowSetup failed (\`${cfg.testSlowSetup}\` → ${up.tail}). Full output: ${logPath}`, ['fix what the setup needs, then run cairn test --slow again']);
      }
    }

    const failed: { step: string; files: string[] }[] = [];
    const flaky: string[] = [];
    const tails: string[] = [];
    const logs: string[] = [];
    const redOutput: string[] = [];
    for (const { step, files } of jobs) {
      const go = (only?: string[]) => {
        const t = runSuite(only ? step.rerun! : step.run, cfg, dir, only ? { CAIRN_FAILED_FILES: only.join(' ') } : {});
        logs.push(`### ${step.name}${only ? ` (only ${only.join(' ')})` : ''}: ${t.cmd} → ${t.ok ? 'passed' : 'FAILED'}`, t.output ?? '', '');
        return t;
      };
      let t = go(files);
      // A run the time limit cut off names some of what failed at most: what it was asked to run stays red.
      let red = t.ok || t.timedOut ? (files ?? []) : failedFiles(t.output ?? '', tracked);
      if (!t.ok && !files && !t.timedOut && step.rerun && red.length) {
        const again = go(red);
        if (again.ok) {
          flaky.push(...red);
          t = { ...again, tail: `${t.tail}; ${red.length} failed file${red.length === 1 ? '' : 's'} passed on a rerun` };
        } else {
          const still = again.timedOut ? [] : failedFiles(again.output ?? '', tracked);
          if (still.length) {
            flaky.push(...red.filter((f) => !still.includes(f)));
            red = still;
          }
          t = again;
        }
      }
      if (!t.ok) {
        failed.push({ step: step.name, files: red.length ? red : (files ?? []) });
        redOutput.push(t.output ?? t.tail);
      }
      tails.push(`${jobs.length > 1 || typeof cfg.testSlow !== 'string' ? `${step.name}: ` : ''}${t.tail}${files ? ` (${files.length} file${files.length === 1 ? '' : 's'} only)` : ''}`);
    }
    const okNow = !failed.length;
    if (!okNow) writeLog(logs.join('\n'));
    const names = (list: SlowRun['failed']) => (list ?? []).flatMap((f) => (f.files.length ? f.files : [f.step]));
    const stillRed = names(failed);
    // Until every step has run whole again, the result stands on the earlier run too, and says so.
    const whole = neededSteps(pc, s0).every((x) => jobs.some((j) => j.step.name === x.name && !j.files));
    const narrow = !whole && !opts.fresh && !!last;
    const earlier = narrow || partial ? last : undefined;
    const fixed = [...new Set([...(earlier?.fixed ?? []), ...names(earlier?.failed)])].filter((f) => !stillRed.includes(f));
    const shaky = [...new Set([...(earlier?.flaky ?? []), ...flaky])];
    const failing = okNow ? [] : failingLines(redOutput.join('\n'));
    const tail = tails.join('; ');
    return mutate(pc, undefined, (s) => {
      s.lastSlow = {
        commit, ok: okNow, at: now(), cmd, tail,
        ...(okNow ? {} : { log: logPath, failing, failed }),
        ...(narrow ? { partial: true } : {}),
        ...(fixed.length ? { fixed } : {}),
        ...(shaky.length ? { flaky: shaky } : {}),
      };
      log(s, `slow tests ${okNow ? 'green' : 'red'}`, `${partial && narrow ? 'only what failed: ' : ''}${tail}`);
      const more = okNow ? '' : `\nFailed: ${stillRed.join(', ')}${failing.map((l) => `\n  ${l}`).join('')}\nFull output: ${logPath}\nAfter a fix, cairn test --slow runs only what failed.`;
      const shook = shaky.length ? ` Failed once and passed on a rerun of the same code: ${shaky.join(', ')}.` : '';
      return {
        message: `Slow tests ${okNow ? 'green' : 'RED'} (${tail}) at ${commit.slice(0, 7)}.${partial && narrow ? ' Only what failed was run again.' : ''}${shook}${more}`,
        data: { ran: true, ok: okNow, command: cmd, summary: tail, commit, partial: narrow, failed, flaky: shaky, ...(okNow ? {} : { log: logPath, failing }) },
      };
    });
  } finally {
    clear();
  }
}

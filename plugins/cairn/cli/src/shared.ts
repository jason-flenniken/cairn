import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, noteCommands } from './config.ts';
import { commitPath, commonDir, gitOk, gitTry } from './git.ts';
import { cairnPathspecExcludes } from './paths.ts';
import { allTasks } from './ready.ts';
import { PLANS_DIRS, planRelOf, requirePlan, type Ctx, type PlanRef } from './locate.ts';
import { humanProof, type ProofIO } from './proof.ts';
import { emptySections, missingSections, RECORD_SECTIONS, RECORD_WORD_BUDGET, wordCount } from './sections.ts';
import { levelOf, loadState, log, saveState } from './state.ts';
import type { Config, State, Suggestion } from './types.ts';
import { now, pluginRoot, readText, Refusal, withLock } from './util.ts';

export interface Opts {
  json?: boolean;
  /** Removed: any use is refused, naming --call and --not-done. */
  override?: string;
  /** A how-choice made on the run's own authority (see `gate`). */
  call?: string;
  note?: string;
  [k: string]: string | boolean | undefined;
}

export interface Result {
  message: string;
  data?: Record<string, unknown>;
}

export interface PlanCtx {
  ctx: Ctx;
  plan: Required<PlanRef>;
  cfg: Config;
}

export interface TestRun {
  ok: boolean;
  /** False when the suite never executed (a dirty or unmerged worktree, or a spawn error): that is not a test failure. */
  ran: boolean;
  cmd: string;
  tail: string;
  /** Everything the suite printed, for a log file; never put in a message. */
  output?: string;
  /** A red run's log file (`<work>/reports/tests.log`), set by `recordTestRun`. */
  log?: string;
  /** Up to five failing lines of a red run, set by `recordTestRun`. */
  failing?: string[];
  /** The commit the suite ran on. Set only when HEAD and the tracked files outside cairn's folders held still for the whole run. */
  head?: string;
  /** True when the run hit `testTimeoutMinutes` and was stopped. */
  timedOut?: boolean;
  /** True for a `testQuick` run: it never stands in for the full suite. */
  quick?: boolean;
  /** Set when the run failed once and passed on its one rerun (`testRerunOnRed`): the first run's summary line. */
  flaky?: string;
}

/**
 * The command being run, set by planCtx. Each kind of proof is checked at most once per command,
 * pass or fail: the secret is spent on first use, and --human asks once.
 * null records a check that failed.
 */
let current: { ctx: Ctx; human?: { source: 'mod' | 'terminal' } | null } | undefined;

function humanOnce(opts: Opts, io?: ProofIO): { source: 'mod' | 'terminal' } | undefined {
  if (!current) return undefined;
  if (current.human === undefined) current.human = humanProof(current.ctx, opts, io) ?? null;
  return current.human ?? undefined;
}

/** Approvals and level changes come from the user: the mod's menu or pane, or a terminal run with --human. */
export function requireHumanProof(kind: string, opts: Opts, io?: ProofIO, action: 'approve' | 'level' = 'approve'): 'mod' | 'terminal' {
  const p = humanOnce(opts, io);
  if (p) return p.source;
  const slug = current?.ctx.plan?.slug;
  const cmd = `cd ${current?.ctx.plan?.worktree ?? '<plan worktree>'} && ${pluginRoot()}/cli/bin/cairn ${action} ${kind} --human`;
  if (action === 'level')
    throw new Refusal('level changes come from the user, and this command has no proof that one did', [
      `the user answers the level menu tagged [cairn:level ${slug}]`,
      `or the user runs, in their own terminal: ${cmd}`,
      'or the user changes the level in the cairn pane (or runs /cairn-level)',
    ]);
  throw new Refusal('approvals come from the user, and this command has no proof that one did', [
    `the user answers "Approve (Recommended)" in the approval menu tagged [cairn:approve ${kind} ${slug}]`,
    `or the user runs, in their own terminal: ${cmd}`,
    'or the user presses Approve in the cairn pane (or runs /cairn-approve)',
  ]);
}

/**
 * How a failed check may be passed once the goal is set (the PRD approved, a fix plan's repro recorded, or a quick
 * plan's intent given):
 * - `must`: never. It is a step cairn can do itself, so the fix is to do it.
 * - `how`: with `--call "<what you chose and why>"`. A choice about how to build, recorded for the PR.
 * - `what`: with `--not-done "<why; what was tried; the fix you propose>"`. Part of the goal is unmet: the run goes
 *   on, and the PR opens as a draft that lists it. It never counts as done.
 * Nothing here needs the user: the run does not stop, and the user reads the calls and the misses in the PR.
 */
export type GateKind = 'must' | 'how' | 'what';

/** True once the goal is fixed and the run is hands-off. */
export const goalSet = (s: State): boolean => !!s.approvals.prd || !!s.repro || !!s.intent || (s.track === 'batch' && !!s.linear);

/** Refuse unless the condition holds. Past the goal, a `how` check passes with --call and a `what` check with --not-done; both are recorded. */
export function gate(ok: boolean, s: State, event: string, opts: Opts, message: string, fixes: string[] = [], kind: GateKind = 'must'): void {
  if (ok) return;
  if (opts.override !== undefined)
    throw new Refusal(`${message}; --override was removed`, [
      ...fixes,
      'a choice about how to build goes on with --call "<what you chose and why>"; an unmet part of the goal goes on with --not-done "<why; what was tried; the fix you propose>"',
    ]);
  const open = goalSet(s);
  const at = now();
  if (open && kind === 'how' && typeof opts.call === 'string' && opts.call.trim()) {
    (s.calls ??= []).push({ at, event, what: message, why: opts.call.trim() });
    log(s, `call: ${event}`, message, opts.call);
    return;
  }
  const notDone = opts['not-done'];
  if (open && kind === 'what' && typeof notDone === 'string' && notDone.trim()) {
    (s.notDone ??= []).push({ at, event, what: message, why: notDone.trim() });
    log(s, `not done: ${event}`, message, notDone);
    return;
  }
  const way =
    !open || kind === 'must'
      ? []
      : kind === 'how'
        ? ['or make the call yourself and go on: add --call "<what you chose and why>" (the PR lists it)']
        : ['or, only when the fix attempts are used up: add --not-done "<why; what was tried; the fix you propose>" (the run goes on and the PR opens as a draft listing it)'];
  throw new Refusal(message, [...fixes, ...way]);
}

export function planCtx(ctx: Ctx): PlanCtx {
  const plan = requirePlan(ctx);
  current = { ctx };
  return { ctx, plan, cfg: loadConfig(plan.worktree, ctx.mainRoot) };
}

/** Locked read-modify-write of state, then an optional commit of the plan dir. */
export function mutate<T>(pc: PlanCtx, commitMsg: string | undefined, fn: (s: State) => T): T {
  const r = withLock(pc.plan.dir, () => {
    const s = loadState(pc.plan.dir);
    noteCommands(s, pc.cfg);
    const from = s.stage;
    const out = fn(s);
    // The build just ended: a proof that passes from this commit on counts in Check (proofCheckProblems).
    if (from === 'execute' && s.stage === 'verify') s.buildEnd = gitTry(['rev-parse', 'HEAD'], pc.plan.worktree).out || undefined;
    // A step belongs to one stage: any change of stage clears it.
    if (s.step && s.step.stage !== s.stage) delete s.step;
    saveState(pc.plan.dir, s);
    return out;
  });
  if (commitMsg && pc.cfg.autoCommit) commitPath(pc.plan.worktree, planRelOf(pc.plan), `cairn(${pc.plan.slug}): ${commitMsg}`);
  return r;
}

export const planFile = (pc: PlanCtx, name: string) => join(pc.plan.dir, name);

/** The environment for commands the plan's config runs. CAIRN_APPROVER never reaches them (FR-33). */
export function childEnv(): NodeJS.ProcessEnv {
  const { CAIRN_APPROVER: _approver, ...rest } = process.env;
  return rest;
}

const COUNTS = /\b(?:pass(?:ed|ing)?|fail(?:ed|ing|ures?)?)\b\s*[:=]?\s*\d|\d+\s+(?:pass(?:ed|ing)?|fail(?:ed|ing|ures?)?)\b/i;

/** The last line that reports pass or fail counts (FR-36), else the last line. */
export const testSummary = (lines: string[]): string | undefined => [...lines].reverse().find((l) => COUNTS.test(l)) ?? lines.slice(-1)[0];

export const DEFAULT_TEST_TIMEOUT_MINUTES = 30;

/** HEAD, and the tracked changes outside cairn's own folders: what a test run is a run of. Untracked output (coverage, caches) is not part of it. */
function testInput(cwd: string): { head: string; edits: string } | undefined {
  const head = gitTry(['rev-parse', 'HEAD'], cwd);
  if (!head.ok) return undefined;
  const status = gitTry(['status', '--porcelain', '--untracked-files=no', '--', '.', ...PLANS_DIRS.map((d) => `:!${d}`)], cwd);
  return { head: head.out, edits: status.ok ? status.out : '?' };
}

/** The same code before and after a run. A commit of cairn's own bookkeeping (a Linear update marked sent) changes none of it. */
function sameInput(a: ReturnType<typeof testInput>, b: ReturnType<typeof testInput>, cwd: string): boolean {
  if (!a || !b) return a === b;
  return a.edits === b.edits && (a.head === b.head || gitOk(['diff', '--quiet', a.head, b.head, '--', '.', ...cairnPathspecExcludes()], cwd));
}

/** True when the last full-suite run was green on this checkout: nothing but cairn's own folders changed since, and no red run since. */
export function suiteGreenAtHead(pc: PlanCtx): boolean {
  const s = loadState(pc.plan.dir);
  return !!s.lastGreen && !s.lastRed && gitOk(['diff', '--quiet', s.lastGreen.commit, 'HEAD', '--', '.', ...cairnPathspecExcludes()], pc.plan.worktree);
}

/** True when the green run at HEAD also covers the working tree: no tracked file outside cairn's folders is edited. */
export function suiteGreenOnTree(pc: PlanCtx): boolean {
  return suiteGreenAtHead(pc) && gitOk(['diff', '--quiet', 'HEAD', '--', '.', ...cairnPathspecExcludes()], pc.plan.worktree);
}

/** The run `close` and the merge check record when the suite already passed on this code. */
export const reusedRun = (cfg: Config): TestRun | undefined => (cfg.test ? { ok: true, ran: true, cmd: cfg.test, tail: 'green on this code already, not re-run' } : undefined);

/**
 * With `testRerunOnRed`, a red run is run once more before anyone is sent to fix it: a suite that then passes on the
 * same code is flaky, not broken. A timeout or a checkout that moved is not rerun.
 */
function rerunOnRed(cfg: Config, first: TestRun, again: () => TestRun): TestRun {
  if (!cfg.testRerunOnRed || first.ok || !first.ran || first.timedOut || !first.head) return first;
  const second = again();
  return second.ok ? { ...second, flaky: first.tail, tail: `${second.tail} (flaky: failed once, passed on a rerun)` } : second;
}

export function runTests(cfg: Config, cwd: string): TestRun | undefined {
  const { test } = cfg;
  return test ? rerunOnRed(cfg, runSuite(test, cfg, cwd), () => runSuite(test, cfg, cwd)) : undefined;
}

/**
 * The quick run a lean Standard task's merge makes: `testQuick` with CAIRN_CHANGED_FILES set to the task's changed
 * paths. With no `testQuick`, or no changed files, it is the full suite.
 */
export function runQuickTests(cfg: Config, cwd: string, files: string[]): TestRun | undefined {
  if (!cfg.testQuick || !files.length) return runTests(cfg, cwd);
  const env = { CAIRN_CHANGED_FILES: files.join(' ') };
  const quick = cfg.testQuick;
  return { ...rerunOnRed(cfg, runSuite(quick, cfg, cwd, env), () => runSuite(quick, cfg, cwd, env)), quick: true };
}

export function runSuite(cmd: string, cfg: Config, cwd: string, extraEnv: Record<string, string> = {}, timeoutMinutes?: number): TestRun {
  const minutes = timeoutMinutes ?? cfg.testTimeoutMinutes ?? DEFAULT_TEST_TIMEOUT_MINUTES;
  const before = testInput(cwd);
  const r = spawnSync('sh', ['-c', cmd], { cwd, encoding: 'utf8', env: { ...childEnv(), ...extraEnv }, maxBuffer: 64 * 1024 * 1024, timeout: minutes * 60_000, killSignal: 'SIGKILL' });
  const lines = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.split('\n').map((l) => l.trim()).filter(Boolean);
  const output = lines.join('\n');
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT')
    return { ok: false, ran: true, timedOut: true, cmd, tail: `timed out after ${minutes} min (testTimeoutMinutes); the suite was stopped`, output };
  const after = testInput(cwd);
  if (!sameInput(before, after, cwd))
    return { ok: false, ran: true, cmd, tail: 'the checkout changed while the tests ran (a commit, checkout or edit), so the result belongs to no single commit; run again', output };
  return { ok: r.status === 0, ran: !r.error, cmd, tail: testSummary(lines) ?? `exit ${r.status}`, output, head: before?.head };
}

/** A hardening item is a follow-up an MVP plan leaves behind; its `where` is never empty. */
export function addHardening(s: State, item: Pick<Suggestion, 'area' | 'text' | 'where'> & { testCmd?: string }): Suggestion {
  return pushSuggestion(s, { ...item, from: 'mvp', kind: 'hardening' });
}

/** Append a suggestion (or marker) to the plan: the next `s<n>` id and the current time are filled in. */
export function pushSuggestion(s: State, partial: Omit<Suggestion, 'id' | 'at'>): Suggestion {
  const all = (s.suggestions ??= []);
  const x: Suggestion = { id: `s${all.length + 1}`, ...partial, at: now() };
  all.push(x);
  return x;
}

/** The union of the plan's task scopes: where a whole-suite failure is said to be. */
export const planScope = (s: State): string[] => {
  const all = [...new Set(allTasks(s).flatMap((t) => t.scope))];
  return all.length ? all : ['**'];
};

/** This plan's open failing-suite items: not resolved, not merged into another item. */
export function knownFailures(s: State): Suggestion[] {
  const all = s.suggestions ?? [];
  const gone = new Set(all.flatMap((x) => [x.resolves, ...(x.merges ?? [])]));
  return all.filter((x) => x.testCmd && !gone.has(`${s.slug}:${x.id}`));
}

/**
 * Refuse when the tests failed (past the goal, --not-done records it and goes on). No test command is a warning, not a refusal. Tests run before the state lock is taken.
 * At MVP a suite that ran and failed is a warning plus one hardening item per command, scoped to the task or, outside a task, the plan.
 */
export function testsGate(t: TestRun | undefined, s: State, event: string, opts: Opts, scope?: string[]): TestRun | undefined {
  if (!t) {
    log(s, `warning: ${event}`, 'no test command configured, so nothing was run');
    return undefined;
  }
  const open = knownFailures(s).find((x) => x.testCmd === t.cmd);
  if (t.ok && open) {
    pushSuggestion(s, { area: open.area, text: `Resolved ${s.slug}:${open.id}`, where: open.where, from: 'mvp', resolves: `${s.slug}:${open.id}` });
  }
  if (!t.ok && t.ran && levelOf(s) === 'mvp') {
    const text = `Tests failing: \`${t.cmd}\` → ${t.tail}`;
    if (open) open.text = text;
    else addHardening(s, { area: 'tests', text, where: scope?.length ? scope : planScope(s), testCmd: t.cmd });
    log(s, `warning: ${event}`, `tests are not green (\`${t.cmd}\` → ${t.tail}); recorded as a hardening item`);
    return t;
  }
  gate(t.ok, s, event, opts, `tests are not green (\`${t.cmd}\` → ${t.tail})${t.log ? `. Full output: ${t.log}` : ''}`, ['fix the failing tests, then retry'], 'what');
  return t;
}

/** Prepare a fresh worktree; failure is reported, not fatal. */
export function runSetup(cfg: Config, wt: string, mainRoot: string): string {
  if (!cfg.setup) return '';
  const r = spawnSync('sh', ['-c', cfg.setup], { cwd: wt, encoding: 'utf8', env: { ...childEnv(), CAIRN_MAIN_ROOT: mainRoot }, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? `\nSetup ran: ${cfg.setup}` : `\nSetup failed (\`${cfg.setup}\`, exit ${r.status}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`;
}

export function docProblems(md: string | undefined, file: string, required: readonly string[]): string[] {
  if (md === undefined) return [`${file} does not exist`];
  const p: string[] = [];
  const missing = missingSections(md, required);
  if (missing.length) p.push(`${file} is missing sections: ${missing.join(', ')}`);
  const empty = emptySections(md, required);
  if (empty.length) p.push(`${file} has empty sections: ${empty.join(', ')}`);
  return p;
}

export function recordProblems(pc: PlanCtx): string[] {
  const md = readText(planFile(pc, 'RECORD.md'));
  const p = docProblems(md, 'RECORD.md', RECORD_SECTIONS);
  if (md && wordCount(md) > RECORD_WORD_BUDGET) p.push(`RECORD.md is ${wordCount(md)} words; the budget is ${RECORD_WORD_BUDGET}`);
  return p;
}

export function ensureExcluded(mainRoot: string, pattern: string): void {
  const file = join(commonDir(mainRoot), 'info', 'exclude');
  const cur = readText(file) ?? '';
  if (!cur.split('\n').includes(pattern)) {
    mkdirSync(join(commonDir(mainRoot), 'info'), { recursive: true });
    appendFileSync(file, `${cur.endsWith('\n') || !cur ? '' : '\n'}${pattern}\n`);
  }
}

/** Keep a plan folder's lock and atomic-write temp files out of `git status`, so a crashed command never leaves the tree looking dirty. */
export function excludeScratch(mainRoot: string): void {
  for (const d of PLANS_DIRS) for (const p of [`/${d}/*/.lock/`, `/${d}/*/*.tmp`]) ensureExcluded(mainRoot, p);
}

export function template(name: string): string | undefined {
  try {
    return readText(join(pluginRoot(), 'templates', name));
  } catch {
    return undefined;
  }
}

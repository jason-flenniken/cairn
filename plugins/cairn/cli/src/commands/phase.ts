import { git, gitOk } from '../git.ts';
import { cairnPathspecExcludes } from '../paths.ts';
import { planRelOf, type Ctx } from '../locate.ts';
import { currentPhase, leftOut } from '../ready.ts';
import { levelOf, loadState, log, setStage } from '../state.ts';
import { STAGE_LABEL, type LinearConfig, type Phase, type State, type Suggestion } from '../types.ts';
import { isBatch } from '../batch.ts';
import { CliError, Refusal } from '../util.ts';
import { gate, mutate, planCtx, reusedRun, runTests, suiteGreenOnTree, testsGate, type Opts, type PlanCtx, type Result, type TestRun } from '../shared.ts';
import { linearPhaseGate, onPhaseFinished } from './linear.ts';
import { linearConfig } from '../linear.ts';
import { recordTestRun } from './brief.ts';
import { runSlow } from './slow.ts';

/** "3 new suggestions (2 tests, 1 security)" for suggestions logged since the last phase boundary. */
export function newSuggestionsText(s: State): string {
  const since = [...s.log].reverse().find((l) => l.event === 'phase finished' || (l.event === 'advanced' && l.detail === 'execute'))?.at ?? s.created;
  const fresh = (s.suggestions ?? []).filter((x: Suggestion) => !x.resolves && !x.declines && !x.blocks && x.at > since);
  if (!fresh.length) return '0 new suggestions';
  const by = new Map<string, number>();
  for (const x of fresh) by.set(x.area, (by.get(x.area) ?? 0) + 1);
  return `${fresh.length} new suggestion${fresh.length === 1 ? '' : 's'} (${[...by].map(([a, n]) => `${n} ${a}`).join(', ')})`;
}

/** True when `phase` is the plan's last unfinished one: every other phase is done. */
export const isLastPhase = (s: State, phase: Phase): boolean => s.phases.every((p) => p === phase || p.status === 'done');

/**
 * The last phase is built: it is done, and the plan moves straight to Check. The full suite and, at Polished, the
 * on-track check for this phase run there, once, instead of here and then again in Check.
 */
export function finishLastPhase(s: State, cur: Phase, cfg: LinearConfig | undefined): void {
  // A batch has no Check: the full suite runs beside its one review.
  const to = isBatch(s) ? 'review' : 'verify';
  cur.status = 'done';
  log(s, 'phase finished', `${cur.name} (the full suite runs in ${STAGE_LABEL[to]})`);
  onPhaseFinished(s, cfg);
  setStage(s, to);
  log(s, 'advanced', to);
}

/** Finish the current phase when it is built, clean and green; no human step. */
export function cmdPhase(ctx: Ctx, action: string | undefined, opts: Opts): Result {
  if (action !== 'finish') throw new CliError('usage: cairn phase finish');
  const pc = planCtx(ctx);
  const { plan } = pc;
  const pre = loadState(plan.dir);
  const phase = currentPhase(pre);
  // Merging the last task already finished the last phase and moved the plan to Check: nothing is left to do here.
  if (pre.stage === (isBatch(pre) ? 'review' : 'verify') && pre.phases.length && pre.phases.every((p) => p.status === 'done'))
    return { message: `Every phase is finished and the plan is in ${STAGE_LABEL[pre.stage]}: continue there (cairn next).`, data: { phase: null, next: null, stage: pre.stage } };
  if (pre.stage !== 'execute' || !phase) throw new Refusal(`the plan is in ${pre.stage}, with no phase to finish`, ['cairn next']);
  if (pre.paused) throw new Refusal('the plan is paused', ['cairn resume']);
  // Tasks set aside, and the ones waiting behind them, are left out: the phase finishes and the PR lists them as not done.
  const out = new Set(leftOut(pre).map((x) => x.id));
  const unfinished = phase.tasks.filter((x) => x.status !== 'done' && !out.has(x.id));
  if (unfinished.length) throw new Refusal(`phase "${phase.name}" still has unfinished tasks: ${unfinished.map((x) => x.name).join(', ')}`, ['cairn ready']);
  const dirty = git(['status', '--porcelain', '--', '.', `:!${planRelOf(plan)}`], plan.worktree);
  if (dirty) throw new Refusal(`the plan worktree has uncommitted changes outside cairn's files: ${dirty.split('\n').slice(0, 5).join(', ')}`, ['work belongs on task branches: move it into a task, or discard it']);

  // The last phase runs no suite here: Check runs it next, on the same code.
  const lastPhase = isLastPhase(pre, phase);
  // Reuse the last task's green test run when no code changed since; otherwise run the tests once.
  const head = git(['rev-parse', 'HEAD'], plan.worktree);
  const last = [...phase.tasks].filter((x) => x.testedCommit).sort((a, b) => (a.doneAt ?? '').localeCompare(b.doneAt ?? '')).pop();
  const reused = !lastPhase && !!(last?.testedCommit && last.tests && gitOk(['diff', '--quiet', last.testedCommit, head, '--', '.', ...cairnPathspecExcludes()], plan.worktree));
  const tests: TestRun | undefined = reused || lastPhase ? undefined : recordTestRun(pc, runTests(pc.cfg, plan.worktree));

  return mutate(pc, `phase finished: ${phase.name}`, (s) => {
    const cur = currentPhase(s)!;
    gate(cur.verdict?.result !== 'red', s, 'phase finish', opts, `the on-track check for "${cur.name}" is red${cur.verdict?.note ? ` (${cur.verdict.note})` : ''}`, ['fix what the report flags, then re-run `cairn evidence phase`'], 'what');
    linearPhaseGate(s, opts);
    if (lastPhase) {
      const drift = s.drift.filter((d) => !d.acked);
      const suggestions = newSuggestionsText(s);
      finishLastPhase(s, cur, linearConfig(pc.cfg));
      const driftText = drift.length ? `; ${drift.length} out-of-scope edit(s): ${drift.slice(0, 5).map((d) => d.path).join(', ')}` : '';
      return {
        message: `Phase "${cur.name}" finished: ${cur.tasks.length} tasks, ${suggestions}${driftText}; moved to ${STAGE_LABEL[s.stage]}, which runs the full suite next.`,
        data: { phase: cur.id, next: null, stage: s.stage },
      };
    }
    if (!reused) testsGate(tests, s, 'phase finish', opts);
    const testText = reused ? `tests green (${last!.tests!.split(' → ').pop()})` : tests ? `tests ${tests.ok ? 'green' : 'RED'} (${tests.tail})` : 'no test command';
    const suggestions = newSuggestionsText(s);
    const drift = s.drift.filter((d) => !d.acked);
    cur.status = 'done';
    log(s, 'phase finished', `${cur.name} (${testText})`);
    onPhaseFinished(s, linearConfig(pc.cfg));
    const following = currentPhase(s);
    let next: string;
    if (following) {
      // An overlap phase may already be built (awaiting its finish) or running: only a pending one starts here.
      if (following.status === 'pending') following.status = 'in_progress';
      // The wrap-up is over: the next phase builds with no step shown.
      if (s.step?.name === 'wrapping') delete s.step;
      next = `next phase "${following.name}"`;
    } else {
      setStage(s, 'verify');
      log(s, 'advanced', 'verify');
      next = 'moved to Check';
    }
    const driftText = drift.length ? `; ${drift.length} out-of-scope edit(s): ${drift.slice(0, 5).map((d) => d.path).join(', ')}` : '';
    return {
      message: `Phase "${cur.name}" finished: ${cur.tasks.length} tasks, ${testText}, ${suggestions}${driftText}; ${next}.`,
      data: { phase: cur.id, next: following?.id ?? null, stage: s.stage },
    };
  });
}

/**
 * Run the configured suite in the plan worktree and report it. At MVP a red run files its hardening item and the command
 * still succeeds; at the other levels a red run is only reported, because Check's own fix loop handles it. A suite that
 * already passed on this exact code is not run again unless `--fresh` asks for it.
 */
export function cmdTest(ctx: Ctx, opts: Opts): Result {
  const pc = planCtx(ctx);
  if (opts.slow) return runSlow(pc, opts);
  const reused = !opts.fresh && suiteGreenOnTree(pc) ? reusedRun(pc.cfg) : undefined;
  const tests = reused ?? recordTestRun(pc, runTests(pc.cfg, pc.plan.worktree));
  // The build command (when set) runs in the same pass; a red build is reported, like a red suite below MVP.
  const build = pc.cfg.build ? runTests({ ...pc.cfg, test: pc.cfg.build }, pc.plan.worktree) : undefined;
  const buildText = build ? ` Build ${build.ok ? 'green' : 'RED'} (\`${build.cmd}\` → ${build.tail}).` : '';
  const buildData = build ? { build: { ran: build.ran, ok: build.ok, command: build.cmd, summary: build.tail } } : {};
  return mutate(pc, undefined, (s) => {
    if (!tests) {
      testsGate(tests, s, 'check', opts);
      return { message: `No test command configured: nothing was run.${buildText}`, data: { ran: false, ...buildData } };
    }
    const mvp = levelOf(s) === 'mvp';
    // A red run below MVP is reported, not gated, on purpose: only a green run or an MVP plan goes through testsGate here.
    if (tests.ok || mvp) testsGate(tests, s, 'check', opts);
    const note = !tests.ok && mvp ? ' Recorded as a hardening item; the plan continues.' : '';
    // A red run keeps its full output out of the session: it is in a log a fix agent reads, with a few failing lines here.
    const logPath = tests.log;
    const failing = tests.failing ?? [];
    const more = logPath ? `${failing.length ? `\n${failing.map((l) => `  ${l}`).join('\n')}` : ''}\nFull output: ${logPath}` : '';
    return { message: `Tests ${tests.ok ? 'green' : 'RED'} (\`${tests.cmd}\` → ${tests.tail}).${note}${more}${more && buildText ? `\n${buildText.trim()}` : buildText}`, data: { ran: tests.ran, ok: tests.ok, command: tests.cmd, summary: tests.tail, ...(logPath ? { log: logPath, failing } : {}), ...buildData } };
  });
}

export { failingLines } from './brief.ts';

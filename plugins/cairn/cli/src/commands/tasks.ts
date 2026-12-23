import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { worktreeRoot } from '../config.ts';
import { branchExists, directCommits, git, gitOk, gitTry } from '../git.ts';
import { matchesAny } from '../glob.ts';
import { planRelOf, taskBranch, type Ctx } from '../locate.ts';
import { isCairnPath } from '../paths.ts';
import { phaseStatus } from '../plan-parse.ts';
import { allTasks, currentPhase, findTask, readySet, earlyBuild } from '../ready.ts';
import { levelOf, loadState, log, setStage } from '../state.ts';
import { STAGE_LABEL, SUBSTEPS, type State, type Substep, type Task } from '../types.ts';
import { CliError, now, Refusal } from '../util.ts';
import { builderLine, builderOf, MAX_FIX_ROUNDS, type Builder } from '../builder.ts';
import { recordTestRun, taskBrief, taskReport, writeBrief } from './brief.ts';
import { ensureExcluded, gate, mutate, planCtx, reusedRun, runQuickTests, runSetup, suiteGreenOnTree, testsGate, type Opts, type PlanCtx, type Result } from '../shared.ts';
import { changedFiles, changedLines, fastLane, runRepro } from './fix.ts';
import { syncTickets } from './linear.ts';
import { linearConfig } from '../linear.ts';
import { lockedFiles } from '../endproofs.ts';
import { finishLastPhase, isLastPhase } from './phase.ts';
import { hasDevStack, teardownDevStacks, teardownInBackground } from '../devstack.ts';

const DEFAULT_FIX_MAX_FILES = 8;
const DEFAULT_QUICK_MAX_FILES = 5;
const DEFAULT_QUICK_MAX_LINES = 150;

export function cmdReady(ctx: Ctx): Result {
  const pc = planCtx(ctx);
  const s = loadState(pc.plan.dir);
  const r = readySet(s, pc.cfg.maxParallel);
  const builder = (x: Task) => builderOf(s, x);
  const lines = [
    r.phase ? `Phase "${r.phase.name}": ${r.ready.length} ready, ${r.inProgress.length} running, ${r.waiting.length} waiting.` : 'No phase in progress.',
    ...r.ready.map((x) => `  ready: ${x.id} (${x.name}) model=${builder(x).model}${builder(x).effort ? ` effort=${builder(x).effort}` : ''}`),
    ...r.inProgress.map((x) => `  running: ${x.id} (${x.substep ?? 'implementing'}${x.fixRound ? `, fix attempt ${x.fixRound}` : ''}) at ${x.worktree}`),
    ...r.waiting.map((w) => `  waiting: ${w.task.id} on ${w.on.join(', ')}`),
  ];
  if (s.paused) lines.unshift('The plan is paused: start nothing new.');
  return {
    message: lines.join('\n'),
    data: {
      paused: !!s.paused,
      phase: r.phase?.id,
      phaseStatus: r.phase?.status,
      ready: r.ready.map((x) => ({ ...x, model: builder(x).model, builder: builder(x) })),
      inProgress: r.inProgress,
      waiting: r.waiting.map((w) => ({ id: w.task.id, on: w.on })),
    },
  };
}

export function cmdTask(ctx: Ctx, action: string | undefined, id: string | undefined, rest: string[], opts: Opts): Result {
  if (action === 'start' && !id && opts.ready) {
    const r = startReady(planCtx(ctx));
    return { message: r.message, data: { started: r.started, next: r.next } };
  }
  if (!id) throw new CliError('usage: cairn task start|step|done|merge|brief|report <task-id> … (or cairn task start --ready)');
  if (action === 'report') return taskReport(ctx, id, rest[0]);
  const pc = planCtx(ctx);
  if (action === 'start') return taskStart(pc, id, opts);
  if (action === 'step') return taskStep(pc, id, rest[0], opts);
  if (action === 'done') return taskDone(pc, id, opts);
  if (action === 'merge') return taskMerge(pc, id, opts);
  if (action === 'brief') return taskBrief(pc, id, opts);
  throw new CliError('usage: cairn task start|step|done|merge|brief|report <task-id>');
}

function taskStart(pc: PlanCtx, id: string, opts: Opts): Result {
  const { plan, ctx, cfg } = pc;
  let needsSetup = false;
  const r: Result = mutate(pc, undefined, (s) => {
    // Plans recorded on old names keep them: the task branch is new-style, the folder follows the plan folder.
    const branch = taskBranch(plan.slug, id);
    const path = join(worktreeRoot(cfg, ctx.mainRoot), `${basename(plan.worktree)}--${id}`);
    const pb = s.branch;
    const sl = findTask(s, id);
    if (!sl) throw new Refusal(`no task "${id}" in this plan`, ['cairn ready']);
    if (sl.status === 'in_progress') return { message: `Task "${sl.name}" is already running (${sl.substep}) at ${sl.worktree}.`, data: { worktree: sl.worktree, branch: sl.branch, resumed: true } };
    if (sl.status === 'done' && fastLane(s) && s.stage === 'review') {
      // A review finding reopens the fix: back to execute, keeping the repro and the task base.
      sl.status = 'pending';
      s.phases.find((p) => p.tasks.includes(sl))!.status = 'in_progress';
      setStage(s, 'execute');
      delete s.evidence.review;
      log(s, 'fix reopened', 'from review');
    }
    if (sl.status === 'done') throw new Refusal(`task "${sl.name}" is already done`);
    const early = earlyBuild(s);
    gate((s.stage === 'execute' || early) && !s.paused, s, 'task start', opts, s.paused ? 'the plan is paused' : s.stage === 'plan' ? 'the plan is in plan, and tasks start there only once plan.md is loaded and the proofs are not locked yet' : `the plan is in ${s.stage}, not execute`);
    const ready = readySet(s, cfg.maxParallel);
    const waiting = ready.waiting.find((w) => w.task.id === id);
    gate(ready.ready.some((x) => x.id === id), s, 'task start', opts, waiting ? `task "${sl.name}" is waiting on ${waiting.on.join(', ')}` : `task "${sl.name}" is not in the current phase`, ['cairn ready']);
    const base = git(['rev-parse', pb], plan.worktree);
    // The worktree is made and recorded under the lock; setup (npm ci and the like) runs after it is released.
    if (!existsSync(path)) {
      if (branchExists(branch, plan.worktree)) git(['worktree', 'add', '-q', path, branch], plan.worktree);
      else git(['worktree', 'add', '-q', '-b', branch, path, pb], plan.worktree);
      needsSetup = true;
    }
    Object.assign(sl, { status: 'in_progress', substep: 'implementing', fixRound: 0, branch, worktree: path, base: sl.base ?? base, startedAt: sl.startedAt ?? now(), ...(early ? { earlyStart: true } : {}), ...(early && s.planOnly && !sl.startedAt ? { proofsLater: true } : {}), level: sl.level ?? s.level, lean: sl.startedAt ? sl.lean : (!fastLane(s) && levelOf(s) === 'standard') || undefined });
    const phase = s.phases.find((p) => p.tasks.includes(sl))!;
    if (phase.status === 'pending') phase.status = 'in_progress';
    log(s, 'task started', sl.name);
    syncTickets(s, linearConfig(pc.cfg));
    return { message: `Started task "${sl.name}" in ${path} (branch ${branch}).`, data: { worktree: path, branch, planBranch: pb } };
  });
  ensureExcluded(ctx.mainRoot, '.claude/worktrees/');
  if (needsSetup) r.message += runSetup(cfg, String(r.data!.worktree), ctx.mainRoot);
  if (!r.data!.resumed) {
    const b = writeBrief(pc, id, 'build');
    r.message += `\nBrief: ${b.path}\n${builderLine(b.builder)}`;
    r.data = { ...r.data, brief: b.path, report: b.report, builder: b.builder };
  }
  return r;
}

function taskStep(pc: PlanCtx, id: string, step: string | undefined, opts: Opts): Result {
  if (!SUBSTEPS.includes(step as Substep)) throw new CliError(`usage: cairn task step <id> ${SUBSTEPS.join('|')}`);
  return mutate(pc, undefined, (s) => {
    const sl = findTask(s, id);
    if (!sl || sl.status !== 'in_progress') throw new Refusal(`task "${id}" is not running`, ['cairn task start ' + id]);
    if (step === 'fixing') {
      gate(sl.fixRound < MAX_FIX_ROUNDS, s, 'task fix round', opts, `task "${sl.name}" has used ${MAX_FIX_ROUNDS} fix attempts`, [`set the task aside and build the rest: cairn task step ${id} blocked --note "set aside: <why>; tried: <what>; proposed: <the fix>"`]);
      sl.fixRound++;
    }
    sl.substep = step as Substep;
    if (opts.note) sl.note = String(opts.note);
    log(s, `task ${step}`, `${sl.name}${step === 'fixing' ? ` (attempt ${sl.fixRound})` : ''}${opts.note ? `: ${opts.note}` : ''}`);
    syncTickets(s, linearConfig(pc.cfg));
    return { message: `Task "${sl.name}": ${step}${step === 'fixing' ? `, attempt ${sl.fixRound} of ${MAX_FIX_ROUNDS}` : ''}.` };
  });
}

function taskDone(pc: PlanCtx, id: string, opts: Opts): Result {
  const { plan } = pc;
  const pre = loadState(plan.dir);
  const sl = findTask(pre, id);
  if (!sl) throw new Refusal(`no task "${id}" in this plan`);
  if (sl.status !== 'in_progress' || !sl.branch) throw new Refusal(`task "${sl.name}" is not running`);
  const pb = pre.branch;
  // A changed command never runs before this check (an override needs the user's proof first).
  // Evidence is gathered before taking the lock: tests can be slow.
  const merged = branchExists(sl.branch, plan.worktree) && gitOk(['merge-base', '--is-ancestor', sl.branch, pb], plan.worktree);
  const dirty = sl.worktree && existsSync(sl.worktree) ? git(['status', '--porcelain'], sl.worktree) : '';
  const tip = branchExists(sl.branch, plan.worktree) ? git(['rev-parse', '--short', sl.branch], plan.worktree) : undefined;
  const commits = tip && sl.base ? Number(git(['rev-list', '--count', `${sl.base}..${sl.branch}`], plan.worktree)) : 0;
  const planDirty = git(['status', '--porcelain', '--', '.', `:!${planRelOf(plan)}`], plan.worktree);
  const checkable = merged && !dirty && !planDirty;
  // A lean Standard task runs `testQuick` on its changed files when one is set; the full suite runs at phase finish.
  const quickFiles = sl.lean && pc.cfg.testQuick && sl.base ? changedFiles(plan.worktree, plan.slug, sl.base, pb) : [];
  // Without `testQuick`, an MVP or Standard merge leaves the suite to the phase end (Polished runs it at every merge).
  const deferTests = checkable && !!pc.cfg.test && !pc.cfg.testQuick && levelOf(pre) !== 'polished' && !fastLane(pre);
  // The fix track adds: the repro now passes, and the fix stays small (FR-25). Both are checked even when an
  // override waives the checks above: the repro whenever the task is merged, the size whenever there is a base.
  // The size counts the task branch and the plan branch from the task base, so commits made beside the task count.
  const fix = fastLane(pre);
  const quick = pre.track === 'quick';
  const heads = [pb, ...(tip ? [sl.branch] : [])];
  const changed = fix && sl.base ? new Set(heads.flatMap((h) => changedFiles(plan.worktree, plan.slug, sl.base!, h))).size : 0;
  const maxFiles = quick ? (pc.cfg.quickMaxFiles ?? DEFAULT_QUICK_MAX_FILES) : (pc.cfg.fixMaxFiles ?? DEFAULT_FIX_MAX_FILES);
  const maxLines = pc.cfg.quickMaxLines ?? DEFAULT_QUICK_MAX_LINES;
  const lines = quick && sl.base ? Math.max(...heads.map((h) => changedLines(plan.worktree, plan.slug, sl.base!, h))) : 0;
  const sizeGate = (s: State) => {
    if (quick) {
      const grew = ['this is bigger than a quick change: cairn escalate turns it into a feature plan, keeping the work'];
      gate(changed <= maxFiles, s, 'task done', opts, `the change touched ${changed} files; a quick change may touch at most ${maxFiles}`, grew, 'how');
      gate(lines <= maxLines, s, 'task done', opts, `the change is ${lines} lines outside tests; a quick change may be at most ${maxLines}`, grew, 'how');
    } else if (fix) gate(changed <= maxFiles, s, 'task done', opts, `the fix changed ${changed} files; a fix may change at most ${maxFiles}`, ['this is bigger than a fix: cairn escalate turns it into a feature plan, keeping the work'], 'how');
  };
  // Asked before the tests run, on a copy, so a refusal over size costs no test run. The call is recorded below, once.
  if (checkable) sizeGate(structuredClone(pre));
  // A suite that is already green on exactly this code is not run again.
  const reused = checkable && !deferTests && suiteGreenOnTree(pc) ? reusedRun(pc.cfg) : undefined;
  const tests = reused ?? (checkable && !deferTests ? recordTestRun(pc, runQuickTests(pc.cfg, plan.worktree, quickFiles), id) : undefined);
  // Only a full-suite run is kept as the tested commit: phase finish reuses it, and a quick run must not stand in for the suite.
  const testedCommit = reused ? git(['rev-parse', 'HEAD'], plan.worktree) : tests?.quick ? undefined : tests?.head;
  const repro = fix && !quick && merged && pre.repro ? runRepro(pre.repro.cmd, plan.worktree, pc.cfg) : undefined;
  // Files the task changed, from its base to its branch: this catches edits made through Bash, which the edit hook never sees (FR-41).
  const outside = tip && sl.base ? changedFiles(plan.worktree, plan.slug, sl.base, sl.branch).filter((f) => !matchesAny(f, sl.scope)) : [];
  // Work committed straight onto the plan branch inside the task's scope, since the task base. Merge commits are
  // skipped (a task merge is the normal path) and so is cairn's own state under docs/cairn/ (or legacy docs/sdlc/).
  // The fix track is exempt: it has its own size limit, which counts plan-branch commits.
  const stray = sl.base && !fix ? directCommits(plan.worktree, sl.base, pb).filter((c) => c.files.some((f) => !isCairnPath(f) && matchesAny(f, sl.scope))) : [];
  const r = mutate(pc, `task done: ${sl.name}`, (s) => {
    const cur = findTask(s, id)!;
    gate(!dirty, s, 'task done', opts, `the task worktree has uncommitted changes`, [`commit or discard them in ${cur.worktree}`]);
    gate(commits > 0, s, 'task done', opts, `${cur.branch} has no commits since the task started`, ['the implementer commits its work on the task branch, in the task worktree']);
    gate(!planDirty, s, 'task done', opts, `the plan worktree has uncommitted changes outside cairn's files: ${planDirty.split('\n').slice(0, 5).join(', ')}`, ['work belongs on task branches: move it into a task, or discard it']);
    gate(!stray.length, s, 'task done', opts, `commits for task "${cur.name}" were made directly on ${pb}: ${stray.map((c) => c.sha).join(', ')}`, [`move these commits to the task branch (git cherry-pick them onto ${cur.branch}, then reset ${pb} to before them), then merge the task branch with --no-ff`]);
    gate(merged, s, 'task done', opts, `${cur.branch} is not merged into ${pb}`, [`git -C ${plan.worktree} merge --no-ff ${cur.branch}`]);
    if (!deferTests) testsGate(tests ?? (checkable ? undefined : { ok: false, ran: false, cmd: pc.cfg.test ?? '(none)', tail: 'not run' }), s, 'task done', opts, cur.scope);
    if (fix && !quick) gate(repro?.outcome === 'passes', s, 'task done', opts, repro ? `the repro still fails (\`${s.repro?.cmd}\` → ${repro.detail})` : 'the repro was not run: the task is not merged', ['fix the bug so the repro command exits 0'], 'what');
    sizeGate(s);
    for (const path of outside)
      if (!s.drift.some((d) => d.path === path && !d.acked)) {
        s.drift.push({ path, at: now(), reason: `changed outside task "${cur.name}" scope (found at task done)`, task: cur.id });
        log(s, 'drift', path);
      }
    Object.assign(cur, { status: 'done', substep: undefined, doneAt: now(), tip, tests: tests ? `${tests.quick ? 'quick: ' : ''}${tests.cmd} → ${tests.tail}` : undefined, testedCommit: tests?.ok ? testedCommit : undefined });
    const phase = s.phases.find((p) => p.tasks.some((x) => x.id === id))!;
    phase.status = phaseStatus(phase, phase.status);
    // The fix track has no phase stop: the single phase is done with its task.
    if (fastLane(s) && phase.status === 'awaiting_approval') phase.status = 'done';
    log(s, 'task done', cur.name);
    syncTickets(s, linearConfig(pc.cfg));
    const left = phase.tasks.filter((x) => x.status !== 'done').length;
    // The last task of the last phase moves the plan to Check, which runs the full suite and the on-track check there.
    // Anything the phase end would still settle (a set-aside task, open Linear changes, a red on-track check) leaves it for `cairn phase finish`.
    const toCheck = !fastLane(s) && phase.status === 'awaiting_approval' && currentPhase(s) === phase && isLastPhase(s, phase) &&
      !s.paused && !phase.tasks.some((x) => x.substep === 'blocked') && phase.verdict?.result !== 'red' && !(s.linear?.changes ?? []).some((c) => !c.handled);
    if (toCheck) finishLastPhase(s, phase, linearConfig(pc.cfg));
    const built = toCheck
      ? `Every task is built: the plan moved to ${STAGE_LABEL[s.stage]}, which runs the full suite next.${outOfScope(s)}`
      : fastLane(s) ? 'The fix is built: `cairn advance` to review.' : currentPhase(s) === phase ? `Phase "${phase.name}" is built: run \`cairn phase finish\`.` : `Phase "${phase.name}" is built; it finishes after the earlier phases.`;
    return {
      message: `Task "${cur.name}" done${tests ? ` (${tests.quick ? 'quick tests' : 'tests'}: ${tests.tail})` : deferTests ? ' (tests left to the phase end)' : ' (no test command configured: nothing was run)'}. ${left ? `${left} task(s) left in phase "${phase.name}".` : built}`,
      data: { phaseComplete: !left, stage: s.stage },
    };
  });
  // Clean up the task worktree and branch once its work is in the plan branch. A local dev stack the task started
  // goes first: once the folder is gone, nothing can find it to stop it.
  // Stopping a stack takes a while and nothing later needs it gone, so it runs detached, with the removals after it.
  if (merged && sl.worktree && existsSync(sl.worktree) && hasDevStack(sl.worktree) && process.env.CAIRN_SYNC_TEARDOWN !== '1') {
    teardownInBackground(sl.worktree, [
      ['git', '-C', plan.worktree, 'worktree', 'remove', sl.worktree],
      ['git', '-C', plan.worktree, 'branch', '-d', sl.branch],
    ]);
    r.message += "\nStopping the task's local stack and removing its worktree in the background.";
    return r;
  }
  if (merged && sl.worktree && existsSync(sl.worktree)) {
    for (const line of teardownDevStacks(sl.worktree)) r.message += `\n${line}`;
    gitOk(['worktree', 'remove', sl.worktree], plan.worktree);
  }
  if (merged) gitOk(['branch', '-d', sl.branch], plan.worktree);
  return r;
}

/** " 1 out-of-scope edit(s): README.md" for edits not reviewed yet; empty when there are none. */
function outOfScope(s: State): string {
  const drift = s.drift.filter((d) => !d.acked);
  return drift.length ? ` ${drift.length} out-of-scope edit(s): ${drift.slice(0, 5).map((d) => d.path).join(', ')}.` : '';
}

const DOCS_ROOTS = ['docs/cairn/', 'docs/sdlc/'];

/**
 * The cheap `task done` checks, run before `task merge` touches the plan branch, so a refusal leaves no merge commit behind:
 * the task worktree is clean, the task branch has commits, the plan worktree has no stray edits, and no commit for the task
 * went straight onto the plan branch. The first problem found is refused. Tests are the only check left for after the merge.
 */
function preMergeChecks(pc: PlanCtx, pre: State, sl: Task, opts: Opts): void {
  const { plan } = pc;
  const pb = pre.branch;
  if (pre.paused) throw new Refusal('the plan is paused: let running steps finish', ['/cairn:resume continues']);
  // A proof must be seen failing on the plan branch before any of the build lands there.
  if (earlyBuild(pre))
    throw new Refusal(`task "${sl.name}" can't merge yet: the proofs are not locked`, ['once the proofs are written and seen failing (cairn plan load, cairn prove), cairn advance locks them; the task merges after that']);
  // Started before its proofs existed: its builder never saw them, so they run in its worktree before it lands.
  if (sl.proofsLater)
    throw new Refusal(`task "${sl.name}" started before its proofs were written and has not run them`, [
      `run them in its worktree: cd ${sl.worktree ?? '<task worktree>'} && cairn prove --here --task ${sl.id} (in the background); a red proof that is not "expected for now" goes back to the builder as a fix round, then merge`,
    ]);
  // Proofs are add-only after the plan approval: a task that edits or deletes a locked proof file does not merge.
  const locked = lockedFiles(pre.endProofs);
  const touched = locked.length && branchExists(sl.branch!, plan.worktree) ? git(['diff', '--name-only', `${pre.branch}...${sl.branch}`, '--', ...locked], plan.worktree).split('\n').filter(Boolean) : [];
  if (touched.length)
    throw new Refusal(`task "${sl.name}" changes locked proof files: ${touched.join(', ')}. Proofs are add-only once the build starts`, [
      `restore them on the task branch: git -C ${sl.worktree ?? '<task worktree>'} checkout ${pre.branch} -- ${touched.join(' ')}, then commit`,
      'a new check goes in a new file, added after the merge with cairn prove add',
      'if a proof itself is wrong: leave it as it is, add the corrected check beside it (cairn prove add), and name the wrong one with --not-done where its red result is checked; only the user changes the goal',
    ]);
  const owner = pre.lastRed?.task ? findTask(pre, pre.lastRed.task) : undefined;
  if (pre.lastRed && owner && owner.id !== sl.id && owner.status !== 'done' && owner.substep !== 'blocked') {
    const other = owner.name;
    throw new Refusal(`the plan branch is red from task ${other}'s merge: fix that first`, [`finish "${other}" (its fix brief carries the failing run), then merge this task`, `Full output: ${pre.lastRed.log}`]);
  }
  const dirty = sl.worktree && existsSync(sl.worktree) ? git(['status', '--porcelain'], sl.worktree) : '';
  if (dirty) throw new Refusal('the task worktree has uncommitted changes', [`commit or discard them in ${sl.worktree}`]);
  const commits = sl.base ? Number(git(['rev-list', '--count', `${sl.base}..${sl.branch}`], plan.worktree)) : 0;
  if (commits <= 0) throw new Refusal(`${sl.branch} has no commits since the task started`, ['the implementer commits its work on the task branch, in the task worktree']);
  const planDirty = git(['status', '--porcelain', '--', '.', `:!${planRelOf(plan)}`], plan.worktree);
  if (planDirty)
    throw new Refusal(`the plan worktree has uncommitted changes outside cairn's files: ${planDirty.split('\n').slice(0, 5).join(', ')}`, ['work belongs on task branches: move it into a task, or discard it']);
  const stray = sl.base && !fastLane(pre) ? directCommits(plan.worktree, sl.base, pb).filter((c) => c.files.some((f) => !isCairnPath(f) && matchesAny(f, sl.scope))) : [];
  if (stray.length)
    throw new Refusal(`commits for task "${sl.name}" were made directly on ${pb}: ${stray.map((c) => c.sha).join(', ')}`, [`move these commits to the task branch (git cherry-pick them onto ${sl.branch}, then reset ${pb} to before them), then merge the task branch with --no-ff`]);
}

/** Merge the task branch into the plan branch (--no-ff), settle plan-file conflicts, then run `task done`. */
function taskMerge(pc: PlanCtx, id: string, opts: Opts): Result {
  const { plan } = pc;
  const pre = loadState(plan.dir);
  const sl = findTask(pre, id);
  if (!sl) throw new Refusal(`no task "${id}" in this plan`);
  if (sl.status !== 'in_progress' || !sl.branch) throw new Refusal(`task "${sl.name}" is not running`, ['cairn task start ' + id]);
  const pb = pre.branch;
  if (!branchExists(sl.branch, plan.worktree)) throw new Refusal(`branch ${sl.branch} does not exist`);
  preMergeChecks(pc, pre, sl, opts);
  if (sl.substep !== 'merging')
    mutate(pc, undefined, (s) => {
      findTask(s, id)!.substep = 'merging';
      log(s, 'task merging', sl.name);
    });
  let note: string;
  let didMerge = false;
  if (!gitOk(['merge-base', '--is-ancestor', sl.branch, pb], plan.worktree)) {
    if (git(['rev-parse', '--abbrev-ref', 'HEAD'], plan.worktree) !== pb) throw new Refusal(`the plan worktree is not on ${pb}`, [`git -C ${plan.worktree} switch ${pb}`]);
    const m = gitTry(['merge', '--no-ff', sl.branch, '-m', `merge task ${id}`], plan.worktree);
    let kept = '';
    if (!m.ok) {
      const files = gitTry(['diff', '--name-only', '--diff-filter=U'], plan.worktree).out.split('\n').filter(Boolean);
      const planOnly = files.length > 0 && files.every((f) => DOCS_ROOTS.some((d) => f.startsWith(d)));
      if (!planOnly) {
        // Leave nothing half-merged: no MERGE_HEAD, so the fixer starts from a clean plan worktree.
        gitTry(['merge', '--abort'], plan.worktree);
        if (!files.length) throw new Refusal(`merging ${sl.branch} into ${pb} failed: ${m.out.split('\n').slice(-2).join(' ')}`);
        mutate(pc, undefined, (s) => {
          findTask(s, id)!.mergeConflict = files;
          log(s, 'task merge conflict', `${sl.name}: ${files.join(', ')}`);
        });
        throw new Refusal(`merging task "${sl.name}" conflicts in: ${files.join(', ')}`, [
          `dispatch a Fix · merge implementer with \`cairn task brief ${id} --role fix\`: merge ${pb} into ${sl.branch} in ${sl.worktree}, resolve, commit; then cairn task merge ${id} again`,
        ]);
      }
      for (const f of files) {
        if (gitTry(['checkout', '--ours', '--', f], plan.worktree).ok) git(['add', '--', f], plan.worktree);
        else git(['rm', '-q', '--', f], plan.worktree);
      }
      git(['commit', '-q', '--no-edit'], plan.worktree);
      kept = ` Kept the plan's side of ${files.length} plan file${files.length === 1 ? '' : 's'} that conflicted.`;
    }
    note = `Merged ${sl.branch} into ${pb}.${kept}`;
    didMerge = true;
  } else note = `${sl.branch} was already merged into ${pb}.`;
  if (sl.mergeConflict)
    mutate(pc, undefined, (s) => {
      delete findTask(s, id)!.mergeConflict;
    });
  let r: Result;
  try {
    r = taskDone(pc, id, opts);
  } catch (e) {
    // Red tests after the merge: the merge stays on the plan branch; the fix is committed on the task branch (a commit made
    // straight on the plan branch would be refused by the next merge as a stray commit).
    if (e instanceof Refusal && didMerge && e.message.startsWith('tests are not green'))
      throw new Refusal(e.message, [`the merge stays in place: ${sl.branch} is merged into ${pb}. In ${sl.worktree}, merge ${pb} into ${sl.branch}, fix and commit there, then run cairn task merge ${id} again`, ...e.fixes]);
    throw e;
  }
  const next = startReady(pc);
  return { ...r, message: `${note}\n${r.message}${next.message ? `\n${next.message}` : ''}`, data: { ...r.data, merged: true, started: next.started, next: next.next } };
}

/**
 * Start every task that is ready now, one `Start:` line each (id, brief, builder), and a `Next:` line for the main
 * session: dispatch the builders, wait for the running tasks, or read the next procedure. Used by `cairn task merge`
 * (so a merge also starts what it unblocked) and by `cairn task start --ready`.
 */
export function startReady(pc: PlanCtx): { message: string; started: string[]; next: string } {
  const s = loadState(pc.plan.dir);
  const ready = readySet(s, pc.cfg.maxParallel).ready;
  const lines: string[] = [];
  const started: string[] = [];
  for (const t of ready) {
    try {
      const r = taskStart(pc, t.id, {});
      if (r.data?.brief) {
        lines.push(`Start: ${t.id} (${t.name}) — Brief: ${r.data.brief} — ${builderLine(r.data.builder as Builder)}`);
        started.push(t.id);
      }
    } catch (e) {
      lines.push(`Could not start ${t.id}: ${(e as Error).message}`);
    }
  }
  const after = loadState(pc.plan.dir);
  const running = allTasks(after).filter((x) => x.status === 'in_progress' && x.substep !== 'blocked' && !started.includes(x.id));
  const next = after.paused
    ? 'Next: the plan is paused: start nothing new (procedures/execute-cases.md, "The plan is paused")'
    : started.length
      ? `Next: dispatch an implementer for each Start line (its model and effort, "Build · <task name>", prompt "Brief: <path>. Plugin root: <root>."), in one message`
      : after.stage === 'execute' && running.length
        ? 'Next: wait for the running tasks (end the turn, no message)'
        : 'Next: cairn next --json';
  return { message: [...lines, next].join('\n'), started, next };
}

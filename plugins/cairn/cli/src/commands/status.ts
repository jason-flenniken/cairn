import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { configWarning, loadConfig } from '../config.ts';
import { commonDir, git, landedState, prCacheFile, readingOnce } from '../git.ts';
import { PLAN_PREFIXES, parseBranch, planRef, planRelIn, planRelOf, resolvePlanDir, type Ctx } from '../locate.ts';
import { OVERVIEW_REL } from '../memory.ts';
import { modActive } from '../proof.ts';
import { levelLabel, nextFor, prLabel, stepText, summary, timingText, type IndexRow } from '../render.ts';
import { levelOf, loadState, parseState, saveState, stageTimes } from '../state.ts';
import { scopesOverlap } from '../glob.ts';
import type { Phase, State } from '../types.ts';
import { hashText, pluginRoot, readText, Refusal, withLock } from '../util.ts';
import { refreshMemory } from './memory.ts';
import { formatUsage, planUsage } from '../usage.ts';
import { restack } from './merge.ts';
import { prdEditedSinceApproval, readyCheck, readyFor } from './stages.ts';
import { collectSuggestions, openSuggestionCount, type ListedSuggestion } from './suggest.ts';
import { isFoundational, linearConfig, takenIssues, ticketsOf } from '../linear.ts';
import { allTasks } from '../ready.ts';
import { branchReviewerOf, taskReviewOf } from '../builder.ts';
import { pendingCount } from './linear.ts';
import { approvedPage, copyStanding, visualPage } from './visual.ts';
import { unsettledSafe, unsettledText } from './settle.ts';
import { prRefOf, targetOf } from '../target.ts';
import { finishedPlans, historyOf, type PlanHistory } from '../../../hooks/mod/estimate.ts';
import { knownFailures, mutate, planCtx, planFile, type Opts, type PlanCtx, type Result } from '../shared.ts';

export function listPlans(ctx: Ctx): IndexRow[] {
  const refs = git(['for-each-ref', '--format=%(refname:short)', ...PLAN_PREFIXES.map((p) => `refs/heads/${p}`)], ctx.top).split('\n').filter(Boolean);
  const rows: IndexRow[] = [];
  for (const b of refs) {
    const slug = parseBranch(b).slug;
    if (!slug) continue;
    const ref = planRef(slug, ctx.worktrees, b);
    try {
      const rel = resolvePlanDir(slug, { ref: b, cwd: ctx.top });
      const raw = ref.dir && existsSync(join(ref.dir, 'state.json')) ? readFileSync(join(ref.dir, 'state.json'), 'utf8') : git(['show', `${b}:${rel}/state.json`], ctx.top);
      const state = parseState(raw);
      if (state.branch !== b) continue; // a hand-made branch sharing a plan's slug
      rows.push({ state, live: !!ref.dir, worktree: ref.worktree, dir: ref.dir ?? join(ctx.mainRoot, resolvePlanDir(slug, { root: ctx.mainRoot }) ?? rel ?? planRelIn(slug, ctx.mainRoot)) });
    } catch {
      // A branch without plan state is not a cairn plan.
    }
  }
  return rows;
}

/**
 * One line per other active plan whose not-yet-done tasks share files with this plan's: they will likely conflict at
 * merge time. Never throws: a plan that can't be read is skipped.
 */
export function crossPlanScopeWarnings(ctx: Ctx, slug: string, phases: Phase[]): string[] {
  const mine = phases.flatMap((p) => p.tasks).filter((t) => t.status !== 'done').flatMap((t) => t.scope);
  if (!mine.length) return [];
  const out: string[] = [];
  try {
    for (const row of listPlans(ctx)) {
      if (row.state.slug === slug || row.state.stage === 'closed') continue;
      const theirs = row.state.phases.flatMap((p) => p.tasks).filter((t) => t.status !== 'done').flatMap((t) => t.scope);
      const glob = mine.find((g) => scopesOverlap([g], theirs));
      if (glob) out.push(`${glob} is also in plan ${row.state.slug} (${row.state.stage}): expect a merge conflict; order them or split the file`);
    }
  } catch {
    // Status never fails over another plan's state.
  }
  return out;
}

/** The plan a stacked plan sits on, by slug: its state and where it is checked out. Undefined when no plan branch of that slug can be read. */
export function stackBase(ctx: Ctx, slug: string): IndexRow | undefined {
  try {
    return listPlans(ctx).find((r) => r.state.slug === slug);
  } catch {
    return undefined;
  }
}

/** Whether the cairn mod's heartbeat is fresh, so procedures can pick the menu or the terminal path. */
const modIsActive = (ctx: Ctx): boolean => modActive(commonDir(ctx.mainRoot));

export function warnings(pc: PlanCtx, s: State): string[] {
  const w: string[] = [];
  const prd = readText(planFile(pc, 'prd.md'));
  if (prdEditedSinceApproval(s, prd)) w.push('prd.md changed after it was approved: the pull request stays a draft until the user approves the PRD again');
  const plan = readText(planFile(pc, 'plan.md'));
  if (s.planHash && plan && hashText(plan) !== s.planHash) w.push('plan.md changed after it was loaded: run `cairn plan load --replan` or revert it');
  const open = s.drift.filter((d) => !d.acked);
  if (open.length) w.push(`${open.length} file(s) changed outside the plan's scope`);
  const cw = configWarning(pc.plan.worktree);
  if (cw) w.push(cw);
  try {
    linearConfig(pc.cfg);
  } catch (e) {
    w.push((e as Error).message);
  }
  w.push(...crossPlanScopeWarnings(pc.ctx, s.slug, s.phases));
  const changes = s.linear?.changes?.filter((c) => !c.handled).length ?? 0;
  if (changes) w.push(`Linear: ${changes} change${changes === 1 ? '' : 's'} to decide before the phase can finish (cairn linear status)`);
  return w;
}

/**
 * Where the pull request of a plan at learn or closed stands; undefined before that, or when nothing can tell.
 * Display only: close never waits on it. Asks `gh` (cached) when local history cannot tell, so only `cairn status` calls this.
 */
function prStanding(ctx: Ctx, s: State, cwd: string, planRel: string): 'open' | 'merged' | 'closed' | undefined {
  if (s.stage !== 'learn' && s.stage !== 'closed') return undefined;
  const at = landedState(cwd, prRefOf(s), targetOf(s), planRel, prCacheFile(ctx.mainRoot));
  return at === 'unknown' ? undefined : at;
}

/**
 * Each task's name mapped to the keys of the plan's issues (not released) whose requirements it covers, in the order the plan
 * pulled them in. Undefined when the plan pulled in no Linear issues.
 */
export function taskIssuesOf(s: State): Record<string, string[]> | undefined {
  const l = s.linear;
  if (!l || !l.issues.length) return undefined;
  const taken = takenIssues(l);
  // A plan loaded with one ticket per task names it; an older plan matches the requirements each task covers.
  if (allTasks(s).some((t) => t.issue)) return Object.fromEntries(allTasks(s).map((t) => [t.name, ticketsOf(t)]));
  return Object.fromEntries(allTasks(s).map((t) => [t.name, taken.filter((i) => i.requirements?.some((r) => t.covers.includes(r))).map((i) => i.key)]));
}

/** The Linear fields a plan row carries: its task-to-issue keys and its epic. A plan without Linear issues carries neither. */
function linearRowFields(s: State): { taskIssues?: Record<string, string[]>; epic?: string; linearDue?: number } {
  const n = pendingCount(s);
  const taskIssues = taskIssuesOf(s);
  if (!taskIssues) return n ? { linearDue: n } : {};
  return { taskIssues, ...(s.linear?.epic ? { epic: s.linear.epic } : {}), ...(n ? { linearDue: n } : {}) };
}

/** Status never fails over a Linear setting: a bad value shows as a warning (the Linear commands refuse with the fix). */
function foundationalSafe(s: State, pc: PlanCtx): boolean {
  try {
    return isFoundational(s.linear, linearConfig(pc.cfg));
  } catch {
    return false;
  }
}

/**
 * A row's `ready` and `needsUser`: the human is wanted when a document waits, or the plan is asking or at its approval stop.
 * The check gets the same full plan context `cairn status` and `cairn approve` build, so the menu and pane (which read this
 * listing) offer exactly the stops the approval accepts. `readyError` says why the check itself failed.
 */
function readyRow(r: { state: State; worktree?: string; dir: string }, ctx: Ctx) {
  let pc: PlanCtx | undefined;
  let unread: string | undefined;
  try {
    pc = r.worktree ? { ctx, plan: { slug: r.state.slug, worktree: r.worktree, dir: r.dir }, cfg: loadConfig(r.worktree, ctx.mainRoot) } : undefined;
  } catch (e) {
    // One plan's unreadable config says so on its own row; the other plans still list.
    unread = (e as Error).message;
  }
  const { ready, error } = pc ? readyCheck(pc) : { ready: undefined, error: unread };
  const st = r.state.step;
  const asked = st !== undefined && st.stage === r.state.stage && (st.name === 'approving' || st.name === 'asking');
  return { ready, ...(error ? { readyError: error } : {}), needsUser: ready !== undefined || asked, ...(pc ? { maxParallel: pc.cfg.maxParallel } : {}) };
}

/**
 * The ids of a plan's tasks that get their own review: the pane's task cards show a review step only for those. A task
 * not started yet is read as it will be when it starts (lean at Standard).
 */
const reviewedTasks = (s: State): string[] =>
  allTasks(s).filter((t) => taskReviewOf(t.startedAt ? t : { ...t, level: levelOf(s), lean: levelOf(s) === 'standard' }).review).map((t) => t.id);

/**
 * What the repository's finished plans say about how long one takes, for each level an open plan has: the pane's
 * "PR in roughly …" and "usually …". Undefined with no open feature plan, or too few finished ones.
 */
function historyByLevel(rows: IndexRow[], ctx: Ctx): Record<string, PlanHistory> | undefined {
  const levels = new Set(rows.filter((r) => r.state.stage !== 'closed' && r.state.track === 'feature').map((r) => levelOf(r.state)));
  if (!levels.size) return undefined;
  // An unreadable config stops the commands that need it, not a list of plans: the estimate's own default stands in.
  let maxParallel: number | undefined;
  try {
    maxParallel = loadConfig(ctx.top, ctx.mainRoot).maxParallel;
  } catch {
    maxParallel = undefined;
  }
  const finished = finishedPlans(rows.map((r) => r.state));
  const found = [...levels].flatMap((level) => {
    const h = historyOf(finished, level, maxParallel);
    return h ? [[level, h] as const] : [];
  });
  return found.length ? Object.fromEntries(found) : undefined;
}

/**
 * The plan state as `status --json` shows it: no log, no follow-up list (the counts are `suggestionCounts`) and no payload on
 * the Linear outbox entries (`cairn linear pending` has them). `--full` keeps everything.
 */
const slimState = (s: State, keepLog = false): State => {
  const { log: logLines, suggestions: _suggestions, linear, ...rest } = s;
  return {
    ...rest,
    ...(keepLog ? { log: logLines } : {}),
    ...(linear ? { linear: { ...linear, outbox: linear.outbox.map(({ payload: _payload, ...w }) => w) } } : {}),
  } as State;
};

/** What the follow-up list holds, for the slim state that no longer carries it. */
const suggestionCounts = (s: State, open: number, hardening: number) => ({ logged: (s.suggestions ?? []).length, open, hardening });

/** A `status --all` row's state: the pane reads its log, so the log stays; the follow-ups and the outbox payloads go. */
const slimRow = (s: State): State => slimState(s, true);

/** How long a closed plan's row keeps its log: the session that closed it still shows its history. */
const CLOSED_LOG_MS = 24 * 60 * 60_000;

/**
 * A closed plan's row. Closed plans only pile up, and Claude Code cuts what a mod's process prints at 4 MiB, so a row
 * carries what the list and the pane show of one and no more: its tasks by name, and its log only while `keepLog`.
 */
const closedRow = (s: State, keepLog: boolean) => ({
  schema: s.schema, slug: s.slug, title: s.title, track: s.track, level: s.level, cairnVersion: s.cairnVersion,
  branch: s.branch, base: s.base, target: s.target, created: s.created, updated: s.updated, stage: s.stage, paused: s.paused,
  approvals: s.approvals, milestone: s.milestone, pullRequest: s.pullRequest, notDone: s.notDone, step: s.step,
  phases: s.phases.map((p) => ({ id: p.id, name: p.name, status: p.status, tasks: p.tasks.map((t) => ({ id: t.id, name: t.name, status: t.status })) })),
  ...(keepLog ? { log: s.log } : {}),
});

/** A row's state as `status --all --json` prints it. Unchecked tickets are no reason to keep a log: a repo can leave every plan's unchecked. */
const rowState = (s: State, prOpen: boolean) =>
  s.stage === 'closed' ? closedRow(s, prOpen || Date.now() - Date.parse(s.updated) < CLOSED_LOG_MS) : slimRow(s);

export const cmdStatus = (ctx: Ctx, opts: Opts): Result => readingOnce(() => statusOf(ctx, opts));

function statusOf(ctx: Ctx, opts: Opts): Result {
  if (opts.all || !ctx.plan) {
    const rows = listPlans(ctx);
    const active = rows.filter((r) => r.state.stage !== 'closed');
    const due = unsettledSafe(ctx);
    const outcomes = new Map(due.map((u) => [u.plan.slug, u.outcome]));
    const shown = rows.map((r) => {
      const pr = prStanding(ctx, r.state, r.worktree ?? ctx.top, relative(r.worktree ?? ctx.mainRoot, r.dir));
      const outcome = outcomes.get(r.state.slug);
      const label = prLabel(pr, outcome === 'merged');
      return { ...r, prOpen: pr === 'open', ...(label ? { prLabel: label } : {}), ...(outcome ? { ticketsDue: outcome } : {}) };
    });
    const lines = rows.length
      ? shown.map((r) => `${r.state.stage === 'closed' ? '✓' : r.state.paused ? '⏸' : '•'} ${summary(r.state, r.prLabel)}\n    next: ${nextFor(r.state).text}${r.worktree ? '' : ' (not checked out)'}`)
      : ['No plans yet. Start one with /cairn:new.'];
    const openSuggestions = openSuggestionCount(ctx);
    const check = unsettledText(due);
    const history = historyByLevel(rows, ctx);
    return { message: `${active.length} active plan(s).\n${lines.join('\n')}${check ? `\n${check} Follow: ${procedurePath('linear-settle')}` : ''}`, data: { plans: shown.map((r) => ({ ...r, state: opts.full ? r.state : rowState(r.state, r.prOpen), next: nextFor(r.state), stepText: stepText(r.state), level: levelOf(r.state), levelLabel: levelLabel(r.state), timing: stageTimes(r.state), ...linearRowFields(r.state), openSuggestions, ...(r.state.stage === 'closed' ? {} : { reviewed: reviewedTasks(r.state) }), ...readyRow(r, ctx) })), ...(history ? { history } : {}), modActive: modIsActive(ctx), openSuggestions, ...settleData(due) } };
  }
  const pc = planCtx(ctx);
  const s = loadState(pc.plan.dir);
  const w = warnings(pc, s);
  const next = nextFor(s);
  const pr = prStanding(ctx, s, pc.plan.worktree, planRelOf(pc.plan));
  const prOpen = pr === 'open';
  const due = unsettledSafe(ctx, 'recent', s.slug);
  const label = prLabel(pr, due[0]?.outcome === 'merged');
  const check = unsettledText(due);
  let listed: ListedSuggestion[] = [];
  try {
    listed = collectSuggestions(ctx);
  } catch {
    // An unreadable follow-up listing leaves the counts and the grouping empty.
  }
  const openSuggestions = listed.filter((x) => x.open && !x.hardening).length;
  const hardeningItems = listed.filter((x) => x.open && x.hardening).length;
  // This plan's open hardening items by area; `hardeningItems` above spans every plan.
  const hardeningByArea: Record<string, number> = {};
  for (const x of listed) if (x.slug === s.slug && x.open && x.hardening) hardeningByArea[x.area] = (hardeningByArea[x.area] ?? 0) + 1;
  const timing = stageTimes(s);
  const usage = planUsage(commonDir(ctx.mainRoot), s.slug);
  // Who reviews the branch, and the done tasks that had no task review, which the branch reviewer reads in full.
  const branchReviewer = s.track !== 'feature' && s.track !== 'batch' ? undefined : { ...branchReviewerOf(s, allTasks(s)), unreviewed: allTasks(s).filter((t) => t.status === 'done' && t.lean && !taskReviewOf(t, s.track).review).map((t) => t.id) };
  return {
    message: [summary(s, label), `Next: ${prOpen ? `merge the pull request in GitHub, or say "merge" here.${s.linear ? ' Its Linear tickets move to Done when it merges.' : ''}` : check ? `${check} Follow: ${procedurePath('linear-settle')}` : next.text}`,
      ...(s.level ? [`Level: ${levelLabel(s)}`] : []),
      ...(s.stackedOn ? [`Stacked on ${s.stackedOn.slug}: it started on that plan's branch and moves onto main once that plan has merged.`] : []),
      ...(hardeningItems ? [`Hardening items: ${hardeningItems}`] : []),
      ...(usage ? [`Usage: ${formatUsage(usage)}`] : []),
      ...(s.stageHistory ? [`Time per stage: ${timingText(timing)}`] : []), ...w.map((x) => `! ${x}`), ...(ctx.task ? [`(You are in the worktree for task "${ctx.task}".)`] : [])].join('\n'),
    data: { state: opts.full ? s : slimState(s), ...(usage ? { usage } : {}), ...(branchReviewer ? { branchReviewer } : {}), suggestionCounts: suggestionCounts(s, openSuggestions, Object.values(hardeningByArea).reduce((a, b) => a + b, 0)), next, ...(s.linear ? { foundational: foundationalSafe(s, pc) } : {}), level: levelOf(s), levelLabel: levelLabel(s), timing, prOpen, ...(label ? { prLabel: label } : {}), ...settleData(due), ready: readyFor(pc), visual: visualStatus(pc, s), warnings: w, task: ctx.task ?? null, planWorktree: pc.plan.worktree, planDir: pc.plan.dir, modActive: modIsActive(ctx), openSuggestions, hardeningItems, hardeningByArea, knownFailures: knownFailures(s).map((x) => ({ key: `${s.slug}:${x.id}`, command: x.testCmd, text: x.text })) },
  };
}

/** The visual brief: its page, whether it was updated after the build, and its private copy when the repo keeps one. */
function visualStatus(pc: PlanCtx, s: State) {
  const page = visualPage(pc, s) ?? approvedPage(pc, s);
  const copy = copyStanding(pc.cfg, page, s.visual?.copy);
  return { on: !!s.visual?.on, page: page ?? null, ...(s.visual?.built ? { asBuilt: true } : {}), ...(copy ? { copy } : {}) };
}

/** What `next`, `status` and the pane carry when merged or closed plans' tickets are still to be checked. */
const settleData = (due: ReturnType<typeof unsettledSafe>) => (due.length ? { settle: { plans: due.map((u) => ({ slug: u.plan.slug, outcome: u.outcome })), procedure: procedurePath('linear-settle') } } : {});

export const procedurePath = (name: string) => join(pluginRoot(), 'procedures', `${name}.md`);

export function cmdNext(ctx: Ctx): Result {
  if (!ctx.plan) {
    // Plans merged or closed since anyone looked: their tickets are checked in the background, beside whatever comes next.
    const due = unsettledSafe(ctx);
    const check = unsettledText(due);
    const also = check ? `${check} Check them in the background: ${procedurePath('linear-settle')}\n` : '';
    const active = listPlans(ctx).filter((r) => r.state.stage !== 'closed');
    if (!active.length) return { message: `${also}No active plans. Start one.`, data: { plan: null, stage: null, procedure: procedurePath('new'), summary: 'No active plans.', ...settleData(due), modActive: modIsActive(ctx) } };
    return {
      message: `${also}Active plans:\n${active.map((r) => `  ${summary(r.state)}`).join('\n')}\nAsk the user which plan to resume (/cairn:resume <slug>) or whether to start a new one (/cairn:new).`,
      data: { plan: null, stage: null, procedure: procedurePath('status'), plans: active.map((r) => r.state.slug), ...settleData(due), modActive: modIsActive(ctx) },
    };
  }
  const pc = planCtx(ctx);
  let s = loadState(pc.plan.dir);
  // A stacked plan catches up with the plan it sits on, and moves onto main once that plan has merged.
  let restacked: string | undefined;
  if (s.stackedOn) {
    try {
      restacked = restack(pc);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      const text = `${e.message}${e.fixes.length ? `. ${e.fixes.join('; ')}` : ''}`;
      return {
        message: `${summary(s)}\nNext: ${text}`,
        data: { plan: s.slug, stage: s.stage, level: levelOf(s), levelLabel: levelLabel(s), substep: null, procedure: null, summary: summary(s), text, restackRefused: true, warnings: warnings(pc, s), planWorktree: pc.plan.worktree, modActive: modIsActive(ctx) },
      };
    }
    s = loadState(pc.plan.dir);
  }
  // Queued Linear updates go out before the stage's own work, so none are forgotten.
  const queued = pendingCount(s);
  // Once the plan is closed and its pull request merged or closed, all that is left is checking its tickets. Before
  // that the plan's own step goes on (the record, the close), and the check runs beside it.
  const due = unsettledSafe(ctx, 'recent', s.slug);
  const check = unsettledText(due);
  const only = !!check && s.stage === 'closed';
  const stageNext = only ? { procedure: 'linear-settle', substep: undefined, text: check } : nextFor(s);
  const also = check && !only ? `${check} Check them in the background: ${procedurePath('linear-settle')}\n` : '';
  const n = queued ? { procedure: 'linear-sync', text: `Send ${queued} queued Linear update${queued === 1 ? '' : 's'} first. Then: ${stageNext.text}` } : stageNext;
  return {
    message: `${restacked ? `${restacked}\n` : ''}${also}${summary(s)}\nNext: ${n.text}\nFollow: ${procedurePath(n.procedure)}`,
    data: { plan: s.slug, stage: s.stage, level: levelOf(s), levelLabel: levelLabel(s), substep: n.substep ?? null, procedure: procedurePath(n.procedure), summary: summary(s), text: n.text, ...settleData(due), warnings: warnings(pc, s), planWorktree: pc.plan.worktree, modActive: modIsActive(ctx), ...(restacked ? { restacked } : {}) },
  };
}

export function cmdRender(ctx: Ctx): Result {
  if (ctx.plan) {
    const pc = planCtx(ctx);
    withLock(pc.plan.dir, () => saveState(pc.plan.dir, loadState(pc.plan.dir)));
    return { message: `Rendered ${join(pc.plan.dir, 'STATUS.md')}.` };
  }
  refreshMemory(ctx.top, ctx);
  return { message: `Rendered ${join(ctx.top, OVERVIEW_REL)} (the changelog).` };
}

import { existsSync } from 'node:fs';
import { batchChecks, BATCH_PHASE, groupTask, isBatch, parseBatch } from '../batch.ts';
import { hasDevStack, teardownInBackground } from '../devstack.ts';
import { branchExists, commitPath, gitOk, gitTry } from '../git.ts';
import { planRelOf } from '../locate.ts';
import { cairnPathspecExcludes } from '../paths.ts';
import { effectiveBlockers, isDone, linearConfig, parentKeys, queueComment, queueStatus, takenIssues, ticketsOf } from '../linear.ts';
import { allTasks, scopeClashes } from '../ready.ts';
import { loadState, log, setStage } from '../state.ts';
import type { LinearConfig, LinearLink, State, Task } from '../types.ts';
import { hashText, now, readText, Refusal } from '../util.ts';
import { gate, mutate, planFile, type Opts, type PlanCtx, type Result } from '../shared.ts';
import { claimedElsewhere, onAdvance } from './linear.ts';

/** `cairn plan load` on a batch: check batch.md, leave out what it says, and open the build. No approval, no lock. */
export function loadBatch(pc: PlanCtx, opts: Opts): Result {
  const pre = loadState(pc.plan.dir);
  if (pre.stage !== 'plan') throw new Refusal('the batch is already being built, so its groups are fixed', ['to drop a ticket now: cairn linear release <KEY> --reason "…"', 'to build another one: /cairn:new <KEY>']);
  if (!pre.linear) throw new Refusal('the batch has no tickets yet', ['cairn linear import --file <issues.json>']);
  const md = readText(planFile(pc, 'batch.md'));
  if (!md) throw new Refusal('batch.md does not exist', ['write it as procedures/batch.md says: the groups and the tickets left out']);
  const doc = parseBatch(md);
  const claimed = claimedElsewhere(pc.ctx, pre.slug, pre.linear.issues);
  const { problems, waiting, auto } = batchChecks(doc, pre.linear, claimed);
  const empty = !doc.groups.length;
  if (problems.length) throw new Refusal(`batch.md is not loadable:\n  - ${problems.join('\n  - ')}`, ['fix batch.md, then cairn plan load']);
  return mutate(pc, empty ? 'batch closed: every ticket left out' : 'batch loaded', (s) => {
    const l = s.linear!;
    const cfg = linearConfig(pc.cfg);
    gate(!waiting.length, s, 'plan load', opts, waiting.map((w) => `${w.key} waits on ${w.on}, which is not done and not in this batch`).join('; '), ['list each such ticket under left_out, with what it waits on as the reason'], 'how');
    s.phases = [{ id: BATCH_PHASE, name: 'Batch', status: 'in_progress', tasks: doc.groups.map(groupTask) }];
    s.planHash = hashText(md);
    for (const x of doc.leftOut) releaseTicket(s, cfg, x.key, x.reason);
    // Nobody needs a comment on a ticket that is done, or that another plan is building.
    for (const x of auto) l.issues.find((i) => i.key === x.key)!.released = { at: now(), reason: x.reason };
    releaseEpics(s, cfg);
    const out = [...doc.leftOut, ...auto];
    if (closeIfEmpty(s)) return { message: [EMPTY, ...out.map((x) => `  ${x.key}: ${x.reason}`)].join('\n'), data: { groups: [], leftOut: out, closed: true } };
    setStage(s, 'execute');
    log(s, 'advanced', 'execute');
    log(s, 'batch loaded', `${doc.groups.length} groups, ${doc.groups.reduce((n, x) => n + x.tickets.length, 0)} tickets`);
    onAdvance(pc, s, 'plan', 'execute', opts);
    const title = new Map(l.issues.map((i) => [i.key, i.title]));
    const clashes = scopeClashes(s.phases);
    const lines = [
      `The batch is loaded: ${doc.groups.length} group${doc.groups.length === 1 ? '' : 's'}, ${doc.groups.reduce((n, x) => n + x.tickets.length, 0)} tickets.`,
      ...doc.groups.map((x) => `  ${x.name}: ${x.tickets.map((k) => `${k} ${title.get(k) ?? ''}`.trim()).join('; ')}${x.blockedBy.length ? ` (after ${x.blockedBy.join(', ')})` : ''}`),
      ...(out.length ? ['Left out:', ...out.map((x) => `  ${x.key}: ${x.reason}`)] : []),
      ...(clashes.length ? [`Warning: these groups can touch the same files, so they are built one after the other: ${clashes.map((c) => `${c.a} and ${c.b} (${c.glob})`).join('; ')}.`] : []),
      `At most ${pc.cfg.maxParallel} are built at once. Next: cairn task start --ready. No approval is needed.`,
    ];
    return { message: lines.join('\n'), data: { groups: doc.groups.map((x) => ({ id: x.id, name: x.name, tickets: x.tickets })), leftOut: out, clashes } };
  });
}

const EMPTY = 'Every ticket was left out, so nothing is built and the batch is closed. Send the queued Linear updates, tell the user the open question on each ticket, and end the turn.';

/** Put a ticket back to Todo when this run had moved it. A move nobody sent, and no sender holds, never happened. */
function undoMove(l: LinearLink, cfg: LinearConfig | undefined, key: string): void {
  const moves = l.outbox.filter((w) => w.kind === 'status' && w.target === key && !w.dropped);
  for (const w of moves) if (!w.sentAt && !w.claimedAt) w.dropped = { at: now(), note: `${key} left the batch` };
  if (moves.some((w) => !w.dropped)) queueStatus(l, cfg, key, 'todo', `${key} left the batch`);
}

/** An epic with no ticket left in the batch leaves with them, or it would stay In Progress and count as unfinished. */
function releaseEpics(s: State, cfg: LinearConfig | undefined): void {
  const l = s.linear!;
  const parents = parentKeys(l.issues);
  // Work under it outside this batch keeps it where it is.
  const isActive = (k: string) => l.known.some((i) => i.parent === k && (i.stateType === 'started' || isDone(i)));
  for (let again = true; again; ) {
    again = false;
    for (const e of takenIssues(l)) {
      if (!parents.has(e.key) || takenIssues(l).some((i) => i.parent === e.key)) continue;
      e.released = { at: now(), reason: 'no ticket under it is in the batch' };
      if (!isActive(e.key)) undoMove(l, cfg, e.key);
      again = true;
    }
  }
  if (l.epic && !takenIssues(l).length && !l.issues.some((i) => i.key === l.epic) && !isActive(l.epic)) undoMove(l, cfg, l.epic);
}

/** With no group left there is nothing to build, review or ship: the batch ends here, and its tickets are free for the next one. */
function closeIfEmpty(s: State): boolean {
  if (allTasks(s).length) return false;
  s.phases = [];
  setStage(s, 'closed');
  log(s, 'closed', 'every ticket was left out');
  return true;
}

/** Whether some of the group's own commits are on the plan branch: merged green, or merged with the tests red. */
function hasMergedWork(pc: PlanCtx, t: Task): boolean {
  if (t.status === 'done') return true;
  const wt = pc.plan.worktree;
  if (!t.base || !t.branch || !branchExists(t.branch, wt)) return false;
  const own = (...not: string[]) => gitTry(['rev-list', '--count', '--first-parent', '--no-merges', `${t.base}..${t.branch}`, ...not, '--', '.', ...cairnPathspecExcludes()], wt).out.trim();
  return own() !== own('--not', loadState(pc.plan.dir).branch);
}

/** A ticket whose code is already on the plan branch cannot be left out: the pull request would ship it and say it does not. */
export function refuseMerged(pc: PlanCtx, s: State, keys: string[]): void {
  for (const k of keys) {
    const t = allTasks(s).find((x) => ticketsOf(x).includes(k));
    if (t && hasMergedWork(pc, t)) throw new Refusal(`${k} cannot be left out: the work of group "${t.id}" is already merged into ${s.branch}`, [`say what is missing from it: cairn pr not-done "${k}: <what>" --why "<why>" (the pull request lists it and opens as a draft)`]);
  }
}

/** Take one ticket out of the batch: a comment with the reason, and back to Todo when this run had moved it. */
function releaseTicket(s: State, cfg: LinearConfig | undefined, key: string, reason: string): boolean {
  const l = s.linear!;
  const i = l.issues.find((x) => x.key === key);
  if (!i || i.released) return false;
  i.released = { at: now(), reason };
  for (const c of l.changes) if (!c.handled && (c.key === key || c.issue?.key === key)) c.handled = { at: now(), how: 'released', note: reason };
  undoMove(l, cfg, key);
  queueComment(l, key, `Left out of cairn batch "${s.title}" (\`${s.branch}\`): ${reason}`, `${key} is left out of the batch`, 'released');
  log(s, 'ticket left out', `${key}: ${reason}`);
  return true;
}

/** Every in-batch ticket that has to come before `key`, a blocking epic standing for its sub-issues. */
function blockersInBatch(l: LinearLink, key: string): string[] {
  const byKey = new Map([...l.known, ...l.issues].map((i) => [i.key, i]));
  const under = (k: string): string[] => [k, ...l.issues.filter((x) => x.parent === k).flatMap((x) => under(x.key))];
  return effectiveBlockers(byKey.get(key)!, byKey, l.depends).flatMap(under);
}

/**
 * Leave tickets out while the batch builds. A ticket in a group not started yet that waits on one of them goes too, or
 * it would build on something missing. A group left with no ticket is dropped, and nothing waits on it any more.
 */
export function leaveOut(s: State, cfg: LinearConfig | undefined, tickets: { key: string; reason: string }[]): { left: { key: string; reason: string }[]; dropped: Task[]; closed: boolean } {
  const l = s.linear!;
  const left: { key: string; reason: string }[] = [];
  const queue = [...tickets];
  for (let x = queue.shift(); x; x = queue.shift()) {
    if (!releaseTicket(s, cfg, x.key, x.reason)) continue;
    left.push(x);
    for (const t of allTasks(s)) {
      if (t.status !== 'pending') continue;
      for (const k of ticketsOf(t)) if (blockersInBatch(l, k).includes(x.key)) queue.push({ key: k, reason: `it waits on ${x.key}, which was left out` });
    }
  }
  releaseEpics(s, cfg);
  const taken = new Set(takenIssues(l).map((i) => i.key));
  const dropped: Task[] = [];
  for (const t of allTasks(s)) {
    if (t.status === 'done') continue;
    const mine = ticketsOf(t).filter((k) => taken.has(k));
    if (mine.length === ticketsOf(t).length) continue;
    if (!mine.length) {
      dropped.push(t);
      continue;
    }
    t.issue = mine[0];
    if (mine.length > 1) t.issues = mine;
    else delete t.issues;
  }
  for (const p of s.phases) {
    p.tasks = p.tasks.filter((t) => !dropped.includes(t));
    for (const t of p.tasks) t.blockedBy = t.blockedBy.filter((b) => !dropped.some((t) => t.id === b));
  }
  for (const t of dropped) log(s, 'group dropped', `${t.id}: every ticket in it was left out`);
  return { left, dropped, closed: closeIfEmpty(s) };
}

export const leftOutText = (r: ReturnType<typeof leaveOut>): string =>
  [...(r.closed ? [EMPTY] : []), ...r.left.map((x) => `Left out: ${x.key} (${x.reason})`), ...r.dropped.map((t) => `Group ${t.id} has no tickets left and is dropped.`)].join('\n');

/** After tickets left: remove what the dropped groups had, and commit the state when that closed the batch. */
export function afterLeaving(pc: PlanCtx, dropped: Task[]): void {
  removeDropped(pc, dropped);
  if (dropped.length && pc.cfg.autoCommit && loadState(pc.plan.dir).stage === 'closed') commitPath(pc.plan.worktree, planRelOf(pc.plan), `cairn(${pc.plan.slug}): batch closed: every ticket left out`);
}

/** Remove a dropped group's worktree and branch, its local stack first. Uncommitted or unmerged work is never deleted: git refuses, and it stays. */
function removeDropped(pc: PlanCtx, dropped: Task[]): void {
  for (const t of dropped) {
    if (!t.worktree || !t.branch || !existsSync(t.worktree)) continue;
    const wt = pc.plan.worktree;
    if (hasDevStack(t.worktree) && process.env.CAIRN_SYNC_TEARDOWN !== '1') {
      teardownInBackground(t.worktree, [['git', '-C', wt, 'worktree', 'remove', t.worktree], ['git', '-C', wt, 'branch', '-d', t.branch]]);
      continue;
    }
    if (gitOk(['worktree', 'remove', t.worktree], wt)) gitOk(['branch', '-d', t.branch], wt);
  }
}

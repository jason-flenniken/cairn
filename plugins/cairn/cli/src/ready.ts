import { overlapPair, scopesOverlap } from './glob.ts';
import type { Phase, Task, State } from './types.ts';

export const currentPhase = (s: State): Phase | undefined => s.phases.find((p) => p.status !== 'done');
export const allTasks = (s: State): Task[] => s.phases.flatMap((p) => p.tasks);
export const findTask = (s: State, id: string): Task | undefined => allTasks(s).find((x) => x.id === id);

export interface ReadyResult {
  ready: Task[];
  inProgress: Task[];
  waiting: { task: Task; on: string[] }[];
  phase?: Phase;
}

/** Substeps that hold a builder. A task in review or merging does not, and neither does one that was set aside. */
const HOLDS_BUILDER = new Set<string | undefined>([undefined, 'implementing', 'fixing']);

/** A task the run gave up on for now (`task step <id> blocked`): the build goes on without it and the PR lists it as not done. */
export const setAside = (t: Task): boolean => t.status === 'in_progress' && t.substep === 'blocked';

/**
 * Tasks that will not be built in this run: set aside, or pending behind one that is (directly or through others).
 * A phase finishes without them, so later phases are not held up.
 */
export function leftOut(s: State): Task[] {
  const out = new Map(allTasks(s).filter(setAside).map((t) => [t.id, t]));
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of allTasks(s)) {
      if (t.status === 'pending' && !out.has(t.id) && t.blockedBy.some((b) => out.has(b))) {
        out.set(t.id, t);
        grew = true;
      }
    }
  }
  return [...out.values()];
}

/**
 * Tasks that can start now: blockers done, scope disjoint from running work, under the cap.
 * Besides the current phase, the phases right after it that are marked `overlap` may start tasks whose own blockers
 * are done. Phases still finish in order.
 * The cap counts tasks that hold a builder: implementing or fixing. A task that was set aside holds none.
 * A task in review or merging does not.
 */
/**
 * The first tasks may start in the Plan stage, before the lock: once the plan is loaded, while the proofs are still being
 * written (a `--plan-only` load) or seen failing (some proof is not locked yet). Merges wait for the lock, which brings
 * the locked proof files into each running task's worktree and rewrites its brief with them.
 */
export const earlyBuild = (s: State): boolean =>
  s.stage === 'plan' &&
  !s.approvals?.plan &&
  s.phases.length > 0 &&
  (s.planOnly ? !!s.endProofs?.required && s.track === 'feature' : !!s.endProofs?.list.some((p) => !p.lock));

/** Tasks may start: the build stage, or the early start before the lock. */
export const buildOpen = (s: State): boolean => s.stage === 'execute' || earlyBuild(s);

export function readySet(s: State, maxParallel: number): ReadyResult {
  const phase = currentPhase(s);
  const done = new Set(allTasks(s).filter((x) => x.status === 'done').map((x) => x.id));
  const inProgress = allTasks(s).filter((x) => x.status === 'in_progress');
  const out = new Set(leftOut(s).map((t) => t.id));
  const result: ReadyResult = { ready: [], inProgress, waiting: [], phase };
  if (!phase || !buildOpen(s) || s.paused) return result;
  let room = Math.max(0, maxParallel - inProgress.filter((x) => HOLDS_BUILDER.has(x.substep)).length);
  // A task that was set aside may never come back, so it holds no files: one that does is merged like any other, conflicts included.
  const taken = inProgress.filter((x) => !setAside(x)).map((x) => x.scope);
  const open = [phase];
  for (let i = s.phases.indexOf(phase) + 1; i < s.phases.length && s.phases[i].overlap; i++) open.push(s.phases[i]);
  for (const sl of open.flatMap((p) => p.tasks)) {
    if (sl.status !== 'pending' || out.has(sl.id)) continue;
    const on = sl.blockedBy.filter((b) => !done.has(b));
    if (on.length) {
      result.waiting.push({ task: sl, on });
      continue;
    }
    const clash = taken.some((t) => scopesOverlap(t, sl.scope));
    if (clash || room === 0) {
      result.waiting.push({ task: sl, on: clash ? ['scope overlap with running work'] : ['parallel cap'] });
      continue;
    }
    result.ready.push(sl);
    taken.push(sl.scope);
    room--;
  }
  return result;
}

const WEIGHT = { simple: 1, standard: 2, complex: 3 } as const;

export interface Chain {
  /** Task ids, first to last. */
  tasks: string[];
  /** Summed complexity weight along the chain. */
  weight: number;
  totalWeight: number;
  /** Tasks on the chain, and in the plan. */
  count: number;
  total: number;
}

/**
 * The longest chain of tasks that must run one after another: `blocked_by` edges, plus phase order (every task in a
 * phase follows every earlier phase back to the last one not marked `overlap`; a phase marked `overlap` counts only its own blocked_by).
 * A task weighs 1, 2 or 3 by complexity. On a tie the chain that ends earliest in the plan wins.
 */
export function criticalPath(phases: Phase[]): Chain {
  const all = phases.flatMap((p) => p.tasks);
  const byId = new Map(all.map((t) => [t.id, t]));
  const phaseOf = new Map(phases.flatMap((p, i) => p.tasks.map((t) => [t.id, i] as const)));
  const best = new Map<string, { weight: number; prev?: string }>();
  const visiting = new Set<string>();
  const heaviest = (ids: string[]): string | undefined => ids.reduce<string | undefined>((top, id) => (top === undefined || weigh(id) > weigh(top) ? id : top), undefined);
  // The heaviest task a phase must wait for: every task back to and including the last earlier phase not marked `overlap`.
  const barrierOf = (i: number): string | undefined => {
    if (i === 0 || phases[i].overlap) return undefined;
    let from = i - 1;
    while (from > 0 && phases[from].overlap) from--;
    return heaviest(phases.slice(from, i).flatMap((q) => q.tasks.map((t) => t.id)));
  };
  // Memoized longest chain ending at a task, so a blocker listed after the task it blocks still counts.
  function weigh(id: string): number {
    const known = best.get(id);
    if (known) return known.weight;
    const t = byId.get(id)!;
    if (visiting.has(id)) return WEIGHT[t.complexity]; // a cycle; parsePlan refuses these, so only guard against looping
    visiting.add(id);
    const barrier = barrierOf(phaseOf.get(id)!);
    const prev = heaviest([...(barrier ? [barrier] : []), ...t.blockedBy.filter((b) => byId.has(b))]);
    const entry = { weight: WEIGHT[t.complexity] + (prev ? weigh(prev) : 0), prev };
    visiting.delete(id);
    best.set(id, entry);
    return entry.weight;
  }
  for (const t of all) weigh(t.id);
  const end = heaviest(all.map((t) => t.id));
  const tasks: string[] = [];
  for (let c = end; c; c = best.get(c)!.prev) tasks.unshift(c);
  return { tasks, weight: end ? best.get(end)!.weight : 0, totalWeight: all.reduce((n, t) => n + WEIGHT[t.complexity], 0), count: tasks.length, total: all.length };
}

/** "move-app → … → vercel-deploy → docs": the first id and the last two when the chain is long. */
export const chainText = (ids: string[]): string => (ids.length <= 4 ? ids : [ids[0], '…', ...ids.slice(-2)]).join(' → ');

export interface ScopeClash {
  a: string;
  b: string;
  /** The glob of `a` that clashes with `b`'s scope. */
  glob: string;
}

/**
 * Pairs of tasks that could run side by side (no `blocked_by` path between them, and phase order lets both be open)
 * but will not, because their scopes can touch the same file.
 */
export function scopeClashes(phases: Phase[]): ScopeClash[] {
  const tasks = phases.flatMap((p, i) => p.tasks.map((t) => ({ t, phase: i })));
  const byId = new Map(tasks.map((x) => [x.t.id, x.t]));
  const needs = new Map<string, Set<string>>();
  const closure = (id: string): Set<string> => {
    const seen = needs.get(id);
    if (seen) return seen;
    const out = new Set<string>();
    needs.set(id, out);
    for (const b of byId.get(id)?.blockedBy ?? []) {
      out.add(b);
      for (const c of closure(b)) out.add(c);
    }
    return out;
  };
  // Two phases are open together when every phase after the earlier one, up to the later one, is marked overlap.
  const together = (i: number, j: number): boolean => phases.slice(Math.min(i, j) + 1, Math.max(i, j) + 1).every((p) => p.overlap);
  const out: ScopeClash[] = [];
  for (let i = 0; i < tasks.length; i++)
    for (let j = i + 1; j < tasks.length; j++) {
      const x = tasks[i];
      const y = tasks[j];
      if (!together(x.phase, y.phase) || closure(x.t.id).has(y.t.id) || closure(y.t.id).has(x.t.id)) continue;
      const pair = overlapPair(x.t.scope, y.t.scope);
      if (pair) out.push({ a: x.t.id, b: y.t.id, glob: pair[0] });
    }
  return out;
}

export interface TicketChain {
  ticket: string;
  tasks: string[];
}

/**
 * Tickets cut into steps that must run one after another: for the tasks of one ticket, the longest run where each is
 * blocked by the one before. A ticket whose tasks can run side by side has none. Two or more in a row is reported.
 */
export function ticketChains(phases: Phase[]): TicketChain[] {
  const byTicket = new Map<string, Task[]>();
  for (const t of phases.flatMap((p) => p.tasks)) {
    const k = t.issue ?? t.ticket;
    if (k) byTicket.set(k, [...(byTicket.get(k) ?? []), t]);
  }
  const out: TicketChain[] = [];
  for (const [ticket, tasks] of byTicket) {
    const ids = new Set(tasks.map((t) => t.id));
    const best = new Map<string, string[]>();
    // Tasks are listed in plan order, and a blocker comes before what it blocks.
    for (const t of tasks) {
      const prev = t.blockedBy.filter((b) => ids.has(b) && best.has(b)).map((b) => best.get(b)!);
      const longest = prev.reduce<string[]>((a, b) => (b.length > a.length ? b : a), []);
      best.set(t.id, [...longest, t.id]);
    }
    const chain = [...best.values()].reduce<string[]>((a, b) => (b.length > a.length ? b : a), []);
    if (chain.length >= 2) out.push({ ticket, tasks: chain });
  }
  return out;
}

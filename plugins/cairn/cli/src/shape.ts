import { effectiveBlockers, isDone, parentKeys } from './linear.ts';
import type { LinearIssue } from './types.ts';

/** One blocked-by link as Linear holds it, and what it costs. */
export interface ShapeLink {
  from: string;
  on: string;
  /** The link sits on an epic, so every open sub-issue waits on it. */
  epic: boolean;
  /** Open tickets the link holds back directly. */
  holds: number;
  /** The longest chain's length with this link gone. */
  without: number;
}

export interface Shape {
  /** Open tickets counted: sub-issues and lone issues, never the epics themselves. */
  open: number;
  /** The longest run of tickets that must be built one after another, first to last. */
  chain: string[];
  /** How many tickets can start in each round when everything ready is built at once. */
  rounds: number[];
  /** The same chain between epics (an issue outside any epic counts as its own). */
  epics: { total: number; chain: string[] };
  /** Links whose removal shortens the chain, and epic links holding 3 or more tickets: the shortest result first. */
  links: ShapeLink[];
  /** Open blockers outside the tickets counted (another milestone or project). */
  waitsOn: string[];
  /** A blocked-by loop among the tickets: no chain is reported while one exists. */
  cycle: string[] | null;
}

/** An epic's own link holding this many open tickets is listed even when it is not on the longest chain. */
const WIDE = 3;

/**
 * How serial a set of tickets is. A link to an epic waits on each of its open sub-issues, and an epic's own link
 * holds each of its sub-issues, as the board reads them. Pure: no file or git access.
 */
export function shapeOf(issues: LinearIssue[], known: LinearIssue[] = [], milestone?: string): Shape {
  const parents = parentKeys(issues);
  const order = new Map(issues.map((i, n) => [i.key, n]));
  const scoped = issues.filter((i) => !parents.has(i.key) && !isDone(i) && (milestone === undefined || i.milestone === milestone));
  const inScope = new Set(scoped.map((i) => i.key));

  const measure = (list: LinearIssue[]) => {
    const byKey = new Map([...known, ...list].map((i) => [i.key, i]));
    const top = (k: string): string => {
      let cur = k;
      for (let p = byKey.get(cur)?.parent, n = 0; p && parents.has(p) && n < 50; p = byKey.get(cur)?.parent, n++) cur = p;
      return cur;
    };
    const under = (k: string): string[] => scoped.filter((i) => i.key !== k && ancestorsOf(i.key, byKey).includes(k)).map((i) => i.key);
    const deps = new Map<string, string[]>();
    for (const s of scoped) {
      const i = byKey.get(s.key)!;
      const out = new Set<string>();
      for (const b of effectiveBlockers(i, byKey)) for (const k of parents.has(b) ? under(b) : [b]) if (inScope.has(k) && k !== i.key) out.add(k);
      deps.set(i.key, [...out]);
    }
    const walk = (nodes: string[], depsOf: (k: string) => string[]) => {
      const depth = new Map<string, number>();
      const prev = new Map<string, string>();
      const open = new Set<string>();
      let loop: string[] | null = null;
      const visit = (k: string, path: string[]): number => {
        if (depth.has(k)) return depth.get(k)!;
        if (open.has(k)) {
          loop ??= [...path.slice(path.indexOf(k)), k];
          return 0;
        }
        open.add(k);
        let best = 0;
        for (const d of depsOf(k)) {
          const n = visit(d, [...path, k]);
          if (n > best) {
            best = n;
            prev.set(k, d);
          }
        }
        open.delete(k);
        depth.set(k, best + 1);
        return best + 1;
      };
      for (const k of nodes) visit(k, []);
      let last: string | undefined;
      for (const k of nodes) if (!last || depth.get(k)! > depth.get(last)!) last = k;
      const chain: string[] = [];
      for (let k = last; k; k = prev.get(k)) chain.unshift(k);
      return { depth, chain, loop: loop as string[] | null };
    };
    const tickets = walk(scoped.map((i) => i.key), (k) => deps.get(k) ?? []);
    const groups = [...new Set(scoped.map((i) => top(i.key)))];
    const groupDeps = new Map<string, Set<string>>(groups.map((g) => [g, new Set()]));
    for (const [k, ds] of deps) for (const d of ds) if (top(d) !== top(k)) groupDeps.get(top(k))!.add(top(d));
    return { tickets, groups, epics: walk(groups, (g) => [...(groupDeps.get(g) ?? [])]), under, byKey };
  };

  const base = measure(issues);
  const waitsOn = [
    ...new Set(
      scoped.flatMap((i) => effectiveBlockers(i, base.byKey)).filter((b) => !inScope.has(b) && !parents.has(b) && !isDone(base.byKey.get(b))),
    ),
  ];
  if (base.tickets.loop) return { open: scoped.length, chain: [], rounds: [], epics: { total: base.groups.length, chain: [] }, links: [], waitsOn, cycle: base.tickets.loop };

  const length = base.tickets.chain.length;
  const rounds: number[] = Array.from({ length }, () => 0);
  for (const d of base.tickets.depth.values()) rounds[d - 1]++;

  const links: ShapeLink[] = [];
  for (const from of issues) {
    const epic = parents.has(from.key);
    const holds = epic ? base.under(from.key).length : inScope.has(from.key) ? 1 : 0;
    if (!holds) continue;
    for (const on of from.blockedBy) {
      // Only links to open work in the tickets counted can lengthen the chain.
      if (!(inScope.has(on) || (parents.has(on) && base.under(on).length))) continue;
      const without = measure(issues.map((i) => (i.key === from.key ? { ...i, blockedBy: i.blockedBy.filter((b) => b !== on) } : i))).tickets.chain.length;
      if (without < length || (epic && holds >= WIDE)) links.push({ from: from.key, on, epic, holds, without });
    }
  }
  links.sort((a, b) => a.without - b.without || b.holds - a.holds || (order.get(a.from) ?? 0) - (order.get(b.from) ?? 0));

  return { open: scoped.length, chain: base.tickets.chain, rounds, epics: { total: base.groups.length, chain: base.epics.chain }, links, waitsOn, cycle: null };
}

function ancestorsOf(k: string, byKey: Map<string, LinearIssue>): string[] {
  const out: string[] = [];
  for (let p = byKey.get(k)?.parent; p && !out.includes(p) && p !== k; p = byKey.get(p)?.parent) out.push(p);
  return out;
}

import { parse } from 'yaml';
import { effectiveBlockers, isDone, parentKeys } from './linear.ts';
import { findCycle, strList } from './plan-parse.ts';
import type { Complexity, LinearLink, State, Task } from './types.ts';
import { SLUG } from './util.ts';

/**
 * Batch mode: many Linear tickets built in one run. A plan on track `batch` has no PRD, level or Check stage; batch.md
 * holds the groups (one task each, one builder each) and the tickets left out.
 */
export const isBatch = (s: Pick<State, 'track'>): boolean => s.track === 'batch';

/** The one phase of a batch: every group is a task in it. */
export const BATCH_PHASE = 'batch';

const BLOCK = /```ya?ml\s+cairn-batch\s*\n([\s\S]*?)```/;
const COMPLEXITY: Complexity[] = ['simple', 'standard', 'complex'];

export interface BatchGroup {
  id: string;
  name: string;
  tickets: string[];
  scope: string[];
  blockedBy: string[];
  complexity: Complexity;
  risky: boolean;
  riskReason?: string;
  /** Notes for the builder: where the code is, how to do it, a number or name reserved for this group. */
  build?: string;
}

export interface ParsedBatch {
  groups: BatchGroup[];
  leftOut: { key: string; reason: string }[];
  problems: string[];
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** batch.md's block, with the problems that need no knowledge of the plan's tickets. */
export function parseBatch(md: string): ParsedBatch {
  const none = (problem: string): ParsedBatch => ({ groups: [], leftOut: [], problems: [problem] });
  const block = md.match(BLOCK)?.[1];
  if (!block) return none('batch.md has no ```yaml cairn-batch block');
  let doc: { groups?: unknown; left_out?: unknown };
  try {
    doc = (parse(block) ?? {}) as typeof doc;
  } catch (e) {
    return none(`cairn-batch YAML does not parse: ${(e as Error).message}`);
  }
  const problems: string[] = [];
  const groups: BatchGroup[] = [];
  // No group at all is fine when every ticket is left out: the tickets nobody listed are refused later.
  if (doc.groups !== undefined && doc.groups !== null && !Array.isArray(doc.groups)) problems.push('`groups` must be a list');
  for (const raw of Array.isArray(doc.groups) ? (doc.groups as any[]) : []) {
    const id = String(raw?.id ?? '');
    const where = `group "${id}"`;
    if (!SLUG.test(id)) problems.push(`${where}: id must be kebab-case`);
    if (groups.some((x) => x.id === id)) problems.push(`${where}: id is used twice`);
    const tickets = strList(raw?.tickets, 'tickets', where, problems);
    const scope = strList(raw?.scope, 'scope', where, problems);
    const blockedBy = strList(raw?.blocked_by, 'blocked_by', where, problems);
    const complexity = (raw?.complexity ?? 'standard') as Complexity;
    if (!tickets.length) problems.push(`${where}: \`tickets\` must list the tickets it builds`);
    if (!scope.length) problems.push(`${where}: \`scope\` must list the file globs it may touch`);
    if (!COMPLEXITY.includes(complexity)) problems.push(`${where}: complexity must be simple, standard, or complex`);
    if (raw?.risky !== undefined && typeof raw.risky !== 'boolean') problems.push(`${where}: risky must be true or false`);
    const riskReason = text(raw?.riskReason);
    const build = text(raw?.build);
    groups.push({ id, name: text(raw?.name) ?? id, tickets, scope, blockedBy, complexity, risky: raw?.risky === true, ...(riskReason ? { riskReason } : {}), ...(build ? { build } : {}) });
  }
  for (const x of groups) for (const b of x.blockedBy) if (!groups.some((y) => y.id === b)) problems.push(`group "${x.id}": blocked_by "${b}" is not a group in this batch`);
  const cycle = findCycle(groups);
  if (cycle) problems.push(`blocked_by has a cycle: ${cycle.join(' → ')}`);

  const leftOut: ParsedBatch['leftOut'] = [];
  if (doc.left_out !== undefined && doc.left_out !== null && !Array.isArray(doc.left_out)) problems.push('`left_out` must be a list of { ticket, reason }');
  for (const raw of Array.isArray(doc.left_out) ? (doc.left_out as any[]) : []) {
    const key = String(raw?.ticket ?? '');
    const reason = text(raw?.reason);
    if (!reason) problems.push(`${key || 'a left_out entry'} is left out without a reason`);
    leftOut.push({ key, reason: reason ?? '' });
  }
  return { groups, leftOut, problems };
}

export const groupTask = (x: BatchGroup): Task => ({
  id: x.id,
  name: x.name,
  covers: [],
  issue: x.tickets[0],
  ...(x.tickets.length > 1 ? { issues: x.tickets } : {}),
  blockedBy: x.blockedBy,
  scope: x.scope,
  complexity: x.complexity,
  status: 'pending',
  fixRound: 0,
  risky: x.risky,
  ...(x.riskReason ? { riskReason: x.riskReason } : {}),
});

/**
 * `Left out: SAV-12 — <reason>` lines in a builder's report (several keys may share one reason): tickets it found unclear
 * and did not build. `bad` are lines that start with those words and cannot be read: ignoring one would claim an unbuilt ticket as done.
 */
export function reportLeftOut(md: string): { left: { key: string; reason: string }[]; bad: string[] } {
  const left: { key: string; reason: string }[] = [];
  const bad: string[] = [];
  for (const m of md.matchAll(/^[ \t]*(?:#+[ \t]*|[-*][ \t]+)?[*_]*Left[ -]out\b[*_]*[ \t]*:?[*_]*(.*)$/gim)) {
    const rest = m[1].replace(/`/g, '').trim();
    if (/^none\b/i.test(rest)) continue;
    const x = rest.match(/^((?:[A-Z][A-Z0-9]*-\d+)(?:\s*(?:,|&|\band\b|,\s*and\b)\s*[A-Z][A-Z0-9]*-\d+)*)\s*(?:—|–|-|:)\s*(\S.*)$/);
    if (!x) bad.push(m[0].trim());
    else for (const key of x[1].match(/[A-Z][A-Z0-9]*-\d+/g)!) left.push({ key, reason: x[2].trim() });
  }
  return { left, bad };
}

/**
 * batch.md against the plan's tickets. `problems` refuse the load; `waiting` are tickets in a group that wait on work
 * outside the batch; `auto` are tickets nobody listed that leave by themselves (done already, or in another plan).
 */
export function batchChecks(doc: ParsedBatch, l: LinearLink, claimed: Map<string, string>): { problems: string[]; waiting: { key: string; on: string }[]; auto: { key: string; reason: string }[] } {
  const problems = [...doc.problems];
  const byKey = new Map([...l.known, ...l.issues].map((i) => [i.key, i]));
  const inPlan = new Set(l.issues.map((i) => i.key));
  const parents = parentKeys(l.issues);
  const why = (k: string): string | undefined => (byKey.get(k)?.released ? 'already left out' : isDone(byKey.get(k)) ? 'already done in Linear' : claimed.has(k) ? `already being built in plan ${claimed.get(k)}` : undefined);
  const groupOf = new Map<string, BatchGroup>();
  const listed = new Set<string>();
  const list = (k: string) => {
    if (!inPlan.has(k)) problems.push(`${k || '(no key)'} was not imported into this batch`);
    else if (listed.has(k)) problems.push(`${k} is listed twice`);
    else if (parents.has(k)) problems.push(`${k} is an epic: list its sub-issues instead`);
    listed.add(k);
  };
  for (const x of doc.groups)
    for (const k of x.tickets) {
      list(k);
      groupOf.set(k, x);
      if (why(k)) problems.push(`${k} is ${why(k)}: take it out of group "${x.id}"`);
    }
  for (const x of doc.leftOut) list(x.key);
  const rest = l.issues.filter((i) => !listed.has(i.key) && !parents.has(i.key) && !i.released);
  const missing = rest.filter((i) => !why(i.key));
  if (missing.length) problems.push(`tickets in no group and not left out: ${missing.map((i) => i.key).join(', ')}`);

  const byId = new Map(doc.groups.map((x) => [x.id, x]));
  const after = (id: string, want: string, seen = new Set<string>()): boolean =>
    !seen.has(id) && (seen.add(id), (byId.get(id)?.blockedBy ?? []).some((b) => b === want || after(b, want, seen)));
  // A blocking epic stands for its sub-issues in the batch.
  const under = (k: string): string[] => (parents.has(k) ? l.issues.filter((x) => x.parent === k).flatMap((x) => under(x.key)) : [k]);
  const waiting: { key: string; on: string }[] = [];
  for (const [k, x] of groupOf) {
    const i = byKey.get(k);
    if (!i) continue;
    for (const b of effectiveBlockers(i, byKey, l.depends).flatMap(under)) {
      const other = groupOf.get(b);
      if (other === x || isDone(byKey.get(b))) continue;
      if (!other) waiting.push({ key: k, on: b });
      else if (!after(x.id, other.id)) problems.push(`${k} waits on ${b}: add ${other.id} to the blocked_by of group "${x.id}", or put both in one group`);
    }
  }
  return { problems, waiting, auto: rest.flatMap((i) => (why(i.key) ? [{ key: i.key, reason: why(i.key)! }] : [])) };
}

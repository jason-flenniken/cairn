import type { Attempt } from './sessions.ts';
import { effectiveBlockers, emptyLink, findIssueCycle, isDone, parentKeys } from './linear.ts';
import { requirementText, SPEC_LABEL, specCheck } from './spec.ts';
import type { Level, LinearIssue } from './types.ts';
import { hashText } from './util.ts';

/** One plan of a milestone run: an epic with its sub-issues, or one issue outside any epic. */
export interface MilestonePlan {
  slug: string;
  /** The epic the plan builds; absent for an issue outside any epic. */
  epic?: string;
  title: string;
  /** Every issue the plan pulls in: the epic and its whole subtree, or the one issue. */
  issues: string[];
  /** Plans whose work must be on the milestone branch before this one starts. */
  after: string[];
  /** Open blockers no plan of the run builds: another milestone, another project, or work only a person can do. */
  waitsOn: string[];
}

/**
 * A milestone run, written only by the CLI under `<git common dir>/cairn/milestones/`. The approval covers
 * everything `briefHash` reads: change any of it and the brief needs approving again.
 */
export interface MilestoneRecord {
  slug: string;
  team?: string;
  project?: string;
  milestone: string;
  /** The branch plans land on, and the branch the one pull request to `base` comes from. */
  branch: string;
  base: string;
  level: Level;
  proofs: boolean;
  plans: MilestonePlan[];
  /** Issues in the milestone that no plan builds, each with why. */
  out: { key: string; reason: string }[];
  issues: LinearIssue[];
  known: LinearIssue[];
  /** Each issue's description as read for the brief: the text every plan's PRD is built from. */
  texts: Record<string, string>;
  createdAt: string;
  approval?: { at: string; source: 'mod' | 'terminal'; hash: string };
  landed: { slug: string; at: string; sha: string; url?: string }[];
  pullRequest?: { url: string; draft: boolean; at: string };
  /** Plans the run stopped trying to move, each with why: a session that ended without a pull request, twice. Not part of what the approval covers. */
  held?: { slug: string; why: string; at: string }[];
  /** Each launch of a plan's background session, oldest first. Not part of what the approval covers. */
  attempts?: Attempt[];
  /** What each plan's card on Orca's board last said, so it is only sent again when it changes. */
  cards?: Record<string, string>;
  /** The user asked for a written summary on the brief's page. Not part of what the approval covers: the page only helps read it. */
  summary?: boolean;
  /** The brief's page as last drawn: which brief it shows (`briefHash`), and the file's own hash. */
  page?: { at: string; brief: string; html: string; summary: boolean };
  /** Where the approved page is on the run's branch. A brief approved again replaces it there. */
  keptPage?: string;
  /** The page's private copy on claude.ai, and the hash of the file it was made from. */
  copy?: { url: string; html: string };
  /** Choices the milestone session made past a limit (`--call`), each with why. Not part of what the approval covers. */
  calls?: { at: string; what: string; why: string }[];
}

/** What the user's approval of the brief covers. */
export const briefHash = (r: MilestoneRecord): string =>
  hashText(JSON.stringify([r.slug, r.milestone, r.branch, r.base, r.level, r.proofs, r.plans, r.out, r.issues, r.known, r.texts]));

/** An issue only a person can settle: never specced, never built. */
const forPerson = (i: LinearIssue): boolean => (i.labels ?? []).some((l) => /^(decision|human)$/i.test(l));

const kebab = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/** "sav-100-checkout": the key first, so the branch carries it, within 40 characters. */
export const planSlugFor = (key: string, title: string): string => kebab(`${key} ${title}`).slice(0, 40).replace(/-+$/, '');

/**
 * Split a milestone's issues into plans, one per epic, in an order the links between them allow. `problems` lists
 * what stops a run: tickets not specced, or work that waits on itself. Pure: no file or git access.
 */
export function splitMilestone(
  issues: LinearIssue[],
  known: LinearIssue[],
  texts: Map<string, string>,
  team = '',
  /** Issues an open plan already holds, by key, with that plan's slug. */
  owned: Map<string, string> = new Map(),
): { plans: MilestonePlan[]; out: MilestoneRecord['out']; problems: string[] } {
  const problems: string[] = [];
  const byKey = new Map([...known, ...issues].map((i) => [i.key, i]));
  const mine = new Set(issues.map((i) => i.key));
  const parents = parentKeys(issues);
  const out = issues.filter(forPerson).map((i) => ({ key: i.key, reason: isDone(i) ? 'already done in Linear' : 'needs a person, not a build' }));
  const topOf = (k: string): string => {
    let cur = k;
    for (let p = byKey.get(cur)?.parent, n = 0; p && parents.has(p) && n < 50; p = byKey.get(cur)?.parent, n++) cur = p;
    return cur;
  };
  // An epic (or lone issue) any part of which an open plan holds is that plan's, whole.
  const heldBy = new Map<string, string>();
  for (const i of issues) if (owned.has(i.key) && !heldBy.has(topOf(i.key))) heldBy.set(topOf(i.key), owned.get(i.key)!);
  // A follow-up or note filed straight into the milestone, never specced: left out, not a reason to stop the run.
  const loose = (i: LinearIssue) => !i.parent && !parents.has(i.key) && !(i.labels ?? []).includes(SPEC_LABEL);
  for (const i of issues) {
    if (forPerson(i) || isDone(i)) continue;
    if (heldBy.has(i.key)) out.push({ key: i.key, reason: `plan ${heldBy.get(i.key)} is already building it` });
    else if (loose(i) && !heldBy.has(topOf(i.key))) out.push({ key: i.key, reason: 'not specced' });
  }
  const buildable = issues.filter((i) => !forPerson(i) && !heldBy.has(topOf(i.key)) && !(loose(i) && !isDone(i)));

  const loop = findIssueCycle(buildable, [], true);
  if (loop) problems.push(`these tickets wait on each other in a loop: ${loop.join(' → ')}`);

  const top = topOf;
  const openLeaves = buildable.filter((i) => !parents.has(i.key) && !isDone(i));
  const groups = [...new Set(openLeaves.map((i) => top(i.key)))];
  const building = new Set(groups);
  // Only what will be built needs its spec: an epic with nothing left open is no plan.
  const spec = groups.length ? specCheck({ ...emptyLink(team), issues: buildable.filter((i) => building.has(top(i.key))) }, texts) : undefined;
  if (groups.length && !spec) problems.push('no ticket carries the cairn-spec label: a milestone run builds from specced tickets');
  else if (spec && !spec.ok) problems.push(...spec.problems);

  const taken = new Set<string>();
  const plans: MilestonePlan[] = groups.map((g) => {
    const head = byKey.get(g)!;
    const members = buildable.filter((i) => top(i.key) === g);
    const after = new Set<string>();
    const waitsOn = new Set<string>();
    for (const leaf of members.filter((i) => !parents.has(i.key) && !isDone(i)))
      for (const b of effectiveBlockers(leaf, byKey)) {
        const blocker = byKey.get(b);
        if (isDone(blocker)) continue;
        const group = mine.has(b) && blocker && !forPerson(blocker) ? top(b) : undefined;
        if (group === g) continue;
        if (group && building.has(group)) after.add(group);
        // An epic of the milestone with nothing left open blocks nothing; one left out of the run is open work outside it.
        else if (!group || heldBy.has(group) || issues.some((i) => top(i.key) === group && !parents.has(i.key) && !isDone(i))) waitsOn.add(b);
      }
    let slug = planSlugFor(g, head.title);
    for (let n = 2; taken.has(slug); n++) slug = `${planSlugFor(g, head.title).slice(0, 37)}-${n}`;
    taken.add(slug);
    return { slug, ...(parents.has(g) ? { epic: g } : {}), title: head.title, issues: members.map((i) => i.key), after: [...after], waitsOn: [...waitsOn] };
  });
  // `after` held group keys while every group was being read: name the plans now.
  const slugOf = new Map(groups.map((g, n) => [g, plans[n].slug]));
  for (const p of plans) p.after = p.after.map((g) => slugOf.get(g)!);

  // Plans in an order that respects `after`, Linear's order otherwise.
  const ordered: MilestonePlan[] = [];
  const left = [...plans];
  while (left.length) {
    const at = left.findIndex((p) => p.after.every((a) => ordered.some((o) => o.slug === a)));
    if (at < 0) {
      problems.push(`these epics wait on each other's parts, so neither can go first: ${left.map((p) => p.epic ?? p.issues[0]).join(', ')}. Move the sub-issue that causes it, or narrow the link (/cairn:spec)`);
      ordered.push(...left);
      break;
    }
    ordered.push(...left.splice(at, 1));
  }
  return { plans: ordered, out, problems };
}

/** How many plans must go one after another, at best. */
export function planChain(plans: MilestonePlan[]): number {
  const depth = new Map<string, number>();
  for (const p of plans) depth.set(p.slug, 1 + Math.max(0, ...p.after.map((a) => depth.get(a) ?? 0)));
  return Math.max(0, ...depth.values());
}

export const chainLine = (chain: number, total: number): string =>
  total === 1
    ? 'One plan.'
    : chain === total
      ? `The ${total} plans go one after another.`
      : chain === 1
        ? `All ${total} plans can run side by side.`
        : `At best ${chain} of ${total} plans go one after another; the rest can run side by side.`;

/** The key a plan is known by: its epic, or its one ticket. */
export const planKey = (p: MilestonePlan): string => p.epic ?? p.issues[0];
/** The tickets a plan will build, as the brief lists and counts them. */
export const planTickets = (r: Pick<MilestoneRecord, 'issues'>, p: MilestonePlan): string[] => p.issues.filter((k) => k !== p.epic && !isDone(r.issues.find((i) => i.key === k)));
const several = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** How a run is built and lands, in one sentence each. */
export const howBuilt = (r: MilestoneRecord): string =>
  `Each plan builds at the ${r.level} level, ${r.proofs ? 'with' : 'without'} end-state proofs, and lands on ${r.branch}. One pull request then takes ${r.branch} to ${r.base}.`;

/** What a plan starts after, by key, and the open work outside the run it waits on. */
export function planStart(r: MilestoneRecord, p: MilestonePlan): string {
  const after = p.after.map((s) => planKey(r.plans.find((x) => x.slug === s)!));
  return `${after.length ? `starts after ${after.join(', ')}` : 'can start first'}${p.waitsOn.length ? `; waits on open work outside the run: ${p.waitsOn.join(', ')}` : ''}`;
}

/** The brief in a line per plan, for the chat beside the page that holds every ticket. */
export function briefShort(r: MilestoneRecord): string {
  const tickets = r.plans.reduce((n, p) => n + planTickets(r, p).length, 0);
  return [
    `${r.milestone}: ${several(tickets, 'ticket')} in ${several(r.plans.length, 'plan')}, not approved yet.`,
    howBuilt(r),
    '',
    ...r.plans.map((p, n) => `${n + 1}. ${planKey(p)} ${p.title} (${several(planTickets(r, p).length, 'ticket')}): ${planStart(r, p)}`),
    '',
    ...(r.out.length ? [`Left out: ${r.out.map((o) => `${o.key} (${o.reason})`).join(', ')}.`] : []),
    chainLine(planChain(r.plans), r.plans.length),
  ].join('\n');
}

/** The whole brief as text, with every requirement. `stageOf` adds where each plan stands once the run has started. */
export function briefText(r: MilestoneRecord, stageOf: (slug: string) => string | undefined = () => undefined): string {
  const open = (p: MilestonePlan) => planTickets(r, p).length;
  const tickets = r.plans.reduce((n, p) => n + open(p), 0);
  const approved = r.approval && r.approval.hash === briefHash(r);
  const byKey = new Map(r.issues.map((i) => [i.key, i]));
  const lines = [
    `${r.milestone}: ${approved ? `brief approved ${r.approval!.at.slice(0, 10)}` : 'brief, not approved yet'}.`,
    `In: ${tickets} ticket${tickets === 1 ? '' : 's'} in ${r.plans.length} plan${r.plans.length === 1 ? '' : 's'}.${r.out.length ? ` Out: ${r.out.map((o) => `${o.key} (${o.reason})`).join(', ')}.` : ''}`,
    howBuilt(r),
    '',
    'Plans, in order:',
    ...r.plans.flatMap((p, n) => {
      const count = open(p);
      const stage = stageOf(p.slug);
      return [
        `${n + 1}. ${p.epic ?? p.issues[0]} ${p.title} (${count} ticket${count === 1 ? '' : 's'}): ${p.after.length ? `starts after ${p.after.join(', ')}` : 'can start first'}${stage ? `. Now: ${stage}` : ''}`,
        ...(p.waitsOn.length ? [`   Waits on open work outside the run: ${p.waitsOn.join(', ')}.`] : []),
        // Every requirement the plan will build: nobody reads a plan's PRD before this approval covers it.
        ...planTickets(r, p).map((k) => `   - ${k} ${requirementText(byKey.get(k)?.title ?? k, r.texts[k])}`),
      ];
    }),
    '',
    chainLine(planChain(r.plans), r.plans.length),
  ];
  return lines.join('\n');
}

/** The brief and then every ticket exactly as it was read, for when its page cannot be opened. */
export function fullText(r: MilestoneRecord, stageOf?: (slug: string) => string | undefined): string {
  const titleOf = (k: string) => r.issues.find((i) => i.key === k)?.title ?? k;
  return [
    briefText(r, stageOf),
    'The tickets in full:',
    ...r.plans.flatMap((p) => [...new Set([planKey(p), ...planTickets(r, p)])].map((k) => `=== ${k} ${titleOf(k)}\n\n${r.texts[k]?.trim() || '(no description)'}`)),
  ].join('\n\n');
}

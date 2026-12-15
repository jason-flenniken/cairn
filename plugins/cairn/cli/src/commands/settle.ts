import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../config.ts';
import { cachedPrState, commonDir, mergeState, planPrState, prCacheFile, primePrStates, type PrState } from '../git.ts';
import { finishedIssues, isDone, keysText, linearConfig, parentKeys, parseJson, readPlanImport, requireWorkspace, settled, statusFor, takenIssues, workspaceOf } from '../linear.ts';
import { resolvePlanDir, type Ctx } from '../locate.ts';
import type { Opts, Result } from '../shared.ts';
import { prRefOf, targetOf } from '../target.ts';
import type { LinearConfig, LinearIssue, State } from '../types.ts';
import { CliError, now, readText, Refusal, withLock, writeAtomic } from '../util.ts';
import { inputText, wellFormed } from './linear.ts';
import { listPlans } from './status.ts';

// After a plan's pull request merges, Linear's GitHub integration moves its tickets to Done from the `Closes` lines.
// Settling is the check afterwards: read the tickets as they are in Linear, hand back only the moves that are missing,
// and remember the plan as settled once a fresh read shows its tickets are right. It needs no plan worktree and writes
// nothing on a merged branch: what it knows is kept in the repo's shared git folder.

interface Ticket {
  key: string;
  title: string;
  url?: string;
}

/** What settling needs to know about a plan. Kept from `cairn pr open` on, so a deleted branch loses nothing. */
interface PlanTickets {
  slug: string;
  title: string;
  branch: string;
  pr?: string;
  /** When its pull request opened (or the plan last changed): the newest are checked first. */
  at?: string;
  /** Tickets the plan built: Done when the pull request merges. */
  built: Ticket[];
  /** Tickets it took and did not finish: they stay where they are after a merge, and go back with the rest after a close. */
  unbuilt: Ticket[];
  /** Epics in the plan, each with the sub-issues cairn knows of. */
  epics: (Ticket & { kids: string[] })[];
}

interface Entry extends PlanTickets {
  /** What the tickets were last put right for. */
  settled?: { outcome: 'merged' | 'closed'; at: string; exceptions: { key: string; why: string }[] };
  /** Tickets already told that the pull request was closed, so a second try never comments twice. */
  told?: string[];
  /** An earlier pull request of this plan was closed and its tickets sent back: this one brings them back. */
  back?: boolean;
}

interface Ledger {
  plans: Record<string, Entry>;
}

/** Where a plan's pull request stands, when its tickets may not match it. `reopened`: they went back to Todo, and it is open again. */
export type Outcome = 'merged' | 'closed' | 'reopened';

interface Unsettled {
  plan: PlanTickets;
  outcome: Outcome;
}

const ledgerDir = (ctx: Ctx): string => join(commonDir(ctx.mainRoot), 'cairn');
const ledgerFile = (ctx: Ctx): string => join(ledgerDir(ctx), 'linear-settled.json');

function readLedger(ctx: Ctx): Ledger {
  try {
    const l = JSON.parse(readText(ledgerFile(ctx)) ?? '') as Ledger;
    if (l?.plans && typeof l.plans === 'object') return l;
  } catch {
    // None yet, or damaged: every plan is simply checked again.
  }
  return { plans: {} };
}

function changeLedger(ctx: Ctx, fn: (l: Ledger) => void): void {
  mkdirSync(ledgerDir(ctx), { recursive: true });
  withLock(ledgerDir(ctx), () => {
    const l = readLedger(ctx);
    fn(l);
    writeAtomic(ledgerFile(ctx), `${JSON.stringify(l, null, 2)}\n`);
  });
}

const ticket = (i: LinearIssue): Ticket => ({ key: i.key, title: i.title, ...(i.url ? { url: i.url } : {}) });

/** The plan's tickets, or undefined when it has none or has not got as far as a pull request. */
function ticketsOf(s: State): PlanTickets | undefined {
  const l = s.linear;
  if (!wellFormed(l)) return undefined;
  if (s.stage !== 'learn' && s.stage !== 'closed' && !(s.stage === 'ship' && s.pullRequest)) return undefined;
  const taken = takenIssues(l);
  if (!taken.length) return undefined;
  const parents = parentKeys(taken);
  const finished = finishedIssues(s);
  const leaves = taken.filter((i) => !parents.has(i.key));
  const done = (i: LinearIssue) => finished.has(i.key);
  const byKey = new Map(taken.map((i) => [i.key, i]));
  const depth = (i: LinearIssue): number => {
    let d = 0;
    for (let p = i.parent; p && byKey.has(p) && d < 50; p = byKey.get(p)!.parent) d++;
    return d;
  };
  const { url } = prRefOf(s);
  return {
    slug: s.slug,
    title: s.title,
    branch: s.branch,
    ...(url ? { pr: url } : {}),
    at: s.pullRequest?.at ?? s.updated,
    built: leaves.filter(done).map(ticket),
    unbuilt: leaves.filter((i) => !done(i)).map(ticket),
    // An epic inside another one first: the outer one waits on it.
    epics: taken.filter((i) => parents.has(i.key)).sort((a, b) => depth(b) - depth(a)).map((i) => ({ ...ticket(i), kids: [...l.issues, ...l.known].filter((k) => k.parent === i.key).map((k) => k.key) })),
  };
}

/** Whether a plan's tickets were sent back to Todo and not brought back since. */
const sentBack = (e: Entry): boolean => e.settled?.outcome === 'closed' || !!e.told?.length || !!e.back;

/** Remember an open pull request's tickets, so the check after the merge works even when the branch is gone by then. Never fails the caller. */
export function trackPlan(ctx: Ctx, s: State): void {
  try {
    const plan = ticketsOf(s);
    if (!plan) return;
    changeLedger(ctx, (l) => {
      const was = l.plans[s.slug];
      l.plans[s.slug] = { ...plan, ...(was && was.pr === plan.pr ? { settled: was.settled, told: was.told, back: was.back } : was && sentBack(was) ? { back: true } : {}) };
    });
  } catch {
    // The plan's own branch still holds its tickets.
  }
}

/** How hard to look: ask `gh` again, use answers up to a minute old, or read only what is already on disk (hooks). */
type Look = 'fresh' | 'recent' | 'offline';

/** Whether the plan's pull request merged or closed, by GitHub's own answer when it has one; local history only when no pull request was recorded. */
function outcomeOf(ctx: Ctx, plan: PlanTickets, s: State | undefined, look: Look): PrState {
  const cache = prCacheFile(ctx.mainRoot);
  const ref = { url: plan.pr, branch: plan.branch };
  const local = (): PrState => {
    if (!s) return 'unknown';
    try {
      return mergeState(ctx.top, s.branch, targetOf(s), resolvePlanDir(s.slug, { ref: s.branch, cwd: ctx.top }) ?? '');
    } catch {
      return 'unknown';
    }
  };
  if (!plan.pr) return local();
  if (look !== 'offline') return planPrState(ctx.top, ref, cache, { fresh: look === 'fresh' });
  // GitHub's last answer stands, however old; only a pull request nobody has looked up yet is judged by local history.
  return (cachedPrState(ref, cache) ?? 'unknown') === 'unknown' ? local() : planPrState(ctx.top, ref, cache, { offline: true });
}

/** Whether the plan's pull request is merged or closed, so a status queued while it was building is out of date. */
export const finishedOnGitHub = (ctx: Ctx, s: State): boolean => {
  const plan = ticketsOf(s);
  return !!plan && ['merged', 'closed'].includes(outcomeOf(ctx, plan, s, 'recent'));
};

/** Plans whose pull request merged, closed or was reopened and whose tickets have not been checked since. */
export function unsettled(ctx: Ctx, look: Look = 'recent', slug?: string): Unsettled[] {
  const ledger = readLedger(ctx);
  const states = new Map<string, State>();
  for (const r of listPlans(ctx)) states.set(r.state.slug, r.state);
  const plans = new Map<string, PlanTickets>();
  for (const [k, e] of Object.entries(ledger.plans)) if (!states.has(k)) plans.set(k, e);
  for (const [k, s] of states) {
    const p = ticketsOf(s);
    if (p) plans.set(k, p);
  }
  const todo = [...plans.values()].filter((p) => {
    if (slug && p.slug !== slug) return false;
    const was = ledger.plans[p.slug];
    return !(was?.settled?.outcome === 'merged' && was.pr === p.pr);
  });
  if (look !== 'offline') primePrStates(ctx.top, todo.map((p) => ({ url: p.pr, branch: p.branch })), prCacheFile(ctx.mainRoot), look === 'fresh');
  const out: Unsettled[] = [];
  for (const plan of todo) {
    const state = outcomeOf(ctx, plan, states.get(plan.slug), look);
    const was = ledger.plans[plan.slug];
    const wasClosed = !!was && sentBack(was);
    if (state === 'merged') out.push({ plan, outcome: 'merged' });
    else if (state === 'closed' && was?.settled?.outcome !== 'closed') out.push({ plan, outcome: 'closed' });
    else if (state === 'open' && wasClosed) out.push({ plan, outcome: 'reopened' });
  }
  return out.sort((a, b) => (b.plan.at ?? '').localeCompare(a.plan.at ?? ''));
}

/** `unsettled`, for places where a failure must not stop the command around it. */
export function unsettledSafe(ctx: Ctx, look: Look = 'recent', slug?: string): Unsettled[] {
  try {
    return unsettled(ctx, look, slug);
  } catch {
    return [];
  }
}

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const SAID: Record<Outcome, string> = { merged: 'merged', closed: 'closed without merging', reopened: 'reopened' };

/** "2 plans' pull requests merged or closed, and their Linear tickets have not been checked", or undefined when there are none. */
export function unsettledText(list: Unsettled[]): string | undefined {
  if (!list.length) return undefined;
  if (list.length === 1) return `${list[0].plan.title}'s pull request was ${SAID[list[0].outcome]}, and its Linear tickets have not been checked since.`;
  return `${list.length} plans' pull requests merged or closed, and their Linear tickets have not been checked since.`;
}

/** Another plan still at work on each ticket: being built, or with its pull request open. */
function busyTickets(ctx: Ctx): (key: string, slug: string) => string | undefined {
  const holders: { slug: string; keys: Set<string> }[] = [];
  for (const { state: s } of listPlans(ctx)) {
    if (!wellFormed(s.linear)) continue;
    const plan = ticketsOf(s);
    const working = s.stage !== 'learn' && s.stage !== 'closed' && !s.pullRequest;
    if (working || (plan && outcomeOf(ctx, plan, s, 'recent') === 'open')) holders.push({ slug: s.slug, keys: new Set(takenIssues(s.linear).map((i) => i.key)) });
  }
  return (key, slug) => holders.find((h) => h.slug !== slug && h.keys.has(key))?.slug;
}

interface Move {
  key: string;
  tool: 'save_issue' | 'save_comment';
  payload: Record<string, string>;
  why: string;
}

/** Plans listed for one check. The first run in a repo can find dozens; reading them all at once is too much for one agent. */
const AT_ONCE = 8;

interface Verdict {
  moves: Move[];
  exceptions: { key: string; why: string }[];
  /** Keys the read left out: nothing is decided about the plan until they are read. */
  unread: string[];
}

const sameTitle = (a: string, b: string): boolean => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * What is missing in Linear for one plan. Pure: `read` is what Linear says now, `missing` the keys Linear does not
 * have. A ticket that is Done, Canceled or a Duplicate is never moved.
 */
export function judge(
  { plan, outcome }: Unsettled,
  read: Map<string, LinearIssue>,
  missing: Set<string>,
  cfg: LinearConfig | undefined,
  busy: (key: string) => string | undefined,
  told: readonly string[] = [],
): Verdict {
  const v: Verdict = { moves: [], exceptions: [], unread: [] };
  const moved = new Map<string, 'done' | 'todo' | 'inReview'>();
  const at = plan.pr ?? `\`${plan.branch}\``;
  const move = (t: Ticket, i: LinearIssue, to: 'done' | 'todo' | 'inReview', why: string): void => {
    const other = busy(t.key);
    if (other) return void v.exceptions.push({ key: t.key, why: `plan ${other} is still working on it` });
    // Ticket numbers can name different tickets in two workspaces, and a ticket can be rewritten into other work.
    if (!sameTitle(t.title, i.title)) return void v.exceptions.push({ key: t.key, why: `it is called "${i.title}" in Linear, and the plan took "${t.title}"` });
    const state = to === 'inReview' ? (statusFor(cfg, 'inReview') ?? statusFor(cfg, 'inProgress')) : statusFor(cfg, to);
    v.moves.push({ key: t.key, tool: 'save_issue', payload: { id: t.key, state: state! }, why });
    moved.set(t.key, to);
  };
  const look = (t: Ticket): LinearIssue | undefined => {
    const i = read.get(t.key);
    if (i) return i;
    if (missing.has(t.key)) v.exceptions.push({ key: t.key, why: 'Linear has no such ticket' });
    else v.unread.push(t.key);
    return undefined;
  };
  const started = (i: LinearIssue) => !settled(i, cfg) && (i.stateType === 'started' || isDone(i));

  for (const t of outcome === 'merged' ? plan.built : [...plan.built, ...plan.unbuilt]) {
    const i = look(t);
    if (!i || settled(i, cfg)) continue;
    if (outcome === 'merged') move(t, i, 'done', `${at} merged`);
    else if (outcome === 'closed' && started(i)) {
      move(t, i, 'todo', `${at} was closed without merging`);
      if (moved.has(t.key) && !told.includes(t.key))
        v.moves.push({
          key: t.key,
          tool: 'save_comment',
          payload: { issueId: t.key, body: `The pull request for this was closed without merging${plan.pr ? `: ${plan.pr}` : ''}. The work is still on the branch \`${plan.branch}\`. Back to Todo.` },
          why: `say why ${t.key} went back`,
        });
    } else if (outcome === 'reopened' && !started(i)) move(t, i, 'inReview', `${at} was reopened`);
  }
  if (outcome === 'merged') for (const t of plan.unbuilt) if (!settled(read.get(t.key), cfg) && !missing.has(t.key)) v.exceptions.push({ key: t.key, why: 'the plan merged without finishing it' });

  // Epics last: they follow what their sub-issues just became.
  for (const e of plan.epics) {
    const i = look(e);
    if (!i || settled(i, cfg)) continue;
    const kids = [...read.values()].filter((k) => k.parent === e.key);
    const have = new Set([...kids.map((k) => k.key), ...missing]);
    const absent = e.kids.filter((k) => !have.has(k) && !read.has(k));
    if (absent.length) {
      v.unread.push(...absent);
      continue;
    }
    if (!kids.length) continue;
    if (outcome === 'merged' && kids.every((k) => moved.get(k.key) === 'done' || settled(k, cfg))) move(e, i, 'done', `every sub-issue of ${e.key} is done`);
    else if (outcome === 'closed' && started(i) && kids.every((k) => moved.get(k.key) === 'todo' || (!started(k) && !settled(k, cfg)))) move(e, i, 'todo', `no sub-issue of ${e.key} is being worked on`);
    else if (outcome === 'reopened' && !started(i) && [...moved.values()].includes('inReview')) move(e, i, 'inReview', `${at} was reopened`);
  }
  v.unread = [...new Set(v.unread)];
  return v;
}

/**
 * `cairn linear settle` lists the plans to check and the tickets to read. With `--read` it takes those tickets as
 * Linear has them now and answers with the moves that are missing; a plan with none is settled. Run it again with a
 * fresh read after sending the moves. `--dry-run` answers without recording anything.
 */
export function settle(ctx: Ctx, arg: string | undefined, opts: Opts): Result {
  // In a plan's worktree only that plan: another plan's tickets are its own session's, or the main checkout's, to check.
  const slug = arg ?? ctx.plan?.slug;
  const cfg = linearConfig(loadConfig(ctx.plan?.worktree, ctx.top, ctx.mainRoot));
  if (!cfg) return { message: 'Linear is not set up for this repo, so there are no tickets to check.', data: { plans: [], read: { issues: [], epics: [] } } };
  // Only the listing asks GitHub again: the read that follows it is about the same answers.
  const list = unsettled(ctx, opts.read ? 'recent' : 'fresh', slug);
  if (!opts.read) return listing(opts.all ? list : list.slice(0, AT_ONCE), slug, opts.all ? 0 : Math.max(0, list.length - AT_ONCE));
  if (!list.length) return { message: 'Nothing left to check.', data: { plans: [], moves: [] } };

  const raw = parseJson(inputText(ctx, opts), 'the tickets read from Linear');
  const { missing: gone = [], ...doc } = raw;
  if (!Array.isArray(gone) || gone.some((k) => typeof k !== 'string')) throw new CliError('missing must be a list of ticket keys');
  const missing = new Set(gone.map((k: string) => k.toUpperCase()));
  // Every ticket can be gone from Linear: then there is nothing to read, and no link that shows the workspace.
  const none = missing.size > 0 && Array.isArray(doc.issues) && !doc.issues.length;
  if (none && typeof opts.workspace !== 'string')
    throw new Refusal('every ticket is missing, so nothing shows which Linear workspace was read', ['read any other issue of the team, take the workspace from its link (https://linear.app/<workspace>/…), and run this again with --workspace <workspace>', 'when the team has no issue you can read, stop: this may be the wrong workspace']);
  const { issues, known } = none ? { issues: [], known: [] } : readPlanImport(doc);
  const read = new Map([...known, ...issues].map((i) => [i.key, i]));
  const spaces = new Set(none ? [String(opts.workspace)] : issues.map((i) => workspaceOf(i.url)));
  if (spaces.has(undefined)) throw new Refusal('every ticket read needs its url: it shows which Linear workspace it is in', ['read them with get_issue or list_issues and pass each "url"']);
  const stored = list.flatMap(({ plan }) => [...plan.built, ...plan.unbuilt, ...plan.epics].filter((t) => read.has(t.key) || missing.has(t.key)).map((t) => t.url));
  for (const w of spaces) requireWorkspace(cfg, stored, w!);

  // Only the plans this read is about: the listing hands out a few at a time.
  const about = list.filter(({ plan }) => [...plan.built, ...plan.unbuilt, ...plan.epics].some((t) => read.has(t.key) || missing.has(t.key)));
  if (!about.length) return { message: 'None of these tickets belongs to a plan that still needs checking.', data: { plans: [], moves: [] } };
  const ledger = readLedger(ctx);
  const busy = busyTickets(ctx);
  const dry = !!opts['dry-run'];
  const done = about.map((u) => {
    const was = ledger.plans[u.plan.slug];
    const v = judge(u, read, missing, cfg, (k) => busy(k, u.plan.slug), was && was.pr === u.plan.pr ? was.told : []);
    return { ...u, ...v, settled: !v.moves.length && !v.unread.length };
  });
  if (!dry)
    changeLedger(ctx, (l) => {
      for (const d of done) {
        const was = l.plans[d.plan.slug];
        const same = was && was.pr === d.plan.pr ? was : undefined;
        const comments = d.moves.filter((m) => m.tool === 'save_comment').map((m) => m.key);
        const entry: Entry = { ...d.plan };
        // Reopened and put right: from here on it is an ordinary open pull request again.
        if (d.outcome === 'reopened') {
          if (!d.settled && same) Object.assign(entry, { settled: same.settled, told: same.told, back: same.back });
        } else {
          const told = [...new Set([...(same?.told ?? []), ...comments])];
          if (told.length) entry.told = told;
          if (d.settled) entry.settled = { outcome: d.outcome, at: now(), exceptions: d.exceptions };
        }
        l.plans[d.plan.slug] = entry;
      }
    });

  const moves = done.flatMap((d) => d.moves);
  const lines: string[] = [];
  for (const d of done) {
    const keys = (tool: Move['tool']) => d.moves.filter((m) => m.tool === tool);
    const tickets = d.outcome === 'merged' ? d.plan.built : [...d.plan.built, ...d.plan.unbuilt];
    if (d.unread.length) lines.push(`${d.plan.title}: not read yet: ${d.unread.join(', ')}.`);
    if (d.moves.length) lines.push(`${d.plan.title} (${SAID[d.outcome]}): ${keys('save_issue').map((m) => `${m.key} → ${m.payload.state}`).join(', ')}.`);
    else if (d.settled) {
      const skipped = new Set(d.exceptions.map((e) => e.key));
      const right = tickets.filter((t) => !skipped.has(t.key));
      lines.push(`${d.plan.title} (${SAID[d.outcome]}): ${right.length ? `${keysText(right)} ${right.length === 1 ? 'is' : 'are'} right in Linear` : 'no ticket to move'}.`);
    }
    // Said when the plan is settled, once; until then the same list would come back with every read.
    if (d.settled || dry) for (const e of d.exceptions) lines.push(`  Left alone: ${e.key}, ${e.why}.`);
  }
  if (moves.length) lines.push(dry ? 'Nothing was sent or recorded.' : `Send ${n(moves.length, 'update')}, read the tickets again, and run this again with the fresh read.`);
  return {
    message: lines.join('\n'),
    data: { plans: done.map((d) => ({ slug: d.plan.slug, title: d.plan.title, outcome: d.outcome, settled: d.settled, exceptions: d.exceptions, unread: d.unread })), moves },
  };
}

function listing(list: Unsettled[], slug: string | undefined, more: number): Result {
  if (!list.length) return { message: slug ? `${slug}: nothing to check. Its pull request is still open, or its tickets were checked already.` : 'Every merged or closed plan has had its tickets checked.', data: { plans: [], read: { issues: [], epics: [] } } };
  const epics = [...new Set(list.flatMap((u) => u.plan.epics.map((e) => e.key)))];
  // An epic's sub-issues by name too: one moved out of the epic, or archived, is not in its listing any more.
  const issues = [...new Set(list.flatMap((u) => [...[...u.plan.built, ...u.plan.unbuilt].map((t) => t.key), ...u.plan.epics.flatMap((e) => e.kids)]))].filter((k) => !epics.includes(k));
  return {
    message: [
      `${n(list.length, 'plan')} to check in Linear:`,
      ...list.map((u) => `  ${u.plan.title} (${u.plan.slug}): ${SAID[u.outcome]}. Tickets: ${keysText([...u.plan.built, ...u.plan.unbuilt]) || 'none'}${u.plan.epics.length ? `; epics: ${keysText(u.plan.epics)}` : ''}`),
      ...(more ? [`${n(more, 'older plan')} after these: run this again once these are checked.`] : []),
      `Read them from Linear (each epic with all its sub-issues), then pipe them to: cairn linear settle${slug ? ` ${slug}` : ''} --read`,
    ].join('\n'),
    data: { plans: list.map((u) => ({ slug: u.plan.slug, title: u.plan.title, outcome: u.outcome, pr: u.plan.pr ?? null })), more, read: { issues, epics } },
  };
}

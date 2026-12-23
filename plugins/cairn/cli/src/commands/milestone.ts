import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { loadConfig } from '../config.ts';
import { awaitingSlow } from './slow.ts';
import { commonDir, git, gitOk, gitTry, prCacheFile, readingOnce, rememberPrState } from '../git.ts';
import { isDone, linearConfig, outsideBlockers, parentKeys, parseJson, readPlanImport } from '../linear.ts';
import { context, type Ctx } from '../locate.ts';
import { briefHash, briefShort, briefText, fullText, splitMilestone, type MilestonePlan, type MilestoneRecord } from '../milestone.ts';
import { humanProof, type ProofIO } from '../proof.ts';
import { loadState } from '../state.ts';
import { isLevel, LEVELS, type Level, type LinearIssue } from '../types.ts';
import { CliError, now, pluginRoot, readText, Refusal, SLUG, writeText } from '../util.ts';
import { mutate, planCtx, type Opts, type Result } from '../shared.ts';
import { cmdLinear, inputText } from './linear.ts';
import { unsettledSafe } from './settle.ts';
import { repoBase } from '../target.ts';
import { cmdMergeCheck } from './merge.ts';
import { cmdDecide, cmdNew } from './plans.ts';
import { readAgents, readHead, readSession, toolPhrase, type Attempt, type SessionView } from '../sessions.ts';
import { hostFor, hostNamed, sh, type Card } from '../host.ts';
import { workDir } from './brief.ts';
import { copyStanding, copyUrl } from './visual.ts';
import { currentPage, drawPage, dropPage, keepPage, summaryFile, ticketsFile, writeTickets } from './milestone-page.ts';
import { approvePrdByBrief, cmdAdvance } from './stages.ts';
import { listPlans } from './status.ts';

const USAGE = `usage: cairn milestone new (--file <path> | stdin) --level mvp|standard|polished [--proofs | --no-proofs] [--summary] [--slug <slug>]
  | page [<slug>] [--summary | --no-summary | --link <url>]
  | status [<slug>] [--json] | approve [<slug>] [--human] | next [<slug>] [--json] | start <plan> [--run <slug>] | launch <plan> [--run <slug>] [--call "…"] | wait [<slug>] [--timeout <sec>] | land <plan> [--run <slug>]
  | open <plan> [--run <slug>] | session <plan> [--run <slug>] [--json] | feed <log file> (stdin)
  | hold <plan> --why "…" [--run <slug>] | hold <plan> --clear [--run <slug>] | pr [<slug>]`;

const dirOf = (ctx: Ctx) => join(commonDir(ctx.top), 'cairn', 'milestones');
const fileOf = (ctx: Ctx, slug: string) => join(dirOf(ctx), `${slug}.json`);

function save(ctx: Ctx, r: MilestoneRecord): void {
  mkdirSync(dirOf(ctx), { recursive: true });
  writeText(fileOf(ctx, r.slug), `${JSON.stringify(r, null, 2)}\n`);
}

/**
 * Re-reads the run and applies one change to it, then saves: the pane, `wait` and the milestone session read and
 * write the record at once, and a whole-record save from a stale read would drop another's change (a launch).
 */
function change(ctx: Ctx, slug: string, fn: (r: MilestoneRecord) => void): MilestoneRecord {
  const fresh = load(ctx, slug);
  fn(fresh);
  save(ctx, fresh);
  return fresh;
}

/** The run named, or the only one there is. */
function load(ctx: Ctx, slug?: string): MilestoneRecord {
  const dir = dirOf(ctx);
  const all = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')) : [];
  const pick = slug ?? (all.length === 1 ? all[0] : undefined);
  if (!pick) throw all.length ? new Refusal(`several milestone runs exist: ${all.join(', ')}`, ['name one: cairn milestone status <slug>']) : new Refusal('no milestone run has been set up in this repo', ['/cairn:milestone "<milestone name>" writes the brief']);
  const text = readText(fileOf(ctx, pick));
  if (text === undefined) throw new Refusal(`there is no milestone run named "${pick}"`, all.length ? [`runs here: ${all.join(', ')}`] : []);
  return JSON.parse(text) as MilestoneRecord;
}

const approved = (r: MilestoneRecord): boolean => !!r.approval && r.approval.hash === briefHash(r);

function requireApproved(r: MilestoneRecord): void {
  if (approved(r)) return;
  throw new Refusal(r.approval ? `the ${r.milestone} brief changed after it was approved` : `the ${r.milestone} brief is not approved yet`, [
    `show the user the brief (cairn milestone status ${r.slug}); they approve it in their own terminal: ${pluginRoot()}/cli/bin/cairn milestone approve ${r.slug} --human`,
  ]);
}

function planOf(r: MilestoneRecord, slug: string | undefined): MilestonePlan {
  const p = r.plans.find((x) => x.slug === slug);
  if (!p) throw new Refusal(slug ? `"${slug}" is not a plan of the ${r.milestone} run` : 'name the plan', [`its plans: ${r.plans.map((x) => x.slug).join(', ')}`]);
  return p;
}

const gh = (args: string[], cwd: string) => {
  const r = spawnSync('gh', args, { cwd, encoding: 'utf8', timeout: 60_000 });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

/** Where a plan of the run stands, in words for the brief. */
function stageOf(ctx: Ctx, r: MilestoneRecord): (slug: string) => string | undefined {
  let rows: ReturnType<typeof listPlans> = [];
  try {
    rows = listPlans(ctx);
  } catch {
    // No plans yet.
  }
  return (slug) => {
    if (r.landed.some((l) => l.slug === slug)) return `landed on ${r.branch}`;
    const stuck = r.held?.find((h) => h.slug === slug);
    if (stuck) return `held: ${stuck.why}`;
    const s = rows.find((x) => x.state.slug === slug)?.state;
    if (!s) return undefined;
    if (s.pullRequest && !awaitingSlow(s)) return s.pullRequest.draft ? `held: its pull request is a draft with ${s.pullRequest.notDone ?? 'something'} not done (${s.pullRequest.url})` : `ready to land (${s.pullRequest.url})`;
    return `${s.stage}${s.paused ? ', paused' : ''}`;
  };
}

export function cmdMilestone(ctx: Ctx, sub: string | undefined, arg: string | undefined, opts: Opts, io?: ProofIO): Result {
  const run = typeof opts.run === 'string' ? opts.run : undefined;
  switch (sub) {
    case 'new':
      return create(ctx, opts);
    case undefined:
    case 'status': {
      // It only reads, and lists every plan of the repo twice: each git question is asked once.
      return readingOnce(() => {
        const r = load(ctx, arg);
        return { message: (opts.full ? fullText : briefText)(r, stageOf(ctx, r)), data: { ...r, approved: approved(r), texts: undefined, pagePath: currentPage(ctx, r) ?? null, ...copyOf(ctx, r), ...statusView(ctx, r) } };
      });
    }
    case 'page':
      return page(ctx, arg, opts);
    case 'approve':
      return approve(ctx, arg, opts, io);
    case 'next':
      return next(ctx, arg);
    case 'launch':
      return launch(ctx, arg, run, opts);
    case 'wait':
      return wait(ctx, arg, opts);
    case 'open':
      return openInOrca(ctx, arg, run);
    case 'session':
      return session(ctx, arg, run);
    case 'feed':
      return feed(arg);
    case 'hold':
      return hold(ctx, arg, run, opts);
    case 'start':
      return start(ctx, arg, run);
    case 'land':
      return land(ctx, arg, run);
    case 'pr':
      return pullRequest(ctx, arg);
    default:
      throw new CliError(USAGE);
  }
}

/** Write the brief from a milestone's tickets, as the agent read them from Linear. Approves nothing and makes no branch. */
function create(ctx: Ctx, opts: Opts): Result {
  if (ctx.plan) throw new Refusal(`a milestone run is set up from the main checkout, not inside plan ${ctx.plan.slug}`, [`cd ${ctx.mainRoot}, then run this again`]);
  const cfg = linearConfig(loadConfig(ctx.top, ctx.mainRoot));
  if (!cfg) throw new Refusal('Linear is not set up for this repo: .cairn/config.json has no "linear" block', ['add "linear": { "team": "<team key, e.g. SAV>" } to .cairn/config.json, then retry']);
  if (typeof opts.level !== 'string' || !isLevel(opts.level))
    throw new Refusal('a milestone run starts only after the user has been asked how much rigor its plans need', [
      'ask the user the level question once, for the whole milestone (procedures/milestone.md, step 3)',
      `then pass --level <${LEVELS.join('|')}>`,
    ]);
  if (opts.proofs && opts['no-proofs']) throw new CliError('use --proofs or --no-proofs, not both');
  const doc = readPlanImport(parseJson(inputText(ctx, opts), 'the milestone'));
  if (!doc.milestone) throw new CliError('the milestone JSON needs "milestone": the milestone\'s name in Linear');
  const slug = typeof opts.slug === 'string' ? opts.slug : doc.milestone.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  if (!SLUG.test(slug)) throw new CliError(`"${slug}" is not a kebab-case slug: pass --slug <slug>`);

  const prev = readText(fileOf(ctx, slug));
  let keptPage: string | undefined;
  let copy: MilestoneRecord['copy'];
  if (prev !== undefined) {
    const old = JSON.parse(prev) as MilestoneRecord;
    const seen = stageOf(ctx, old);
    const started = old.plans.filter((p) => seen(p.slug)).map((p) => p.slug);
    if (started.length) throw new Refusal(`the ${old.milestone} run has plans under way: ${started.join(', ')}`, ['finish the run (cairn milestone status), or pass --slug <another slug> for a new one']);
    keptPage = old.keptPage;
    copy = old.copy;
  }

  // Work an open plan already holds stays that plan's.
  const owned = new Map<string, string>();
  try {
    for (const row of listPlans(ctx)) if (row.state.stage !== 'closed') for (const i of row.state.linear?.issues ?? []) if (!i.released) owned.set(i.key, row.state.slug);
  } catch {
    // No plans yet.
  }
  const { plans, out, problems } = splitMilestone(doc.issues, doc.known, doc.descriptions, doc.team ?? cfg.team, owned);
  if (problems.length) throw new Refusal(`the milestone is not ready for a run: ${problems.join('; ')}`, ['make the tickets cairn-ready and shorten what waits on what: /cairn:spec milestone:"<name>"', 'then read the milestone again']);
  if (!plans.length) throw new Refusal(`"${doc.milestone}" has no open ticket to build`);
  const base = repoBase(ctx);
  const r: MilestoneRecord = {
    slug,
    ...(doc.team ?? cfg.team ? { team: doc.team ?? cfg.team } : {}),
    ...(doc.project ? { project: doc.project } : {}),
    milestone: doc.milestone,
    branch: `milestone/${slug}`,
    base,
    level: opts.level as Level,
    // The level decides proofs, as for one plan; --proofs / --no-proofs override it.
    proofs: opts.proofs === true || (opts.level === 'polished' && !opts['no-proofs']),
    plans,
    out,
    issues: doc.issues,
    known: doc.known,
    texts: Object.fromEntries(doc.descriptions),
    createdAt: now(),
    landed: [],
    ...(opts.summary ? { summary: true } : {}),
    ...(keptPage ? { keptPage } : {}),
    ...(copy ? { copy } : {}),
  };
  const drawn = firstPage(ctx, r);
  save(ctx, r);
  const human = `They approve it in their own terminal with\n  ${pluginRoot()}/cli/bin/cairn milestone approve ${slug} --human`;
  return {
    message: 'page' in drawn
      ? [
          briefShort(r),
          '',
          `Page, with every ticket in full: ${drawn.page}`,
          `The same as text: cairn milestone status ${slug} --full`,
          ...(r.summary ? [`The user asked for a written summary: have the visual-writer agent write ${summaryFile(ctx, slug)} from ${ticketsFile(ctx, slug)}, then run cairn milestone page ${slug}.`] : copyLine(ctx, r)),
          '',
          `Show the user this and the page. It is the one approval of the run. ${human}`,
        ].join('\n')
      : `${fullText(r)}\n\nThe page could not be drawn (${drawn.problem}), so this text is what the user approves from: show them all of it. It is the one approval of the run. ${human}`,
    data: { slug, branch: r.branch, base, plans, out, page: 'page' in drawn ? drawn.page : null, ...copyOf(ctx, r), ...(r.summary ? { summary: summaryFile(ctx, slug), tickets: ticketsFile(ctx, slug) } : {}) },
  };
}

/** The page of a brief just written. A failed drawing leaves the brief's text to approve from. */
function firstPage(ctx: Ctx, r: MilestoneRecord): { page: string } | { problem: string } {
  try {
    dropPage(ctx, r.slug);
    writeTickets(ctx, r);
    drawPage(ctx, r, false);
    return { page: currentPage(ctx, r)! };
  } catch (e) {
    return { problem: (e as Error).message.split('\n')[0] };
  }
}

/** The page's private copy, when the repo keeps one: where it is, and whether it is missing or older than the page. */
const copyOf = (ctx: Ctx, r: MilestoneRecord) => {
  const privateCopy = copyStanding(loadConfig(ctx.top, ctx.mainRoot), currentPage(ctx, r), r.copy);
  return privateCopy ? { privateCopy } : {};
};
const copyLine = (ctx: Ctx, r: MilestoneRecord): string[] => {
  const c = copyOf(ctx, r).privateCopy;
  return c?.due ? [`This repo keeps a private copy on claude.ai: follow ${c.guide}, then run cairn milestone page ${r.slug} --link <url>.`] : [];
};

/** Draws the brief's page again, with the agent's summary when the user asked for one, and lists what each number on it stands for. */
function page(ctx: Ctx, arg: string | undefined, opts: Opts): Result {
  const r = load(ctx, arg);
  if (opts.link !== undefined) {
    const url = copyUrl(typeof opts.link === 'string' ? opts.link : undefined, loadConfig(ctx.top, ctx.mainRoot));
    const html = r.page?.html;
    if (!currentPage(ctx, r) || !html) throw new Refusal('the page does not show this brief, so it has no copy', [`cairn milestone page ${r.slug}`]);
    change(ctx, r.slug, (fresh) => {
      fresh.copy = { url, html };
    });
    return { message: `Recorded the private copy: ${url}`, data: { slug: r.slug, url } };
  }
  if (opts.summary && opts['no-summary']) throw new CliError('use --summary or --no-summary, not both');
  if (approved(r)) throw new Refusal(`the ${r.milestone} brief is approved, and its page stays as it was then`, [r.keptPage ? `it is on ${r.branch}: ${r.keptPage}` : `its text: cairn milestone status ${r.slug} --full`]);
  if (opts.summary) r.summary = true;
  if (opts['no-summary']) delete r.summary;
  writeTickets(ctx, r);
  const items = drawPage(ctx, r, !!r.summary);
  const { summary, page: drawn } = r;
  change(ctx, r.slug, (fresh) => {
    if (summary) fresh.summary = true;
    else delete fresh.summary;
    fresh.page = drawn;
  });
  const path = currentPage(ctx, r)!;
  const lines = items.map((i) => `  ${i.n}. ${i.title} (${i.where})`);
  return { message: [`Drew the ${r.milestone} brief${summary ? ' with its summary' : ''}: ${path}`, ...lines, ...copyLine(ctx, r)].join('\n'), data: { slug: r.slug, page: path, summary: !!summary, items, ...copyOf(ctx, r) } };
}

/** The one approval of a run. It takes the proof a PRD approval takes, and makes the milestone branch. */
/** The commit a run starts from: the base as checked out here, or, when the main checkout is on another branch, origin's copy of it, which is the current one. */
function startOf(ctx: Ctx, base: string): string {
  if (ctx.worktrees[0]?.branch === base) return base;
  gitTry(['fetch', '-q', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], ctx.mainRoot);
  return gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${base}`], ctx.mainRoot) ? `origin/${base}` : base;
}

function approve(ctx: Ctx, arg: string | undefined, opts: Opts, io?: ProofIO): Result {
  const r = load(ctx, arg);
  // At a terminal the user reads what they are approving before the prompt.
  if (opts.human && !io) process.stdout.write(`${briefText(r)}\n\nEvery ticket in full: ${currentPage(ctx, r) ?? `cairn milestone status ${r.slug} --full`}\n\n`);
  const proof = humanProof(ctx, opts, io);
  if (!proof)
    throw new Refusal('approvals come from the user, and this command has no proof that one did', [`the user runs, in their own terminal: cd ${ctx.mainRoot} && ${pluginRoot()}/cli/bin/cairn milestone approve ${r.slug} --human`]);
  if (approved(r)) return { message: `The ${r.milestone} brief is already approved.` };
  r.approval = { at: now(), source: proof.source, hash: briefHash(r) };
  if (!gitOk(['rev-parse', '--verify', '-q', `refs/heads/${r.branch}`], ctx.mainRoot)) git(['branch', '--no-track', r.branch, startOf(ctx, r.base)], ctx.mainRoot);
  // The approval is saved first: nothing about the page may lose it.
  save(ctx, r);
  const kept = keepPage(ctx, r);
  if ('path' in kept) {
    const { page, keptPage } = r;
    change(ctx, r.slug, (fresh) => {
      fresh.page = page;
      fresh.keptPage = keptPage;
    });
  }
  const first = r.plans.filter((p) => !p.after.length).map((p) => p.slug);
  return { message: `Brief approved. ${r.branch} starts from ${r.base}. These plans can start now: ${first.join(', ')} (cairn milestone start <plan>). ${'path' in kept ? `The brief's page is on ${r.branch}: ${kept.path}.` : `The brief's page could not be kept on ${r.branch}: ${kept.problem}.`}`, data: { slug: r.slug, branch: r.branch, canStart: first, page: 'path' in kept ? kept.path : null } };
}

/**
 * Start one plan of an approved run: its worktree from the milestone branch, its issues and their texts from the
 * brief, its PRD built from them, and that PRD approved by the brief. All in this one process, so the PRD the
 * approval covers is the one the CLI wrote from the texts the user approved.
 */
function start(ctx: Ctx, arg: string | undefined, run: string | undefined): Result {
  if (ctx.plan) throw new Refusal(`plans of a run are started from the main checkout, not inside plan ${ctx.plan.slug}`, [`cd ${ctx.mainRoot}, then run this again`]);
  const r = load(ctx, run);
  requireApproved(r);
  const plan = planOf(r, arg);
  const landed = new Set(r.landed.map((l) => l.slug));
  const waiting = plan.after.filter((a) => !landed.has(a));
  if (waiting.length) throw new Refusal(`${plan.slug} starts after ${waiting.join(', ')}, which ${waiting.length === 1 ? 'has' : 'have'} not landed on ${r.branch} yet`, ['land them first: cairn milestone land <plan>']);
  if (plan.waitsOn.length)
    throw new Refusal(`${plan.slug} waits on open work outside the run: ${plan.waitsOn.join(', ')}`, ['once that is done in Linear, read the milestone again and have the brief approved again', `or build it as a plan of its own: /cairn:new ${plan.epic ?? plan.issues[0]}`]);

  // The milestone branch as the remote has it: plans landed there through pull requests.
  gitTry(['fetch', '-q', 'origin', `${r.branch}:${r.branch}`], ctx.mainRoot);
  gitTry(['push', '-q', '-u', 'origin', r.branch], ctx.mainRoot);

  const made = cmdNew(ctx, plan.slug, { title: plan.title, from: r.branch, level: r.level, ...(r.proofs ? { proofs: true } : { 'no-proofs': true }) });
  const wt = (made.data as { worktree: string }).worktree;
  const pctx = () => context(wt);

  const inPlan = new Set(plan.issues);
  const byKey = new Map([...r.known, ...r.issues].map((i) => [i.key, i]));
  const wire = (i: LinearIssue, text: boolean) => ({ key: i.key, title: i.title, ...(i.url ? { url: i.url } : {}), ...(i.stateType ? { stateType: i.stateType } : {}), ...(i.stateName ? { stateName: i.stateName } : {}), ...(i.milestone ? { milestone: i.milestone } : {}), ...(i.parent ? { parent: i.parent } : {}), blockedBy: i.blockedBy, ...(i.labels ? { labels: i.labels } : {}), ...(text && r.texts[i.key] !== undefined ? { description: r.texts[i.key] } : {}) });
  const mine = r.issues.filter((i) => inPlan.has(i.key));
  const blockers = [...new Set(mine.flatMap((i) => i.blockedBy))].filter((b) => !inPlan.has(b) && byKey.has(b)).map((b) => wire(byKey.get(b)!, false));
  const doc = { ...(r.team ? { team: r.team } : {}), ...(r.project ? { project: r.project } : {}), milestone: r.milestone, ...(plan.epic ? { epic: plan.epic } : {}), selection: `milestone:"${r.milestone}"`, issues: mine.map((i) => wire(i, true)), known: blockers };
  cmdLinear(pctx(), 'import', undefined, { stdin: JSON.stringify(doc) });

  const pc = planCtx(pctx());
  mutate(pc, undefined, (s) => {
    s.milestone = r.slug;
  });
  cmdDecide(pctx(), 'Spec from tickets', 'Build from the tickets', { why: `the user approved the ${r.milestone} brief, which builds every plan from its tickets` });
  // A blocker another plan of the run built is on the milestone branch this plan started from.
  const plansOf = new Map(r.plans.flatMap((p) => p.issues.map((k) => [k, p.slug] as const)));
  for (const b of new Set(outsideBlockers(loadState(pc.plan.dir).linear!).map((x) => x.blocker))) {
    const by = plansOf.get(b);
    if (by && landed.has(by)) cmdDecide(pctx(), `Outside blocker: ${b}`, 'go ahead', { why: `plan ${by} built it and it is on ${r.branch}` });
  }
  cmdAdvance(pctx(), {});
  cmdLinear(pctx(), 'prd', undefined, {});
  approvePrdByBrief(pctx(), r.slug);
  const tickets = mine.filter((i) => !parentKeys(mine).has(i.key) && !isDone(i)).length;
  return {
    message: `Started plan ${plan.slug} in ${wt}, from ${r.branch}. Its PRD is built from ${tickets} ticket${tickets === 1 ? '' : 's'} and approved by the ${r.milestone} brief.\nNext, in a session of its own: cd ${wt} && cairn advance, then cairn next. It runs hands-off to its pull request into ${r.branch}.`,
    data: { slug: plan.slug, worktree: wt, branch: (made.data as { branch: string }).branch, base: r.branch },
  };
}

/** Merge a finished plan's pull request into the milestone branch, once it is not a draft and its merge check passes. */
function land(ctx: Ctx, arg: string | undefined, run: string | undefined): Result {
  let r = load(ctx, run);
  requireApproved(r);
  const plan = planOf(r, arg);
  if (r.landed.some((l) => l.slug === plan.slug)) return { message: `${plan.slug} has already landed on ${r.branch}.` };
  const row = listPlans(ctx).find((x) => x.state.slug === plan.slug);
  if (!row?.worktree) throw new Refusal(`plan ${plan.slug} has not been started`, [`cairn milestone start ${plan.slug}`]);
  const s = row.state;
  if (s.milestone !== r.slug || s.base !== r.branch) throw new Refusal(`plan ${plan.slug} was not started by this run, so it does not land on ${r.branch}`, ['its own pull request is its sign-off']);
  if (!s.pullRequest) throw new Refusal(`plan ${plan.slug} has no pull request yet (it is in ${s.stage})`, ['it opens one when its build, check and review are done']);
  if (s.pullRequest.draft)
    throw new Refusal(`plan ${plan.slug} is not done: its pull request is a draft with ${s.pullRequest.notDone ?? 'something'} not done (${s.pullRequest.url})`, [
      'it stays out of the milestone branch until that is fixed; plans that do not start after it carry on',
      'fix what the pull request lists in the plan\'s session, then cairn pr open there and land it again',
    ]);
  const checked = cmdMergeCheck(context(row.worktree), {});
  const pushed = gitTry(['push', '-q', 'origin', s.branch], row.worktree);
  if (!pushed.ok) throw new Refusal(`could not push ${s.branch}: ${pushed.out}`, ['check the remote and credentials, then land it again']);
  const head = git(['rev-parse', 'HEAD'], row.worktree);
  // GitHub works out whether a pull request can merge a moment after a push: wait for its answer before merging.
  let can = '';
  for (let n = 0; n < 15; n++) {
    const seen = gh(['pr', 'view', s.branch, '--json', 'mergeable,headRefOid', '-q', '[.mergeable, .headRefOid] | join(" ")'], row.worktree);
    const [mergeable, oid] = seen.ok ? seen.out.split(' ') : [];
    can = oid === head ? (mergeable ?? '') : 'UNKNOWN';
    if (!seen.ok || can !== 'UNKNOWN') break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  }
  if (can === 'CONFLICTING') throw new Refusal(`GitHub reports that ${plan.slug}'s pull request conflicts with ${r.branch}`, ['resolve it in the plan\'s worktree, then land it again']);
  const merged = gh(['pr', 'merge', s.branch, '--merge', '--match-head-commit', head], row.worktree);
  if (!merged.ok) throw new Refusal(`could not merge ${plan.slug}'s pull request into ${r.branch}: ${merged.out}`, ['check that gh is installed and signed in (gh auth status), then land it again']);
  gitTry(['fetch', '-q', 'origin', `${r.branch}:${r.branch}`], ctx.mainRoot);
  const sha = gitTry(['rev-parse', `refs/heads/${r.branch}`], ctx.mainRoot);
  const url = s.pullRequest.url;
  r = change(ctx, r.slug, (fresh) => {
    fresh.landed.push({ slug: plan.slug, at: now(), sha: sha.ok ? sha.out : '', url });
    fresh.held = (fresh.held ?? []).filter((h) => h.slug !== plan.slug);
  });
  rememberPrState({ url, branch: s.branch }, 'merged', prCacheFile(ctx.mainRoot));
  // The plan's tests passed on top of everything landed before it and its pull request merged: its tickets are done.
  const check = unsettledSafe(ctx, 'recent', plan.slug).length > 0;
  const landed = new Set(r.landed.map((l) => l.slug));
  const next = r.plans.filter((p) => !landed.has(p.slug) && p.after.includes(plan.slug) && p.after.every((a) => landed.has(a))).map((p) => p.slug);
  const left = r.plans.filter((p) => !landed.has(p.slug)).length;
  return {
    // The merge check's last line tells a person how to merge; this command has just done it.
    message: `${checked.message.split('\n')[0]}\nLanded ${plan.slug} on ${r.branch}.${check ? ` Check its Linear tickets: cairn linear settle ${plan.slug} (procedures/linear-settle.md).` : ''}${next.length ? ` These plans can start now: ${next.join(', ')}.` : ''}${left ? '' : ` Every plan has landed: cairn milestone pr opens the pull request to ${r.base}.`}`,
    data: { slug: plan.slug, worktree: row.worktree, landed: [...landed], canStart: next, left, checkTickets: check },
  };
}

/** Where one plan of a run stands, in the order the run moves it: the pane draws one row per lane. */
export type Lane = {
  slug: string;
  title: string;
  /** The Linear key the plan is known by: its epic's, else its one issue's. */
  key?: string;
  issues: string[];
  where: 'landed' | 'held' | 'toLand' | 'running' | 'waiting' | 'canStart';
  stage?: string;
  worktree?: string;
  why?: string;
  on?: string[];
  url?: string;
  /** The plan's latest background session, while it has one and no pull request yet. */
  session?: LaneSession;
  /** What every session of the plan cost: ended ones as kept on their launch, the latest one read live. */
  usd?: number;
  /** When cairn first launched a session for the plan. */
  startedAt?: string;
  /** The plans of the run not landed yet that start only after this one has landed. */
  blocks?: string[];
};

/** A plan's latest launch and what its session is doing. `alive` false with no pull request: it ended short. */
export type LaneSession = SessionView & { attempt: number; /** When it was launched. */ startedAt?: string; log: string; /** Set when the session runs in an Orca terminal. */ host?: 'orca' };

/** Each plan of the run and where it stands: landed, held, ready to land, building, waiting, or free to start. */
export function lanesOf(r: MilestoneRecord, rows: ReturnType<typeof listPlans>, sessions: ReadonlyMap<string, LaneSession> = new Map()): Lane[] {
  const landedBy = new Map(r.landed.map((l) => [l.slug, l]));
  const heldBy = new Map((r.held ?? []).map((h) => [h.slug, h.why]));
  const last = latest(r);
  // As the brief counts them: an epic or other parent holds tickets and is none, and one closed before the run is not built.
  const parents = parentKeys(r.issues ?? []);
  const closed = new Set((r.issues ?? []).filter(isDone).map((i) => i.key));
  return r.plans.map((p): Lane => {
    const key = p.epic ?? (p.issues.length === 1 ? p.issues[0] : undefined);
    const mine = (r.attempts ?? []).filter((a) => a.plan === p.slug);
    const usd = mine.reduce((n, a) => n + (a.usd ?? (last.get(p.slug) === a ? (sessions.get(p.slug)?.usd ?? 0) : 0)), 0);
    const blocks = r.plans.filter((x) => !landedBy.has(x.slug) && x.after.includes(p.slug)).map((x) => x.slug);
    const told = {
      ...(mine.length ? { usd: Math.round(usd * 100) / 100, startedAt: mine[0]!.startedAt } : {}),
      ...(blocks.length ? { blocks } : {}),
    };
    // The tickets the plan builds.
    const base = { slug: p.slug, title: p.title, ...(key ? { key } : {}), issues: p.issues.filter((k) => k !== p.epic && !parents.has(k) && !closed.has(k)), ...told };
    const done = landedBy.get(p.slug);
    const row = rows.find((x) => x.state.slug === p.slug);
    if (done) return { ...base, where: 'landed', ...(done.url ? { url: done.url } : {}), ...(row?.worktree ? { worktree: row.worktree } : {}) };
    const s = row?.state;
    const at = { ...(s ? { stage: s.stage } : {}), ...(row?.worktree ? { worktree: row.worktree } : {}) };
    if (heldBy.has(p.slug)) return { ...base, ...at, where: 'held', why: heldBy.get(p.slug)! };
    if (s?.pullRequest && !awaitingSlow(s)) {
      const pr = s.pullRequest;
      return pr.draft ? { ...base, ...at, where: 'held', why: `its pull request is a draft with ${pr.notDone ?? 'something'} not done (${pr.url})`, url: pr.url } : { ...base, ...at, where: 'toLand', url: pr.url };
    }
    const session = sessions.get(p.slug);
    if (s && row?.worktree) return s.paused ? { ...base, ...at, where: 'held', why: 'the plan is paused' } : { ...base, ...at, where: 'running', ...(session ? { session } : {}) };
    if (p.waitsOn.length) return { ...base, where: 'waiting', on: p.waitsOn };
    const after = p.after.filter((a) => !landedBy.has(a));
    return after.length ? { ...base, where: 'waiting', on: after } : { ...base, where: 'canStart' };
  });
}

function rowsOf(ctx: Ctx): ReturnType<typeof listPlans> {
  try {
    return listPlans(ctx);
  } catch {
    return []; // No plans yet.
  }
}

/**
 * What the run can do now: plans to land (pull request open and ready), plans to start (everything they start after
 * has landed, up to the cap of plans building at once), and where the rest stand. `session` is the command that runs
 * a plan unattended in its worktree.
 */
function next(ctx: Ctx, arg: string | undefined): Result {
  const r = load(ctx, arg);
  requireApproved(r);
  const v = view(ctx, r);
  const host = hostFor(loadConfig(ctx.top, ctx.mainRoot), ctx.mainRoot)?.name;
  const lines = [
    `${r.milestone}: ${v.landed.length} of ${r.plans.length} plans landed${v.costUsd > 0 ? `, $${v.costUsd.toFixed(2)} spent of $${v.budgetTotalUsd}` : ''}.`,
    ...(v.toLand.length ? [`Land now: ${v.toLand.join(', ')} (cairn milestone land <plan>).`] : []),
    ...(v.toRelaunch.length ? [`Run again: ${v.toRelaunch.join(', ')}: the session ended with no pull request (cairn milestone launch <plan>).`] : []),
    ...(v.toStart.length ? [`Start now: ${v.toStart.join(', ')} (cairn milestone launch <plan>).`] : []),
    ...(v.running.length ? [`Building: ${v.running.map((x) => `${x.slug} (${x.stage})`).join(', ')}.`] : []),
    ...(v.needsYou.length ? [`Waiting on you: ${v.needsYou.join(', ')} (answer in that plan's own session).`] : []),
    ...v.held.map((h) => `Held: ${h.slug}, ${h.why}.`),
    ...v.waiting.map((w) => `Waiting: ${w.slug}, on ${w.on.join(', ')}.`),
    ...(host ? ['In Orca: each plan session runs in its own Orca terminal, and each plan\'s card on Orca\'s board says where it stands.'] : []),
    ...(v.done ? [v.landed.length ? `Nothing more can move: cairn milestone pr ${r.pullRequest ? 'updates' : 'opens'} the pull request to ${r.base}.` : 'Nothing can move, and no plan has landed.'] : []),
  ];
  const { lanes: _lanes, ...data } = v;
  return { message: lines.join('\n'), data: { slug: r.slug, branch: r.branch, ...data, ...(host ? { host } : {}) } };
}

/** The status view: the lanes with each session read, and the run's cost; without an approval, the lanes alone. */
function statusView(ctx: Ctx, r: MilestoneRecord) {
  if (!approved(r)) return { lanes: lanesOf(r, rowsOf(ctx)) };
  const v = view(ctx, r, false);
  // The run started when the brief was approved: wall time and the spend rate count from there.
  return { lanes: v.lanes, costUsd: v.costUsd, budgetTotalUsd: v.budgetTotalUsd, ...(r.approval ? { startedAt: r.approval.at } : {}) };
}

/** Each plan's latest launch. */
function latest(r: MilestoneRecord): Map<string, Attempt> {
  const m = new Map<string, Attempt>();
  for (const a of r.attempts ?? []) m.set(a.plan, a);
  return m;
}

/**
 * Where the run stands, with every plan's latest session read. Settles first: a second session of a plan that ended
 * with no pull request holds the plan, and an ended session's cost is kept on its launch. With `persist`, those go to
 * the record; without (`status`, which the pane runs every few seconds), they are only shown.
 */
function view(ctx: Ctx, r: MilestoneRecord, persist = true) {
  const cfg = loadConfig(ctx.top, ctx.mainRoot).milestone ?? {};
  const cap = Math.max(1, cfg.maxPlans ?? 2);
  const budget = cfg.budgetUsd ?? 15;
  const rows = rowsOf(ctx);
  const ends: { sessionId: string; usd?: number }[] = [];
  const sessions = new Map<string, LaneSession>();
  const closed = new Set<string>();
  const endedNow = new Set<string>();
  for (const a of latest(r).values()) {
    const seen = readSession(a);
    if (!seen.alive && a.endedAt === undefined) {
      endedNow.add(a.plan);
      a.endedAt = now();
      if (seen.usd !== undefined) a.usd = seen.usd;
      ends.push({ sessionId: a.sessionId, ...(seen.usd !== undefined ? { usd: seen.usd } : {}) });
      // Someone closed its terminal in Orca: a stop, not a crash. Asked only when the answer is kept.
      if (persist && a.host && a.terminal && hostNamed(a.host).stopped(a.terminal) === true) closed.add(a.plan);
    }
    sessions.set(a.plan, { ...seen, attempt: a.n, startedAt: a.startedAt, log: a.log, ...(a.host ? { host: a.host } : {}) });
  }
  // Ended short twice, or stopped in Orca: held, so nothing starts it again. Only as it ends: a hold the user cleared stays cleared.
  const holds: { slug: string; why: string; at: string }[] = [];
  for (const l of lanesOf(r, rows, sessions)) {
    const se = l.session;
    if (l.where !== 'running' || !se || se.alive || !endedNow.has(l.slug)) continue;
    const why = closed.has(l.slug) ? `its terminal was closed in Orca (log: ${se.log})` : se.attempt >= 2 ? `its session ended twice with no pull request (log: ${se.log})` : undefined;
    if (why === undefined) continue;
    const h = { slug: l.slug, why, at: now() };
    (r.held ??= []).push(h);
    holds.push(h);
  }
  if (persist && (ends.length || holds.length))
    change(ctx, r.slug, (fresh) => {
      for (const e of ends) {
        const a = fresh.attempts?.find((x) => x.sessionId === e.sessionId);
        if (a && a.endedAt === undefined) Object.assign(a, { endedAt: now() }, e.usd !== undefined ? { usd: e.usd } : {});
      }
      for (const h of holds) if (!(fresh.held ?? []).some((x) => x.slug === h.slug)) (fresh.held ??= []).push(h);
    });
  const lanes = lanesOf(r, rows, sessions);
  const ended = (l: Lane) => l.where === 'running' && l.session !== undefined && !l.session.alive;
  const toLand = lanes.filter((l) => l.where === 'toLand').map((l) => l.slug);
  const toRelaunch = lanes.filter(ended).map((l) => l.slug);
  const running = lanes.flatMap((l) => (l.where === 'running' && l.worktree && !ended(l) ? [{ slug: l.slug, stage: l.stage ?? '', worktree: l.worktree, ...(l.session ? { session: l.session } : {}) }] : []));
  const held = lanes.flatMap((l) => (l.where === 'held' ? [{ slug: l.slug, why: l.why ?? '' }] : []));
  const canStart = lanes.filter((l) => l.where === 'canStart').map((l) => l.slug);
  const waiting = lanes.flatMap((l) => (l.where === 'waiting' ? [{ slug: l.slug, on: l.on ?? [] }] : []));
  const toStart = canStart.slice(0, Math.max(0, cap - running.length - toRelaunch.length));
  const needsYou = rows.filter((x) => lanes.some((l) => l.slug === x.state.slug && l.where === 'running') && asking(x.state)).map((x) => x.state.slug);
  if (persist) syncCards(ctx, r, lanes, needsYou, rows);
  // Ended sessions keep their cost on their launch; a running one is read live.
  const last = latest(r);
  const costUsd = (r.attempts ?? []).reduce((n, a) => n + (a.usd ?? (last.get(a.plan) === a ? (sessions.get(a.plan)?.usd ?? 0) : 0)), 0);
  // Nothing can move: every plan left is held, or waits on one that is, or on work outside the run.
  const done = !toLand.length && !toStart.length && !running.length && !toRelaunch.length;
  return { lanes, toLand, toRelaunch, toStart, running, held, waiting, needsYou, landed: r.landed.map((l) => l.slug), done, maxPlans: cap, budgetUsd: budget, budgetTotalUsd: budget * r.plans.length, costUsd: Math.round(costUsd * 100) / 100 };
}

/** What a plan's card on Orca's board says where it stands; undefined for a plan with no worktree to show. */
export function cardOf(l: Lane, needsYou: boolean, s: { phases?: { tasks: { status: string }[] }[] } | undefined, branch: string): Card | undefined {
  const issue = l.key ? { issue: l.key } : {};
  const n = Number(/\/pull\/(\d+)/.exec(l.url ?? '')?.[1]);
  const pr = n > 0 ? { pr: n } : {};
  switch (l.where) {
    case 'landed':
      return { status: 'completed', comment: `Landed on ${branch}`, ...issue, ...pr };
    case 'toLand':
      return { status: 'in-review', comment: 'Ready to land', ...issue, ...pr, unread: true };
    case 'held':
      // People read the board: the log's path stays in cairn's own messages.
      return { status: 'in-progress', comment: `Held: ${(l.why ?? '').replace(/ \(log: [^)]*\)$/, '')}`.slice(0, 200), ...issue, ...pr, unread: true };
    case 'running': {
      if (needsYou) return { status: 'in-progress', comment: 'Needs you', ...issue, unread: true };
      const tasks = (s?.phases ?? []).flatMap((p) => p.tasks);
      const stage = (l.stage ?? '').replace(/^./, (c) => c.toUpperCase());
      return { status: 'in-progress', comment: tasks.length ? `${stage} ${tasks.filter((t) => t.status === 'done').length}/${tasks.length}` : stage, ...issue };
    }
    default:
      return undefined;
  }
}

/** Each plan's card on Orca's board, when cairn works through Orca: sent only when what it says changed. */
function syncCards(ctx: Ctx, r: MilestoneRecord, lanes: Lane[], needsYou: string[], rows: ReturnType<typeof listPlans>) {
  const host = hostFor(loadConfig(ctx.top, ctx.mainRoot), ctx.mainRoot);
  if (host === undefined) return;
  const said: Record<string, string> = {};
  for (const l of lanes) {
    if (!l.worktree) continue;
    const c = cardOf(l, needsYou.includes(l.slug), rows.find((x) => x.state.slug === l.slug)?.state, r.branch);
    if (!c) continue;
    const sig = JSON.stringify(c);
    if (r.cards?.[l.slug] !== sig && host.card(l.worktree, c)) said[l.slug] = sig;
  }
  if (Object.keys(said).length)
    change(ctx, r.slug, (fresh) => {
      fresh.cards = { ...fresh.cards, ...said };
    });
}

/** The plan's agent waits on the person: at its approval stop, or asking. */
const asking = (s: { stage: string; step?: { stage: string; name: string } }) => s.step !== undefined && s.step.stage === s.stage && (s.step.name === 'approving' || s.step.name === 'asking');

/** `claude`, or a stand-in named by CAIRN_CLAUDE (tests). */
const claudeBin = () => process.env.CAIRN_CLAUDE || 'claude';

/**
 * What a plan's session needs in its environment. `claude -p` stops waiting on background agents after 10 minutes
 * by default and ends the session, which cut plan sessions off while a proof-writer was still running; 0 turns that
 * limit off (the run has its own budget and `milestone wait` watches it).
 */
export const SESSION_ENV: Readonly<Record<string, string>> = { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0' };

/**
 * Start a plan's background session: the plan first if it has no worktree, then `claude -p` detached in its worktree,
 * under a session id cairn chose, so its transcript and its process can be watched. Each launch is kept in the record.
 */
function launch(ctx: Ctx, arg: string | undefined, run: string | undefined, opts: Opts): Result {
  if (ctx.plan) throw new Refusal(`plans of a run are launched from the main checkout, not inside plan ${ctx.plan.slug}`, [`cd ${ctx.mainRoot}, then run this again`]);
  let r = load(ctx, run);
  requireApproved(r);
  const plan = planOf(r, arg);
  if (r.landed.some((l) => l.slug === plan.slug)) throw new Refusal(`${plan.slug} has already landed on ${r.branch}`);
  const held = r.held?.find((h) => h.slug === plan.slug);
  if (held) throw new Refusal(`${plan.slug} is held: ${held.why}`, [`once it is fixed: cairn milestone hold ${plan.slug} --clear`]);
  let v = view(ctx, r);
  r = load(ctx, r.slug);
  if (v.running.some((x) => x.slug === plan.slug && x.session?.alive)) throw new Refusal(`${plan.slug}'s session is already running`, ['cairn milestone wait returns when it ends']);
  if (v.toLand.includes(plan.slug)) throw new Refusal(`${plan.slug} has its pull request ready`, [`land it: cairn milestone land ${plan.slug}`]);
  const isNew = !v.running.some((x) => x.slug === plan.slug) && !v.toRelaunch.includes(plan.slug);
  const live = v.running.filter((x) => x.session?.alive).length;
  if (live >= v.maxPlans) {
    const why = typeof opts.call === 'string' ? opts.call.trim() : '';
    if (!why) throw new Refusal(`${live} plan sessions are already running, the most milestone.maxPlans allows (${v.maxPlans})`, ['wait for one to end: cairn milestone wait', 'or go past the limit, saying why: add --call "<why>"']);
    change(ctx, r.slug, (fresh) => (fresh.calls ??= []).push({ at: now(), what: `launched ${plan.slug} past maxPlans (${v.maxPlans})`, why }));
  }
  let started = '';
  if (isNew && !rowsOf(ctx).some((x) => x.state.slug === plan.slug && x.worktree)) {
    started = `${start(ctx, plan.slug, r.slug).message.split('\n')[0]}\n`;
    // `ctx` listed the worktrees before this one was made.
    ctx = context(ctx.cwd);
    r = load(ctx, r.slug);
    v = view(ctx, r);
  }
  const wt = rowsOf(ctx).find((x) => x.state.slug === plan.slug)?.worktree;
  if (!wt) throw new Refusal(`${plan.slug} has no worktree to run in`, [`cairn milestone start ${plan.slug}`]);
  const n = (r.attempts ?? []).filter((a) => a.plan === plan.slug).length + 1;
  const dir = join(workDir(planCtx(context(wt))), 'sessions');
  mkdirSync(dir, { recursive: true });
  const log = join(dir, `${n}.log`);
  const sessionId = randomUUID();
  // Never --bare: it would skip the plugin's hooks, and the guards with them.
  const args = ['-p', `/cairn:resume ${plan.slug}`, '--session-id', sessionId, '--permission-mode', 'auto', '--max-budget-usd', String(v.budgetUsd)];
  const key = plan.epic ?? (plan.issues.length === 1 ? plan.issues[0] : undefined);
  const host = hostFor(loadConfig(ctx.top, ctx.mainRoot), ctx.mainRoot);
  const inHost = host?.startSession({ worktree: wt, title: `${key ? `${key} ` : ''}${plan.slug}`, command: sessionCommand(args, log), sessionId });
  let pid: number;
  if (inHost) pid = inHost.pid;
  else {
    const out = openSync(log, 'a');
    const child = spawn(claudeBin(), args, { cwd: wt, detached: true, stdio: ['ignore', out, out], env: { ...process.env, ...SESSION_ENV } });
    closeSync(out);
    if (child.pid === undefined) throw new CliError(`could not start ${claudeBin()} for ${plan.slug} (see ${log})`);
    child.unref();
    pid = child.pid;
  }
  const where = host && inHost ? { host: host.name, terminal: inHost.handle } : {};
  change(ctx, r.slug, (fresh) => (fresh.attempts ??= []).push({ plan: plan.slug, n, sessionId, pid, startedAt: now(), log, ...where }));
  return {
    message: `${started}Launched ${plan.slug}'s session${n > 1 ? ` (run ${n})` : ''} ${inHost ? 'in an Orca terminal' : 'in the background'}, in ${wt}. Its output goes to ${log}. cairn milestone wait returns when it needs you.`,
    data: { slug: plan.slug, worktree: wt, attempt: n, sessionId, pid, log, ...where },
  };
}

/** This CLI, as a command line: the bundle, or what CAIRN_SELF names (tests). */
const self = () => [process.execPath, process.env.CAIRN_SELF || process.argv[1] || 'cairn'];

/** A session's shell command line for a workspace terminal: its stream turned into one line per step, on screen and in the log. */
const sessionCommand = (args: string[], log: string) =>
  `${['env', ...Object.entries(SESSION_ENV).map(([k, v]) => `${k}=${v}`), claudeBin(), ...args, '--verbose', '--output-format', 'stream-json'].map(sh).join(' ')} 2>&1 | ${[...self(), 'milestone', 'feed', log].map(sh).join(' ')}`;

/** One line a person reads, from one line of a session's stream; undefined for what says nothing. */
export function feedLine(line: string): string | undefined {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return line.trim() || undefined;
  }
  if (o === null || typeof o !== 'object') return undefined;
  const pad = typeof o.parent_tool_use_id === 'string' ? '    ' : '';
  if (o.type === 'system' && o.subtype === 'init') return 'Session started';
  if (o.type === 'assistant') {
    const blocks = (o.message as { content?: unknown } | undefined)?.content;
    const out = (Array.isArray(blocks) ? (blocks as Record<string, unknown>[]) : []).flatMap((b) => {
      if (b.type === 'tool_use' && typeof b.name === 'string') return [`${pad}▸ ${toolPhrase(b.name, b.input)}`];
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) return [`${pad}${b.text.trim().split('\n')[0]!.slice(0, 200)}`];
      return [];
    });
    return out.length ? out.join('\n') : undefined;
  }
  if (o.type === 'result') {
    const usd = typeof o.total_cost_usd === 'number' ? ` · $${o.total_cost_usd.toFixed(2)}` : '';
    const said = typeof o.result === 'string' && o.result.trim() ? `\n${o.result.trim()}` : '';
    return `${o.is_error === true ? 'Session stopped' : 'Session done'}${usd}${said}`;
  }
  return undefined;
}

/** Read a session's stream on stdin to its end: each step as a line, on screen and in the log. */
function feed(log: string | undefined): Result {
  if (!log) throw new CliError('usage: cairn milestone feed <log file> (reads a session stream on stdin)');
  let last = '';
  const say = (line: string) => {
    // The closing result repeats the last thing the session said: once is enough.
    const [head, ...said] = line.split('\n');
    const t = said.join('\n') === last ? head! : line;
    last = t.split('\n').at(-1)!;
    writeSync(1, `${t}\n`);
    appendFileSync(log, `${t}\n`);
  };
  const dec = new StringDecoder('utf8');
  const buf = Buffer.alloc(64 * 1024);
  let rest = '';
  for (;;) {
    let n = 0;
    try {
      n = readSync(0, buf, 0, buf.length, null);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EAGAIN') {
        sleep(50);
        continue;
      }
      if ((e as NodeJS.ErrnoException).code === 'EOF') break;
      throw e;
    }
    if (n === 0) break;
    rest += dec.write(buf.subarray(0, n));
    for (let i = rest.indexOf('\n'); i >= 0; i = rest.indexOf('\n')) {
      const t = feedLine(rest.slice(0, i));
      rest = rest.slice(i + 1);
      if (t !== undefined) say(t);
    }
  }
  const t = feedLine(rest + dec.end());
  if (t !== undefined) say(t);
  return { message: '' };
}

/** A plan's latest session with every subagent in full: what the pane draws the plan's cards from. Reads that plan alone, and writes nothing. */
function session(ctx: Ctx, arg: string | undefined, run: string | undefined): Result {
  const r = load(ctx, run);
  const plan = planOf(r, arg);
  const a = latest(r).get(plan.slug);
  if (!a) throw new Refusal(`${plan.slug} has no session: cairn has not launched one`, [`cairn milestone launch ${plan.slug}`]);
  const agents = readAgents(a);
  const said = agents.map((x) => `- ${x.title}: ${x.status}, ${x.steps} step${x.steps === 1 ? '' : 's'}${x.call ?? x.lastCall ? ` · ${x.call ?? x.lastCall}` : ''}`);
  return {
    message: [`${plan.slug}'s session (run ${a.n}): ${agents.length} agent${agents.length === 1 ? '' : 's'}`, ...said].join('\n'),
    data: { slug: plan.slug, run: r.slug, attempt: a.n, startedAt: a.startedAt, ...readHead(a), agents },
  };
}

/** Bring a plan's session terminal to the front in Orca. */
function openInOrca(ctx: Ctx, arg: string | undefined, run: string | undefined): Result {
  const r = load(ctx, run);
  const plan = planOf(r, arg);
  const a = latest(r).get(plan.slug);
  if (!a?.host || !a.terminal) throw new Refusal(`${plan.slug} has no session in an Orca terminal`);
  if (!hostNamed(a.host).show(a.terminal)) throw new Refusal(`Orca could not show ${plan.slug}'s terminal`, ['it may have been closed, or Orca restarted: look for it in Orca\'s sidebar']);
  return { message: `Showing ${plan.slug}'s session in Orca.` };
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Block until the run needs the milestone session: a plan to land, to run again or newly held, one asking for the
 * person, one free to start, the run done, or the timeout. Polls every 10 seconds.
 */
function wait(ctx: Ctx, arg: string | undefined, opts: Opts): Result {
  const slug = load(ctx, arg).slug;
  const timeoutSec = Number(opts.timeout ?? 1800);
  const until = Date.now() + (Number.isFinite(timeoutSec) && timeoutSec >= 0 ? timeoutSec : 1800) * 1000;
  const heldAtStart = new Set((load(ctx, slug).held ?? []).map((h) => h.slug));
  // A plan already waiting on the person when this wait began was reported before: only a new one wakes the session.
  const askingAtStart = new Set(view(ctx, load(ctx, slug)).needsYou);
  for (;;) {
    const r = load(ctx, slug);
    requireApproved(r);
    const v = view(ctx, r);
    const newlyHeld = v.held.filter((h) => !heldAtStart.has(h.slug));
    const why = [
      ...v.toLand.map((p) => `${p} is ready to land`),
      ...v.toRelaunch.map((p) => `${p}'s session ended with no pull request`),
      ...newlyHeld.map((h) => `${h.slug} is held: ${h.why}`),
      ...v.needsYou.filter((p) => !askingAtStart.has(p)).map((p) => `${p} waits on the person`),
      ...v.toStart.map((p) => `${p} can start`),
      ...(v.done ? ['nothing more can move'] : []),
    ];
    if (why.length || Date.now() >= until) {
      const { lanes: _lanes, ...data } = v;
      return { message: why.length ? `${why.join('.\n')}.\nRun cairn milestone next.` : 'Nothing changed; still building. Run cairn milestone wait again.', data: { slug, reasons: why, ...data } };
    }
    sleep(Math.min(10_000, Math.max(0, until - Date.now())));
  }
}

/** Stop moving a plan, with the reason: one whose session ended twice with no pull request. Plans that do not start after it carry on. */
function hold(ctx: Ctx, arg: string | undefined, run: string | undefined, opts: Opts): Result {
  const r = load(ctx, run);
  const plan = planOf(r, arg);
  const rest = (r.held ?? []).filter((h) => h.slug !== plan.slug);
  if (opts.clear) {
    change(ctx, r.slug, (fresh) => {
      fresh.held = (fresh.held ?? []).filter((h) => h.slug !== plan.slug);
    });
    return { message: `${plan.slug} is no longer held.` };
  }
  const why = typeof opts.why === 'string' ? opts.why.trim() : '';
  if (!why) throw new CliError('usage: cairn milestone hold <plan> --why "<what stopped it>" | cairn milestone hold <plan> --clear');
  if (r.landed.some((l) => l.slug === plan.slug)) throw new Refusal(`${plan.slug} has already landed on ${r.branch}`);
  change(ctx, r.slug, (fresh) => {
    fresh.held = [...(fresh.held ?? []).filter((h) => h.slug !== plan.slug), { slug: plan.slug, why, at: now() }];
  });
  return { message: `Holding ${plan.slug}: ${why}. Plans that do not start after it carry on.` };
}

/** The one pull request of the run, milestone branch to base: a draft while any plan has not landed. */
function pullRequest(ctx: Ctx, arg: string | undefined): Result {
  const r = load(ctx, arg);
  requireApproved(r);
  if (!r.landed.length) throw new Refusal(`no plan has landed on ${r.branch} yet`, ['cairn milestone status shows where each plan stands']);
  const seen = stageOf(ctx, r);
  const landed = new Set(r.landed.map((l) => l.slug));
  const held = r.plans.filter((p) => !landed.has(p.slug));
  const keys = r.plans.filter((p) => landed.has(p.slug)).flatMap((p) => p.issues);
  const body = [
    `## ${r.milestone}`,
    '',
    `${r.landed.length} of ${r.plans.length} plans landed on \`${r.branch}\`. Each was built from its Linear tickets, checked and reviewed in a pull request of its own, and merged here after its tests passed on top of the plans before it. Merging this is the sign-off for the milestone.`,
    '',
    '### Landed',
    ...r.landed.map((l) => `- ${l.slug}${l.url ? `: ${l.url}` : ''}`),
    ...(held.length ? ['', '### Not landed', ...held.map((p) => `- ${p.slug}: ${seen(p.slug) ?? 'not started'}`)] : []),
    ...(r.out.length ? ['', '### Left out of the run', ...r.out.map((o) => `- ${o.key}: ${o.reason}`)] : []),
    '',
    // No closing word: each plan's own pull request closes its tickets, and Linear keeps a ticket open while any pull
    // request that says it closes it is still open.
    ...(keys.length ? [`Tickets in the landed plans: ${keys.join(', ')}`] : []),
    ...(r.keptPage ? ['', `The brief as approved: \`${r.keptPage}\` (open it in a browser)`] : []),
  ].join('\n');
  const title = `${r.milestone}${held.length ? ` (${r.landed.length} of ${r.plans.length} plans)` : ''}`;
  const draft = held.length > 0;
  const cwd = ctx.mainRoot;
  const view = gh(['pr', 'view', r.branch, '--json', 'url,isDraft,state', '-q', '[.url, (.isDraft|tostring), .state] | join(" ")'], cwd);
  const [seenUrl, seenDraft, seenState] = view.ok ? view.out.split(' ') : [];
  let url = seenUrl;
  if (view.ok && seenState === 'OPEN') {
    const edited = gh(['pr', 'edit', r.branch, '--title', title, '--body', body], cwd);
    if (!edited.ok) throw new Refusal(`could not update the pull request: ${edited.out}`);
    if (String(draft) !== seenDraft) gh(['pr', 'ready', r.branch, ...(draft ? ['--undo'] : [])], cwd);
  } else {
    const made = gh(['pr', 'create', '--base', r.base, '--head', r.branch, '--title', title, '--body', body, ...(draft ? ['--draft'] : [])], cwd);
    if (!made.ok) throw new Refusal(`could not open the pull request: ${made.out}`, ['check that gh is installed and signed in (gh auth status), then run cairn milestone pr again']);
    url = made.out.split('\n').filter((l) => /^https?:\/\//.test(l)).pop() ?? made.out;
  }
  change(ctx, r.slug, (fresh) => {
    fresh.pullRequest = { url: url as string, draft, at: now() };
  });
  return { message: `Milestone pull request ${draft ? `opened as a draft (${held.length} plan${held.length === 1 ? '' : 's'} not landed)` : 'opened, ready to merge'}: ${url}\nThe user merging it is the sign-off for ${r.milestone}.`, data: { url, draft, title, body } };
}

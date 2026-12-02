import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../config.ts';
import { commonDir, git, gitOk, gitTry } from '../git.ts';
import { isDone, linearConfig, outsideBlockers, parentKeys, parseJson, readPlanImport } from '../linear.ts';
import { context, type Ctx } from '../locate.ts';
import { briefHash, briefText, splitMilestone, type MilestonePlan, type MilestoneRecord } from '../milestone.ts';
import { humanProof, type ProofIO } from '../proof.ts';
import { loadState } from '../state.ts';
import { isLevel, LEVELS, type Level, type LinearIssue } from '../types.ts';
import { CliError, now, pluginRoot, readText, Refusal, SLUG, writeText } from '../util.ts';
import { mutate, planCtx, type Opts, type Result } from '../shared.ts';
import { cmdLinear, inputText, queueDone } from './linear.ts';
import { cmdMergeCheck } from './merge.ts';
import { cmdDecide, cmdNew } from './plans.ts';
import { approvePrdByBrief, cmdAdvance } from './stages.ts';
import { listPlans } from './status.ts';

const USAGE = `usage: cairn milestone new (--file <path> | stdin) --level mvp|standard|polished (--proofs | --no-proofs) [--slug <slug>]
  | status [<slug>] [--json] | approve [<slug>] [--human] | next [<slug>] [--json] | start <plan> [--run <slug>] | land <plan> [--run <slug>]
  | hold <plan> --why "…" [--run <slug>] | hold <plan> --clear [--run <slug>] | pr [<slug>]`;

const dirOf = (ctx: Ctx) => join(commonDir(ctx.top), 'cairn', 'milestones');
const fileOf = (ctx: Ctx, slug: string) => join(dirOf(ctx), `${slug}.json`);

function save(ctx: Ctx, r: MilestoneRecord): void {
  mkdirSync(dirOf(ctx), { recursive: true });
  writeText(fileOf(ctx, r.slug), `${JSON.stringify(r, null, 2)}\n`);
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
    if (s.pullRequest) return s.pullRequest.draft ? `held: its pull request is a draft with ${s.pullRequest.notDone ?? 'something'} not done (${s.pullRequest.url})` : `ready to land (${s.pullRequest.url})`;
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
      const r = load(ctx, arg);
      return { message: briefText(r, stageOf(ctx, r)), data: { ...r, approved: approved(r), texts: undefined, lanes: lanesOf(r, rowsOf(ctx)) } };
    }
    case 'approve':
      return approve(ctx, arg, opts, io);
    case 'next':
      return next(ctx, arg);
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
  if (typeof opts.level !== 'string' || !isLevel(opts.level) || (!opts.proofs && !opts['no-proofs']) || (opts.proofs && opts['no-proofs']))
    throw new Refusal('a milestone run starts only after the user has been asked how much rigor its plans need and whether to prove the end state', [
      'ask the user both questions once, for the whole milestone (procedures/milestone.md, step 3)',
      `then pass --level <${LEVELS.join('|')}> and --proofs or --no-proofs`,
    ]);
  const doc = readPlanImport(parseJson(inputText(ctx, opts), 'the milestone'));
  if (!doc.milestone) throw new CliError('the milestone JSON needs "milestone": the milestone\'s name in Linear');
  const slug = typeof opts.slug === 'string' ? opts.slug : doc.milestone.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  if (!SLUG.test(slug)) throw new CliError(`"${slug}" is not a kebab-case slug: pass --slug <slug>`);

  const prev = readText(fileOf(ctx, slug));
  if (prev !== undefined) {
    const old = JSON.parse(prev) as MilestoneRecord;
    const seen = stageOf(ctx, old);
    const started = old.plans.filter((p) => seen(p.slug)).map((p) => p.slug);
    if (started.length) throw new Refusal(`the ${old.milestone} run has plans under way: ${started.join(', ')}`, ['finish the run (cairn milestone status), or pass --slug <another slug> for a new one']);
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
  const base = ctx.worktrees[0]?.branch ?? ctx.branch;
  const r: MilestoneRecord = {
    slug,
    ...(doc.team ?? cfg.team ? { team: doc.team ?? cfg.team } : {}),
    ...(doc.project ? { project: doc.project } : {}),
    milestone: doc.milestone,
    branch: `milestone/${slug}`,
    base,
    level: opts.level as Level,
    proofs: opts.proofs === true,
    plans,
    out,
    issues: doc.issues,
    known: doc.known,
    texts: Object.fromEntries(doc.descriptions),
    createdAt: now(),
    landed: [],
  };
  save(ctx, r);
  return {
    message: `${briefText(r)}\n\nShow the user this brief. It is the one approval of the run: they approve it in their own terminal with\n  ${pluginRoot()}/cli/bin/cairn milestone approve ${slug} --human`,
    data: { slug, branch: r.branch, base, plans, out },
  };
}

/** The one approval of a run. It takes the proof a PRD approval takes, and makes the milestone branch. */
function approve(ctx: Ctx, arg: string | undefined, opts: Opts, io?: ProofIO): Result {
  const r = load(ctx, arg);
  // At a terminal the user reads what they are approving before the prompt.
  if (opts.human && !io) process.stdout.write(`${briefText(r)}\n\n`);
  const proof = humanProof(ctx, opts, io);
  if (!proof)
    throw new Refusal('approvals come from the user, and this command has no proof that one did', [`the user runs, in their own terminal: cd ${ctx.mainRoot} && ${pluginRoot()}/cli/bin/cairn milestone approve ${r.slug} --human`]);
  if (approved(r)) return { message: `The ${r.milestone} brief is already approved.` };
  r.approval = { at: now(), source: proof.source, hash: briefHash(r) };
  if (!gitOk(['rev-parse', '--verify', '-q', `refs/heads/${r.branch}`], ctx.mainRoot)) git(['branch', r.branch, r.base], ctx.mainRoot);
  save(ctx, r);
  const first = r.plans.filter((p) => !p.after.length).map((p) => p.slug);
  return { message: `Brief approved. ${r.branch} starts from ${r.base}. These plans can start now: ${first.join(', ')} (cairn milestone start <plan>).`, data: { slug: r.slug, branch: r.branch, canStart: first } };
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
  const r = load(ctx, run);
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
  r.landed.push({ slug: plan.slug, at: now(), sha: sha.ok ? sha.out : '', url: s.pullRequest.url });
  r.held = (r.held ?? []).filter((h) => h.slug !== plan.slug);
  save(ctx, r);
  // The plan's tests passed on top of everything landed before it and its pull request merged: its tickets are done.
  const lpc = planCtx(context(row.worktree));
  // A plan still writing its record has shipped nothing by cairn's count: its own next `cairn linear pending` queues them once it closes.
  const closed = s.stage === 'learn' || s.stage === 'closed';
  const queued = closed ? mutate(lpc, 'Linear: landed on the milestone branch', (x) => queueDone(lpc, x)) : 0;
  const landed = new Set(r.landed.map((l) => l.slug));
  const next = r.plans.filter((p) => !landed.has(p.slug) && p.after.includes(plan.slug) && p.after.every((a) => landed.has(a))).map((p) => p.slug);
  const left = r.plans.filter((p) => !landed.has(p.slug)).length;
  return {
    // The merge check's last line tells a person how to merge; this command has just done it.
    message: `${checked.message.split('\n')[0]}\nLanded ${plan.slug} on ${r.branch}.${queued ? ` ${queued} Linear update${queued === 1 ? '' : 's'} queued in ${row.worktree}: send them (procedures/linear-sync.md).` : ''}${closed ? '' : ` Its session has not closed the plan yet: its tickets move to Done in Linear when it does (cd ${row.worktree} && cairn next).`}${next.length ? ` These plans can start now: ${next.join(', ')}.` : ''}${left ? '' : ` Every plan has landed: cairn milestone pr opens the pull request to ${r.base}.`}`,
    data: { slug: plan.slug, worktree: row.worktree, landed: [...landed], canStart: next, left, linearQueued: queued },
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
};

/** Each plan of the run and where it stands: landed, held, ready to land, building, waiting, or free to start. */
export function lanesOf(r: MilestoneRecord, rows: ReturnType<typeof listPlans>): Lane[] {
  const landedBy = new Map(r.landed.map((l) => [l.slug, l]));
  const heldBy = new Map((r.held ?? []).map((h) => [h.slug, h.why]));
  return r.plans.map((p): Lane => {
    const key = p.epic ?? (p.issues.length === 1 ? p.issues[0] : undefined);
    // The tickets the plan builds: an epic's own key is the lane's key, not one of them.
    const base = { slug: p.slug, title: p.title, ...(key ? { key } : {}), issues: p.issues.filter((k) => k !== p.epic) };
    const done = landedBy.get(p.slug);
    if (done) return { ...base, where: 'landed', ...(done.url ? { url: done.url } : {}) };
    const row = rows.find((x) => x.state.slug === p.slug);
    const s = row?.state;
    const at = { ...(s ? { stage: s.stage } : {}), ...(row?.worktree ? { worktree: row.worktree } : {}) };
    if (heldBy.has(p.slug)) return { ...base, ...at, where: 'held', why: heldBy.get(p.slug)! };
    if (s?.pullRequest) {
      const pr = s.pullRequest;
      return pr.draft ? { ...base, ...at, where: 'held', why: `its pull request is a draft with ${pr.notDone ?? 'something'} not done (${pr.url})`, url: pr.url } : { ...base, ...at, where: 'toLand', url: pr.url };
    }
    if (s && row?.worktree) return s.paused ? { ...base, ...at, where: 'held', why: 'the plan is paused' } : { ...base, ...at, where: 'running' };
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
  const cfg = loadConfig(ctx.top, ctx.mainRoot).milestone ?? {};
  const cap = Math.max(1, cfg.maxPlans ?? 2);
  const budget = cfg.budgetUsd ?? 15;
  let rows: ReturnType<typeof listPlans> = [];
  try {
    rows = listPlans(ctx);
  } catch {
    // No plans yet.
  }
  const landed = new Set(r.landed.map((l) => l.slug));
  const session = (slug: string, wt: string) => `cd ${wt} && claude -p "/cairn:resume ${slug}" --permission-mode auto --max-budget-usd ${budget}`;
  const lanes = lanesOf(r, rows);
  const toLand = lanes.filter((l) => l.where === 'toLand').map((l) => l.slug);
  const running = lanes.flatMap((l) => (l.where === 'running' && l.worktree ? [{ slug: l.slug, stage: l.stage ?? '', worktree: l.worktree, session: session(l.slug, l.worktree) }] : []));
  const held = lanes.flatMap((l) => (l.where === 'held' ? [{ slug: l.slug, why: l.why ?? '' }] : []));
  const canStart = lanes.filter((l) => l.where === 'canStart').map((l) => l.slug);
  const waiting = lanes.flatMap((l) => (l.where === 'waiting' ? [{ slug: l.slug, on: l.on ?? [] }] : []));
  const toStart = canStart.slice(0, Math.max(0, cap - running.length));
  // Nothing can move: every plan left is held, or waits on one that is, or on work outside the run.
  const done = !toLand.length && !toStart.length && !running.length;
  const lines = [
    `${r.milestone}: ${landed.size} of ${r.plans.length} plans landed.`,
    ...(toLand.length ? [`Land now: ${toLand.join(', ')} (cairn milestone land <plan>).`] : []),
    ...(toStart.length ? [`Start now: ${toStart.join(', ')} (cairn milestone start <plan>, then run its session).`] : []),
    ...(running.length ? [`Building: ${running.map((x) => `${x.slug} (${x.stage})`).join(', ')}.`] : []),
    ...held.map((h) => `Held: ${h.slug}, ${h.why}.`),
    ...waiting.map((w) => `Waiting: ${w.slug}, on ${w.on.join(', ')}.`),
    ...(done ? [landed.size ? `Nothing more can move: cairn milestone pr ${r.pullRequest ? 'updates' : 'opens'} the pull request to ${r.base}.` : 'Nothing can move, and no plan has landed.'] : []),
  ];
  return { message: lines.join('\n'), data: { slug: r.slug, branch: r.branch, toLand, toStart, running, held, waiting, landed: [...landed], done, maxPlans: cap, budgetUsd: budget } };
}

/** Stop moving a plan, with the reason: one whose session ended twice with no pull request. Plans that do not start after it carry on. */
function hold(ctx: Ctx, arg: string | undefined, run: string | undefined, opts: Opts): Result {
  const r = load(ctx, run);
  const plan = planOf(r, arg);
  const rest = (r.held ?? []).filter((h) => h.slug !== plan.slug);
  if (opts.clear) {
    r.held = rest;
    save(ctx, r);
    return { message: `${plan.slug} is no longer held.` };
  }
  const why = typeof opts.why === 'string' ? opts.why.trim() : '';
  if (!why) throw new CliError('usage: cairn milestone hold <plan> --why "<what stopped it>" | cairn milestone hold <plan> --clear');
  if (r.landed.some((l) => l.slug === plan.slug)) throw new Refusal(`${plan.slug} has already landed on ${r.branch}`);
  r.held = [...rest, { slug: plan.slug, why, at: now() }];
  save(ctx, r);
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
    ...keys.map((k) => `Closes ${k}`),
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
  r.pullRequest = { url: url as string, draft, at: now() };
  save(ctx, r);
  return { message: `Milestone pull request ${draft ? `opened as a draft (${held.length} plan${held.length === 1 ? '' : 's'} not landed)` : 'opened, ready to merge'}: ${url}\nThe user merging it is the sign-off for ${r.milestone}.`, data: { url, draft, title, body } };
}

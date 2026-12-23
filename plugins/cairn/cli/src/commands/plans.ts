import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadConfig, worktreeRoot } from '../config.ts';
import { branchName, commitPath, git, gitOk, gitTry, safeRef, targetBranch } from '../git.ts';
import { CAIRN_DIR, DOCS_DIR } from '../paths.ts';
import { PLANS_DIR, planBranch, planBranchesFor, planDirName, worktreeName, type Ctx } from '../locate.ts';
import { log, newState, saveState } from '../state.ts';
import { isLevel, LEVELS, type Level } from '../types.ts';
import { CliError, now, pluginVersion, readText, Refusal, SLUG, writeText } from '../util.ts';
import { removed } from './memory.ts';
import { stackBase } from './status.ts';
import { planBuilt } from '../board.ts';
import { linearConfig } from '../linear.ts';
import { hostFor } from '../host.ts';
import { ensureExcluded, excludeScratch, planCtx, planFile, runSetup, template, type Opts, type PlanCtx, type Result } from '../shared.ts';

export function cmdNew(ctx: Ctx, slug: string | undefined, opts: Opts): Result {
  if (!slug || !SLUG.test(slug)) throw new CliError('usage: cairn new <kebab-case-slug> --title "…"');
  const track = opts.track === 'fix' ? 'fix' : opts.track === 'quick' ? 'quick' : opts.track === 'batch' ? 'batch' : 'feature';
  const intent = typeof opts.intent === 'string' ? opts.intent.trim() : '';
  if (track === 'quick' && intent.length < 20) throw new Refusal('a quick plan needs its goal up front', ['cairn new <slug> --track quick --title "…" --intent "<what changes, and what must stay as it is>"']);
  // A pass over the user's own notes (/cairn:pass): the notes are the source, the PRD is written from them, and it
  // builds with Standard rules. --notes - reads them from stdin.
  let notes: string | undefined;
  if (opts.notes !== undefined) {
    if (track !== 'feature') throw new Refusal(`notes start a pass, which is a feature plan, not a ${track} plan`, [`leave out --track ${track}`]);
    if (typeof opts.level === 'string' && opts.level !== 'standard') throw new Refusal('a pass over notes builds with Standard rules', ['leave out --level']);
    const n = String(opts.notes);
    notes = n === '-' ? (typeof opts.stdin === 'string' ? opts.stdin : '') : (readText(join(ctx.cwd, n)) ?? readText(n) ?? '');
    if (!notes.trim()) throw new CliError(n === '-' ? '--notes - needs the notes piped in' : `cannot read the notes at ${n}`);
  }
  if (track === 'batch' && !linearConfig(loadConfig(ctx.top, ctx.mainRoot)))
    throw new Refusal('a batch is built from Linear tickets, and .cairn/config.json has no linear block', ['add "linear": { "team": "<KEY>", "workspace": "<name>" } to .cairn/config.json', 'or build from your own notes with /cairn:pass']);
  const branch = planBranch(slug, track);
  const existing = planBranchesFor(slug, ctx.top)[0];
  if (existing) throw new Refusal(`a plan named "${slug}" already exists (${existing})`, [`cairn resume ${slug}`, 'or pick another slug']);
  if (!gitOk(['rev-parse', '--verify', 'HEAD'], ctx.top)) throw new Refusal('the repository has no commits yet', ['make an initial commit first']);
  const mainBranch = ctx.worktrees[0]?.branch ?? ctx.branch;
  let stackedOn: { slug: string; branch: string; tip?: string } | undefined;
  if (opts.after !== undefined) {
    if (track !== 'feature') throw new Refusal(`a ${track} plan cannot start after another plan`, ['leave out --after', `or start a feature plan: leave out --track ${track}`]);
    if (typeof opts.after !== 'string' || !opts.after) throw new CliError('usage: cairn new <slug> --after <plan slug>');
    const row = stackBase(ctx, opts.after);
    if (!row) throw new Refusal(`there is no plan named "${opts.after}" to start after`, ['cairn status --all lists the plans']);
    const b = row.state;
    if (b.stage === 'closed') throw new Refusal(`plan ${b.slug} is closed`, ['start from main instead: leave out --after']);
    if (!planBuilt(b)) throw new Refusal(`plan ${b.slug} has not finished building yet (it is in ${b.stage})`, ['wait until its tasks are done, then run this again', 'or start from main: leave out --after']);
    if (typeof opts.from === 'string' && opts.from !== b.branch) throw new Refusal(`--from ${opts.from} and --after ${b.slug} name different branches`, [`use --after ${b.slug} alone (it starts on ${b.branch})`, 'or use --from alone']);
    const tip = gitTry(['rev-parse', '--verify', `refs/heads/${b.branch}`], ctx.top);
    stackedOn = { slug: b.slug, branch: b.branch, ...(tip.ok ? { tip: tip.out } : {}) };
  }
  const base = stackedOn ? stackedOn.branch : typeof opts.from === 'string' ? opts.from : ctx.plan ? mainBranch : ctx.branch;
  const title = typeof opts.title === 'string' ? opts.title : slug;
  const cfg = loadConfig(ctx.top, ctx.mainRoot);
  if (cfg.base !== undefined && (typeof cfg.base !== 'string' || !safeRef(ctx.top, cfg.base)))
    throw new Refusal('base in .cairn/config.json must be a branch name', ['set it to the branch pull requests go into, such as "develop", or remove it']);
  // Where the pull request goes. The branch the plan starts from stays in `base`, which every review diff reads: a
  // workspace branch is a fine starting point and never a place to merge into.
  const target = stackedOn ? branchName(base) : typeof opts.from === 'string' ? branchName(opts.from) : cfg.base ? branchName(cfg.base) : targetBranch(ctx.top, base);
  if (typeof opts.level === 'string' && !isLevel(opts.level)) throw new Refusal(`"${opts.level}" is not a level: use ${LEVELS.join(', ')}`);
  // A feature plan starts only after the user was asked how much rigor it needs. The level decides proofs: Polished
  // proves its end state, MVP and Standard don't. The config's defaultLevel only picks the recommended answer.
  if (track === 'feature' && notes !== undefined) opts = { ...opts, level: 'standard' };
  if (track === 'feature' && typeof opts.level !== 'string')
    throw new Refusal('a plan starts only after the user has been asked how much rigor it needs; missing --level mvp|standard|polished', [
      'ask the user the level question (procedures/new.md, step 4)',
      `then run cairn new ${slug} again with --level <mvp|standard|polished>`,
      'do no other work until the plan exists',
    ]);
  const level = opts.level as Level;
  if (opts.proofs && opts['no-proofs']) throw new CliError('use --proofs or --no-proofs, not both');
  // --proofs / --no-proofs override the level's default; the procedures never offer them.
  const proofs = track === 'feature' && (opts.proofs === true || (level === 'polished' && !opts['no-proofs']));

  if (opts.visual && track !== 'feature') throw new Refusal(`a ${track} plan has no PRD to draw`, ['leave out --visual']);

  let wt: string;
  let made: string | undefined;
  if (opts['no-worktree']) {
    git(['switch', '-q', '-c', branch, base], ctx.top);
    wt = ctx.top;
  } else {
    // In Orca, Orca makes the worktree, so the plan shows on its board; cairn finds it by git either way.
    made = hostFor(cfg, ctx.mainRoot)?.makeWorktree({ name: worktreeName(branch), branch, base, cwd: ctx.top });
    if (made !== undefined) wt = made;
    else {
      const root = worktreeRoot(cfg, ctx.mainRoot);
      if (!cfg.worktreeRoot) ensureExcluded(ctx.mainRoot, '.claude/worktrees/');
      wt = join(root, worktreeName(branch));
      git(['worktree', 'add', '-q', '-b', branch, wt, base], ctx.top);
    }
  }
  // Briefs and reports agents write before the first task starts never show as untracked files.
  ensureExcluded(ctx.mainRoot, `${CAIRN_DIR}/work/`);
  excludeScratch(ctx.mainRoot);
  const rel = `${PLANS_DIR}/${planDirName(slug, new Date())}`;
  const dir = join(wt, rel);
  writeText(join(dir, 'decisions.md'), `# Decisions: ${title}\n\nAppend-only. Written by \`cairn decide\` as each decision is made.\n${track === 'quick' ? `\nIntent: ${intent}\n` : ''}${notes !== undefined ? '\nSource: the user\'s notes in notes.md. Each note is a requirement, an assumption, or moved out.\n' : ''}`);
  // The notes are what discover would have found out: a pass starts at the PRD.
  if (notes !== undefined) writeText(join(dir, 'notes.md'), notes.endsWith('\n') ? notes : `${notes}\n`);
  const state = newState(slug, title, track, branch, base, track === 'fix' ? 'repro' : track === 'quick' ? 'execute' : track === 'batch' ? 'plan' : notes !== undefined ? 'prd' : 'discover');
  if (notes !== undefined) {
    state.source = 'notes';
    log(state, 'source', 'notes');
  }
  if (track === 'quick') {
    // No PRD and no plan file: the intent is the goal, and the whole change is one task.
    state.intent = { text: intent, at: now() };
    state.phases = [{ id: 'change', name: 'Change', status: 'in_progress', tasks: [{ id: 'change', name: 'Change', covers: [], blockedBy: [], scope: ['**'], complexity: 'standard', status: 'pending', fixRound: 0 }] }];
    log(state, 'intent', intent);
  }
  state.cairnVersion = pluginVersion();
  if (stackedOn) state.stackedOn = stackedOn;
  if (target !== base) state.target = target;
  if (track === 'feature') {
    // The level is the user's answer; proofs follow it.
    if (proofs) state.endProofs = { required: true, list: [], notProvable: [] };
    log(state, 'proofs', proofs ? 'on' : 'off');
    state.level = level;
    log(state, 'level', level);
    if (opts.visual) {
      state.visual = { on: true };
      log(state, 'visual on');
    }
  }
  saveState(dir, state);
  if (cfg.autoCommit) commitPath(wt, rel, `cairn(${slug}): start plan "${title}"`);
  const setup = opts['no-worktree'] ? '' : runSetup(cfg, wt, ctx.mainRoot);
  return {
    message: [
      `Started plan "${title}" on ${branch} (from ${base}${stackedOn ? `, stacked on plan ${stackedOn.slug}` : ''}).${setup}`,
      ...(target !== base ? [`Its pull request goes into ${target}.`] : []),
      `Worktree: ${wt}${made !== undefined ? ' (made by Orca, so the plan shows on its board)' : ''}`,
      ...(track === 'feature' ? [proofs ? 'Proofs: on. The plan approval needs runnable proofs of the end state, seen failing.' : 'Proofs: off (only Polished proves its end state).'] : []),
      ...(opts.visual ? ['Visual brief: on. The PRD settles the approach, and a page of drawings is ready when it is time to approve.'] : []),
      `The plan is ready. Continue with /cairn:next from where you are.`,
    ].join('\n'),
    data: { slug, branch, base, target, worktree: wt, dir, level: track === 'feature' ? level : null, proofs: track === 'feature' ? proofs : null, visual: !!opts.visual, ...(stackedOn ? { stackedOn } : {}) },
  };
}

export function cmdProductInit(ctx: Ctx): Result {
  const dir = join(ctx.top, `${DOCS_DIR}/product`);
  const prd = join(dir, 'PRD.md');
  if (existsSync(prd)) throw new Refusal(`${DOCS_DIR}/product/PRD.md already exists`, ['edit it with the product procedure instead']);
  writeText(prd, template('product-prd.md') ?? '# Product PRD\n\n## Vision\n\n## Users\n\n## Non-goals\n\n## Non-functional requirements\n\n## Must not trade off\n\n## Roadmap\n');
  writeText(join(dir, 'decisions', '.gitkeep'), '');
  return { message: `Created ${DOCS_DIR}/product/PRD.md and decisions/ on ${ctx.branch}. Fill it in, then commit.`, data: { path: prd } };
}

/** Options that only the removed lasting-decision system used. */
const REMOVED_DECIDE_OPTS = ['lasting', 'promote', 'replaces', 'areas', 'paths', 'plan', 'date'];

export function cmdDecide(ctx: Ctx, question: string | undefined, answer: string | undefined, opts: Opts): Result {
  for (const o of REMOVED_DECIDE_OPTS) if (opts[o] !== undefined) throw removed(`cairn decide --${o}`);
  const f: Partial<ReturnType<typeof readDecisionFile>> = typeof opts.file === 'string' ? readDecisionFile(ctx.cwd, opts.file) : {};
  const d = typeof opts.file === 'string' ? f : { question, answer, why: typeof opts.why === 'string' ? opts.why : undefined };
  if (!d.question || !d.answer) throw new CliError('usage: cairn decide "<question>" "<answer>" [--why "…"] | cairn decide --file <path>');
  const pc = planCtx(ctx);
  const n = appendDecision(pc, d.question, d.answer, d.why);
  return { message: `Recorded decision ${n}: ${d.answer}`, data: { number: n } };
}

/** Read `{question, answer, why?}` from a JSON file; relative paths resolve from `cwd`. A file with the removed lasting keys is refused. */
function readDecisionFile(cwd: string, file: string): { question: string; answer: string; why?: string } {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(resolve(cwd, file), 'utf8'));
  } catch (e) {
    throw new CliError(`cannot read decision file ${file}: ${(e as Error).message}`);
  }
  const obj = data as Record<string, unknown> | null;
  for (const k of ['lasting', 'areas', 'paths', 'replaces']) if (obj && typeof obj === 'object' && k in obj) throw removed(`"${k}" in a decision file`);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || typeof obj.question !== 'string' || typeof obj.answer !== 'string' || (obj.why !== undefined && typeof obj.why !== 'string'))
    throw new CliError(`decision file ${file} must be a JSON object {"question": "…", "answer": "…", "why": "…"} (why optional)`);
  return { question: obj.question, answer: obj.answer, why: obj.why as string | undefined };
}

/** Append a numbered decision to decisions.md; returns its number. */
export function appendDecision(pc: PlanCtx, question: string, answer: string, why?: string): number {
  const file = planFile(pc, 'decisions.md');
  const cur = readText(file) ?? '# Decisions\n';
  const n = (cur.match(/^### /gm)?.length ?? 0) + 1;
  writeText(file, `${cur.replace(/\n*$/, '\n')}\n### ${n}. ${question}\n**Decision:** ${answer}${why ? `\n**Why:** ${why}` : ''}\n_${now().slice(0, 16).replace('T', ' ')}_\n`);
  return n;
}

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { branchExists, CLOSE_PUBLISHED, currentBranch, git, gitOk, gitTry, safeRef, prUrl } from '../git.ts';
import { planRelIn, planRelOf, plansDirsIn, type Ctx } from '../locate.ts';
import { loadState, log } from '../state.ts';
import { planTarget, prRefOf, repoBase, targetOf } from '../target.ts';
import type { State } from '../types.ts';
import { mutate, planCtx, runTests, suiteGreenAtHead, type Opts, type Result } from '../shared.ts';
import { readText, Refusal } from '../util.ts';
import { USAGE_REL } from '../usage.ts';
import { refreshMemory, refreshUsage } from './memory.ts';
import { stackLanded } from './linear.ts';
import { allTasks } from '../ready.ts';
import { stackBase } from './status.ts';
import { recordTestRun } from './brief.ts';
import type { PlanCtx } from '../shared.ts';

const short = (sha: string) => sha.slice(0, 7);

/** A close writes these outside the plan folder, so a conflict in them is cairn's to settle. */
const isPublished = (f: string) => CLOSE_PUBLISHED.some((p) => f === p || f.startsWith(`${p}/`));

/**
 * Why the branch is no longer what was approved (or tested) at `sha`: a commit since then that touches anything but
 * the plan folder, the files a close writes, or `REVIEW.md` (rules the user ticked at ship), or a merge not in
 * `vouched` (the merges cairn made itself). Empty when nothing changed that `sha` does not cover.
 */
export function changesSince(cwd: string, sha: string, planRel: string, vouched: readonly string[]): string[] {
  if (!gitOk(['merge-base', '--is-ancestor', sha, 'HEAD'], cwd)) return [`commit ${short(sha)} is no longer in the branch's history`];
  const exempt = (f: string) => f === 'REVIEW.md' || f === planRel || f.startsWith(`${planRel}/`) || isPublished(f);
  const reasons: string[] = [];
  const files = new Set<string>();
  for (const c of git(['rev-list', '--first-parent', `${sha}..HEAD`], cwd).split('\n').filter(Boolean)) {
    const parents = git(['rev-list', '--parents', '-n', '1', c], cwd).split(' ').slice(1);
    if (parents.length > 1) {
      if (vouched.includes(c)) continue;
      const touched = git(['diff', '--name-only', parents[0], c], cwd).split('\n').filter((f) => f && !exempt(f));
      if (touched.length) reasons.push(`merge ${short(c)}, which cairn did not make, changed ${touched.length} file${touched.length === 1 ? '' : 's'}`);
      continue;
    }
    for (const f of git(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', c], cwd).split('\n')) if (f && !exempt(f)) files.add(f);
  }
  if (files.size) reasons.push(`commits changed ${[...files].slice(0, 5).join(', ')}${files.size > 5 ? ` and ${files.size - 5} more` : ''}`);
  return reasons;
}

/**
 * Merges `baseRef` into the plan branch. A conflict only in files a close writes (OVERVIEW.md, USAGE.md) is settled here: the
 * base's side, then the changelog and usage table regenerated from the checkout, as a close would. Any other conflict aborts the
 * merge and returns the conflicted files.
 */
function mergeBase(pc: ReturnType<typeof planCtx>, baseRef: string, message: string): { ok: true } | { ok: false; conflicted: string[]; out: string } {
  const wt = pc.plan.worktree;
  const m = gitTry(['merge', '--no-ff', '--no-edit', '-q', '-m', message, baseRef], wt);
  if (m.ok) return { ok: true };
  const conflicted = gitTry(['diff', '--name-only', '--diff-filter=U'], wt).out.split('\n').filter(Boolean);
  if (conflicted.length && conflicted.every(isPublished)) {
    const settled =
      conflicted.every((f) => gitTry(['checkout', '--theirs', '--', f], wt).ok) &&
      (conflicted.some((f) => f !== USAGE_REL) && refreshMemory(wt, pc.ctx), conflicted.includes(USAGE_REL) && refreshUsage(wt), gitTry(['add', '--', ...conflicted], wt).ok) &&
      gitTry(['commit', '-q', '--no-edit'], wt).ok;
    if (settled) return { ok: true };
  }
  gitTry(['merge', '--abort'], wt);
  return { ok: false, conflicted, out: m.out };
}

/**
 * For a plan started with `--after`: merge in the base plan's new commits, or, once that plan has merged, merge the
 * repo's main branch in and move the plan onto it. Returns what it did in one line, or undefined when nothing was due.
 * Refuses on a dirty worktree and on a conflict (the merge is aborted, so nothing changes). Merges it makes are
 * recorded as its own, so a ship approval given earlier still holds.
 */
/** Paths `git status` reports as changed. git() trims its output, so the first line may have lost its leading space: parse by the status field. */
const dirtyPaths = (wt: string): string[] =>
  git(['status', '--porcelain'], wt).split('\n').filter(Boolean).map((l) => l.replace(/^\s*\S{1,2}\s+/, ''));

export function restack(pc: PlanCtx): string | undefined {
  const s0 = loadState(pc.plan.dir);
  const st = s0.stackedOn;
  if (!st) return undefined;
  const wt = pc.plan.worktree;
  const rel = planRelOf(pc.plan);
  if (currentBranch(wt) !== s0.branch) throw new Refusal(`the plan worktree is on ${currentBranch(wt)}, not the plan branch ${s0.branch}`);
  const dirty = dirtyPaths(wt).filter((p) => !p.startsWith(`${rel}/`));
  if (dirty.length) throw new Refusal(`the plan worktree has uncommitted changes: ${dirty.join(', ')}`, ['commit or remove them, then run cairn next again']);

  const row = stackBase(pc.ctx, st.slug);
  // A base branch that is gone does not mean it merged: it counts only when its recorded tip is in main or its PR merged.
  const landed = stackLanded(pc.ctx, st, row, wt);
  const hasOrigin = gitOk(['remote', 'get-url', 'origin'], wt);
  let target = '';
  let ref: string;
  if (landed) {
    target = row ? targetOf(row.state) : repoBase(pc.ctx);
    if (!safeRef(wt, target)) throw new Refusal(`the branch "${target}" is not a valid branch name`);
    if (hasOrigin) {
      const fetched = gitTry(['fetch', '-q', 'origin', `+refs/heads/${target}:refs/remotes/origin/${target}`], wt);
      if (!fetched.ok) throw new Refusal(`could not fetch origin/${target}, so it may have moved unseen: ${fetched.out}`, ['check the network or credentials, then run cairn next again']);
      ref = `origin/${target}`;
    } else ref = target;
  } else if (branchExists(st.branch, wt)) ref = st.branch;
  else if (hasOrigin && gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${st.branch}`], wt)) ref = `origin/${st.branch}`;
  else
    throw new Refusal(`plan ${st.slug}, which this plan is stacked on, has no branch (${st.branch}) and its work is not in the main branch, so it was deleted unmerged or abandoned. This plan would carry its unreviewed commits`, [
      `restore ${st.branch}, or merge plan ${st.slug}, then run cairn next again`,
      'or ask the user how to proceed',
    ]);

  const baseSha = git(['rev-parse', ref], wt);
  const running = allTasks(s0).some((t) => t.status === 'in_progress');
  let mergedSha: string | undefined;
  let behind = 0;
  if (!gitOk(['merge-base', '--is-ancestor', ref, 'HEAD'], wt)) {
    behind = Number(git(['rev-list', '--count', `HEAD..${ref}`], wt));
    if (running) return landed ? `plan ${st.slug} merged; this plan moves onto ${target} once the running tasks finish` : `the base plan ${st.slug} moved; it merges in once the running tasks finish`;
    const m = mergeBase(pc, ref, `Merge ${landed ? target : st.branch} into ${s0.branch}`);
    if (!m.ok)
      throw new Refusal(
        `${ref} has ${behind} commit${behind === 1 ? '' : 's'} that conflict with this branch${m.conflicted.length ? ` in ${m.conflicted.join(', ')}` : `: ${m.out}`}. The merge was aborted; nothing changed.`,
        [`merge ${ref} into ${s0.branch} in the plan worktree, resolve the conflicts, and run the tests`, 'then run cairn next again'],
      );
    mergedSha = git(['rev-parse', 'HEAD'], wt);
  } else if (landed && running) return `plan ${st.slug} merged; this plan moves onto ${target} once the running tasks finish`;
  if (!landed && !mergedSha) {
    // Nothing to merge, but the base may have advanced to a commit this plan already has: keep the recorded tip current.
    if (st.tip !== baseSha) mutate(pc, undefined, (s) => void (s.stackedOn = { ...st, tip: baseSha }));
    return undefined;
  }
  mutate(pc, landed ? `moved onto ${target} after ${st.slug} merged` : `merged ${st.slug} into the plan`, (s) => {
    if (mergedSha) (s.baseMerges ??= []).push(mergedSha);
    if (landed) {
      s.base = target;
      delete s.target;
      s.unstackedFrom = st.branch;
      if (s.pullRequest) s.pullRequest.base = target;
      delete s.stackedOn;
      log(s, 'restacked', `moved onto ${target} after ${st.slug} merged`);
    } else {
      s.stackedOn = { ...st, tip: baseSha };
      log(s, 'restacked', `merged ${behind} new commit${behind === 1 ? '' : 's'} from ${st.slug}`);
    }
  });
  return landed ? `moved onto ${target} after ${st.slug} merged` : `merged ${behind} new commit${behind === 1 ? '' : 's'} from ${st.slug}`;
}

/**
 * The branch GitHub says the plan's pull request goes into, or undefined when it can't say. A pull request opened
 * while the plan was stacked still points at the other plan's branch: it is moved to the plan's own target first,
 * since merging it there would never reach the main branch.
 */
function prBase(cwd: string, s: State): string | undefined {
  const { url, branch } = prRefOf(s);
  const what = prUrl(url) ?? (safeRef(cwd, branch) ? branch : undefined);
  if (!what) return undefined;
  const gh = (args: string[]) => spawnSync('gh', args, { cwd, encoding: 'utf8', timeout: 20_000, env: { ...process.env, GH_PROMPT_DISABLED: '1' } });
  const r = gh(['pr', 'view', what, '--json', 'baseRefName', '-q', '.baseRefName']);
  const base = r.status === 0 ? r.stdout.trim() : '';
  if (base && base === s.unstackedFrom && !s.stackedOn) {
    const to = targetOf(s);
    const moved = safeRef(cwd, to) ? gh(['pr', 'edit', what, '--base', to]) : undefined;
    if (moved?.status !== 0) throw new Refusal(`the pull request still goes into ${base}, the branch of the plan this one was stacked on, and could not be moved to ${to}${moved ? `: ${`${moved.stderr ?? ''}`.trim()}` : ''}`, [`set its base to ${to} in GitHub, then run cairn merge-check again`]);
    return to;
  }
  return base && safeRef(cwd, base) ? base : undefined;
}

/**
 * `cairn merge-check`: run right before merging the plan's pull request, once the user said to merge (their merge is
 * the sign-off, so there is no approval to protect). Merges the base in when it moved (refusing on a conflict, with
 * the merge aborted), and runs the tests until a head passes. Prints the HEAD it checked.
 */
export function cmdMergeCheck(ctx: Ctx, _opts: Opts): Result {
  const pc = planCtx(ctx);
  const wt = pc.plan.worktree;
  const rel = planRelOf(pc.plan);
  const s00 = loadState(pc.plan.dir);
  if (!['ship', 'learn', 'closed'].includes(s00.stage)) throw new Refusal(`merge-check runs once the pull request is open; the plan is in ${s00.stage}`);
  if (!s00.pullRequest) throw new Refusal('the pull request is not open', ['cairn pr open']);
  // A stacked plan moves onto main first, so the checks below see its real base.
  const restacked = s00.stackedOn ? restack(pc) : undefined;
  const s0 = loadState(pc.plan.dir);
  // The branch the pull request really goes into: what GitHub has, since the recorded base can be a workspace branch.
  const target = prBase(wt, s0) ?? planTarget(wt, s0, pc.cfg);
  if (!safeRef(wt, target)) throw new Refusal(`the plan's base "${target}" is not a valid branch name`);
  if (currentBranch(wt) !== s0.branch) throw new Refusal(`the plan worktree is on ${currentBranch(wt)}, not the plan branch ${s0.branch}`);
  const dirty = dirtyPaths(wt).filter((p) => !p.startsWith(`${rel}/`));
  if (dirty.length) throw new Refusal(`the plan worktree has uncommitted changes: ${dirty.join(', ')}`, ['commit or remove them, then run cairn merge-check again']);

  const notes: string[] = restacked ? [`Restacked: ${restacked}.`] : [];
  // Checking against a stale origin is the failure this command exists to prevent, so a failed fetch refuses.
  // The explicit refspec updates origin/<base> even in a single-branch clone.
  let baseRef = target;
  if (gitOk(['remote', 'get-url', 'origin'], wt)) {
    const fetched = gitTry(['fetch', '-q', 'origin', `+refs/heads/${target}:refs/remotes/origin/${target}`], wt);
    if (!fetched.ok) throw new Refusal(`could not fetch origin/${target}, so it may have moved unseen: ${fetched.out}`, ['check the network or credentials, then run cairn merge-check again']);
    baseRef = `origin/${target}`;
  } else notes.push(`No origin remote: checked against the local ${target}.`);
  if (gitOk(['merge-base', '--is-ancestor', 'HEAD', baseRef], wt)) throw new Refusal(`${s0.branch} is already in ${baseRef}: the pull request has been merged`);

  let merged: { sha: string; behind: number } | undefined;
  if (!gitOk(['merge-base', '--is-ancestor', baseRef, 'HEAD'], wt)) {
    const behind = Number(git(['rev-list', '--count', `HEAD..${baseRef}`], wt));
    const m = mergeBase(pc, baseRef, `Merge ${target} into ${s0.branch} before merging`);
    if (!m.ok)
      throw new Refusal(
        `${target} has ${behind} new commit${behind === 1 ? '' : 's'} that conflict with this branch${m.conflicted.length ? ` in ${m.conflicted.join(', ')}` : `: ${m.out}`}. The merge was aborted; nothing changed.`,
        [`merge ${target} into ${s0.branch} in the plan worktree, resolve the conflicts, and run the tests`, 'then run cairn pr open (it updates the pull request) and cairn merge-check again'],
      );
    merged = { sha: git(['rev-parse', 'HEAD'], wt), behind };
    mutate(pc, `merge ${target} before merging`, (s) => {
      (s.baseMerges ??= []).push((merged as { sha: string }).sha);
      log(s, 'base merged', `${target}: ${behind} new commit${behind === 1 ? '' : 's'}, merged cleanly`);
    });
  }

  // The tests run until a head passes: only plan-folder commits since the last green head skip them.
  const lastGreen = s0.mergeChecked;
  const untested = (!lastGreen || changesSince(wt, lastGreen, rel, []).length > 0) && !suiteGreenAtHead(pc);
  const tests = untested ? recordTestRun(pc, runTests(pc.cfg, wt)) : undefined;
  if (tests && !tests.ok) {
    mutate(pc, 'tests fail at merge check', (s) => log(s, 'merge check failed', `${tests.cmd}: ${tests.tail}`));
    throw new Refusal(`tests fail${merged ? ` with ${target} merged in` : ''}: ${tests.tail}${tests.log ? `. Full output: ${tests.log}` : ''}`, [
      merged ? 'fix it on the plan branch (the clean merge stays)' : 'fix it on the plan branch',
      'then run cairn pr open (it updates the pull request) and cairn merge-check again',
    ]);
  }
  if (untested && !tests) notes.push('No test command is configured, so the branch was not tested.');
  mutate(pc, 'merge checked', (s) => {
    if (s.pullRequest) s.pullRequest.base = target;
    if (tests?.ok && tests.head) s.mergeChecked = tests.head;
    log(s, 'merge checked', `${merged ? `${target} merged` : `up to date with ${target}`}${tests ? ', tests pass' : ''}`);
  });
  const head = git(['rev-parse', 'HEAD'], wt);
  const said = merged ? `${target} had moved ${merged.behind} commit${merged.behind === 1 ? '' : 's'}: merged it in cleanly.` : `Up to date with ${target}.`;
  const testSaid = tests ? ` The tests pass (${tests.tail}).` : !untested ? ' Tests passed on this code at the last check.' : '';
  return {
    message: [`${said}${testSaid}`, ...notes, `Checked ${head}. Push the plan branch, then merge with: gh pr merge <PR> --merge --match-head-commit ${head}`].join('\n'),
    data: { head, base: baseRef, merged: !!merged, behind: merged?.behind ?? 0, tests: tests ? tests.tail : null, notes },
  };
}

const PR_MERGE = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/;
const PLAN_BRANCH = /^(?:feature|fix|sdlc)\/(\S+)$/;
const BRANCH_MERGE = /^Merge branch '(?:feature|fix|sdlc)\/([^']+)'/;
const SQUASH = /\(#(\d+)\)$/;
const TASK_MERGE = /^merge task (\S+)/;

interface Traced {
  sha: string;
  date: string;
  subject: string;
  landed?: string;
  pr?: number;
  plan?: string;
  record?: string;
  task?: string;
}

/** The plan folder whose RECORD.md links to pull request `pr`, for a squash merge that kept no branch name. */
function planByPr(root: string, pr: number): string | undefined {
  for (const dir of plansDirsIn(root))
    for (const name of readdirSync(dir))
      if (new RegExp(`^- PR: \\S*/pull/${pr}(?!\\d)`, 'm').test(readText(join(dir, name, 'RECORD.md')) ?? '')) return relative(root, join(dir, name));
  return undefined;
}

/** `cairn trace <path>:<start>[-<end>]`: which commit, merge, plan and task brought these lines (as numbered on the base) into the base. Read-only. */
export function cmdTrace(ctx: Ctx, spec: string | undefined, opts: Opts): Result {
  const m = spec?.match(/^(.+):(\d+)(?:-(\d+))?$/);
  if (!m) throw new Refusal('usage: cairn trace <path>:<start>[-<end>] [--base <branch>]');
  const [, path, start, end = start] = m;
  const root = ctx.top;
  const base = typeof opts.base === 'string' ? opts.base : ctx.plan?.dir ? loadState(ctx.plan.dir).base : 'main';
  if (!safeRef(root, base)) throw new Refusal(`"${base}" is not a valid branch name`);
  // The lines being traced came from local history, so the local base is the line they landed on; origin is the fallback.
  const baseRef = branchExists(base, root) ? base : `origin/${base}`;
  // Blamed as the lines stand where this checkout forked from the base: in a fix plan HEAD already holds the fix, and
  // the old side of `git diff <base>...HEAD` (that fork point) is what broke. On the base itself it is the base.
  const at = gitTry(['merge-base', baseRef, 'HEAD'], root);
  const blame = gitTry(['blame', '--porcelain', '-L', `${start},${end}`, at.ok ? at.out : baseRef, '--', path], root);
  if (!blame.ok) throw new Refusal(`git blame failed: ${blame.out}`);
  const shas = [...new Set(blame.out.split('\n').map((l) => l.match(/^([0-9a-f]{40}) \d+ \d+/)?.[1]).filter((x): x is string => !!x && !/^0+$/.test(x)))];
  const mainLine = new Set(git(['rev-list', '--first-parent', baseRef], root).split('\n'));
  const traced: Traced[] = shas.map((sha) => {
    const [date, subject] = git(['log', '-1', '--format=%ad%x00%s', '--date=short', sha], root).split('\0');
    const t: Traced = { sha: short(sha), date, subject };
    // The first commit on the base's own line that contains this one is where it landed: the commit itself
    // (a squash or a direct commit), else the earliest merge on that line.
    let landed: string | undefined;
    if (mainLine.has(sha)) landed = sha;
    else landed = git(['rev-list', '--ancestry-path', '--merges', '--reverse', `${sha}..${baseRef}`], root).split('\n').find((c) => mainLine.has(c));
    if (!landed) return t;
    t.landed = short(landed);
    const landedSubject = git(['log', '-1', '--format=%s', landed], root);
    const pr = landedSubject.match(PR_MERGE);
    const slug = (pr ? pr[2].match(PLAN_BRANCH)?.[1] : undefined) ?? landedSubject.match(BRANCH_MERGE)?.[1];
    const prNo = pr?.[1] ?? landedSubject.match(SQUASH)?.[1];
    if (prNo) t.pr = Number(prNo);
    if (slug) {
      t.plan = slug;
      const rel = planRelIn(slug, root);
      if (existsSync(join(root, rel))) t.record = `${rel}/RECORD.md`;
    } else if (t.pr) {
      const rel = planByPr(root, t.pr);
      if (rel) {
        t.record = `${rel}/RECORD.md`;
        t.plan = rel.split('/').pop()?.replace(/^\d{4}-\d{2}-\d{2}-/, '');
      }
    }
    // Within the plan branch, the nearest `merge task <id>` above the commit names the task that built it.
    if (landed !== sha)
      for (const c of git(['rev-list', '--ancestry-path', '--merges', '--reverse', `${sha}..${landed}`], root).split('\n').filter((c) => c && c !== landed)) {
        const task = git(['log', '-1', '--format=%s', c], root).match(TASK_MERGE)?.[1];
        // Only a merge that brought the commit in: on its task side (second parent), not already on the plan branch.
        if (task && gitOk(['merge-base', '--is-ancestor', sha, `${c}^2`], root) && !gitOk(['merge-base', '--is-ancestor', sha, `${c}^1`], root)) {
          t.task = task;
          break;
        }
      }
    return t;
  });
  if (!traced.length) return { message: `No commit on ${baseRef} brought ${spec} in.`, data: { commits: [] } };
  const lines = traced.flatMap((t) => [
    `${t.sha} ${t.date} ${t.subject}`,
    t.landed
      ? `  landed in ${base} with ${t.landed}${t.pr ? ` (PR #${t.pr})` : ''}${t.plan ? `, plan ${t.plan}` : ''}${t.task ? `, task ${t.task}` : ''}`
      : `  not in ${baseRef} yet`,
    ...(t.record ? [`  record: ${t.record}`] : []),
  ]);
  return { message: lines.join('\n'), data: { commits: traced, base: baseRef } };
}


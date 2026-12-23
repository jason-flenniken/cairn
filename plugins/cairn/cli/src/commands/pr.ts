import { spawnSync } from 'node:child_process';
import { git, gitTry, prCacheFile, rememberPrState } from '../git.ts';
import { planRelOf, type Ctx } from '../locate.ts';
import { allTasks, leftOut, setAside } from '../ready.ts';
import { sections } from '../sections.ts';
import { loadState, log } from '../state.ts';
import { planTarget } from '../target.ts';
import type { State } from '../types.ts';
import { CliError, now, readText, Refusal } from '../util.ts';
import { mutate, planCtx, planFile, suiteGreenAtHead, type Opts, type PlanCtx, type Result } from '../shared.ts';
import { isBatch } from '../batch.ts';
import { fastLane } from './fix.ts';
import { closingKeys, crossPlanBlockers } from './linear.ts';
import { parentKeys } from '../linear.ts';
import { changesSince } from './merge.ts';
import { proofProblems } from './prove.ts';
import { slowDone, slowProblem, slowStanding } from './slow.ts';
import { trackPlan } from './settle.ts';
import { prdEditedSinceApproval, recordCheck } from './stages.ts';
import { approvedPage, copyStanding, refreshAfter, VISUAL_PAGE } from './visual.ts';

/**
 * What the pull request says about a hands-off run. The CLI works it out from what it recorded (test runs, proofs,
 * review evidence, its own ledgers), so the model's words never decide whether the work counts as done.
 */
export interface PrReport {
  done: string[];
  calls: string[];
  notDone: string[];
  /** True when anything is not done: the pull request is opened, or put back, as a draft. */
  draft: boolean;
}

/**
 * Decisions the run made alone (`cairn decide "Assumed: …"`), and where the plan left the approach the user approved
 * (`cairn decide "Departs from the approach: …"`), as `question → answer`.
 */
function madeAlone(decisions: string | undefined): string[] {
  const re = /^### \d+\. (Assumed|Departs from the approach): (.+)\n\*\*Decision:\*\* (.+)$/gm;
  return [...(decisions ?? '').matchAll(re)].map((m) => `${m[1]}: ${m[2].trim()} → ${m[3].trim()}`);
}

export function prReport(pc: PlanCtx, s: State): PrReport {
  const tasks = allTasks(s);
  const built = tasks.filter((t) => t.status === 'done');
  const notDone: string[] = [];
  const out = leftOut(s);
  for (const t of out) notDone.push(setAside(t) ? `Task "${t.name}" was set aside${t.note ? `: ${t.note}` : ''}` : `Task "${t.name}" was not started: it waits on a task that was set aside`);
  for (const t of tasks) if (t.status !== 'done' && !out.includes(t)) notDone.push(`Task "${t.name}" is not finished`);
  const proofs = proofProblems(pc, s);
  for (const p of proofs) notDone.push(`Proof: ${p}`);
  const suite = !pc.cfg.test ? 'no test command is configured' : suiteGreenAtHead(pc) ? 'green on this commit' : undefined;
  if (!suite) notDone.push(`The full test suite is not green on this commit${s.lastRed?.failing?.length ? ` (${s.lastRed.failing[0]})` : ''}`);
  const slow = slowProblem(pc, s);
  if (slow) notDone.push(slow.charAt(0).toUpperCase() + slow.slice(1));
  if (!fastLane(s) && !isBatch(s) && s.evidence.verify?.result !== 'pass') notDone.push('The check stage did not pass');
  const review = s.evidence.review;
  if (review?.result !== 'pass') notDone.push('The review did not pass');
  else if (review.blocking) notDone.push(`${review.blocking} blocking review finding${review.blocking === 1 ? '' : 's'} still open`);
  if (prdEditedSinceApproval(s, readText(planFile(pc, 'prd.md')))) notDone.push('prd.md changed after it was approved, and the edits are not approved');
  for (const n of s.notDone ?? []) notDone.push(`${n.what} — ${n.why}`);

  const total = s.endProofs?.list.filter((p) => !p.retired).length ?? 0;
  const done = [
    `Tasks: ${built.length} of ${tasks.length} merged`,
    `Full test suite: ${suite ?? 'not green'}`,
    ...(slowStanding(pc, s) === 'green' ? [slowDone(s)] : []),
    ...(total ? [`Proofs: ${proofs.length ? `${proofs.length} problem${proofs.length === 1 ? '' : 's'} (see Not done)` : `all ${total} green`}`] : []),
    `Review: ${review?.result === 'pass' ? `passed${review.blocking ? `, ${review.blocking} blocking open` : ', nothing blocking'}` : 'not passed'}`,
  ];
  const calls = [...(s.calls ?? []).map((c) => `${c.what} — ${c.why}`), ...madeAlone(readText(planFile(pc, 'decisions.md')))];
  return { done, calls, notDone, draft: notDone.length > 0 };
}

/** cairn's part of a pull request body sits between these, so an update leaves anything written around it alone. */
const BODY_START = '<!-- cairn:start -->';
const BODY_END = '<!-- cairn:end -->';

/** The last line cairn wrote in a body before its part was marked (0.48), and the closing lines sessions added after it. */
const OLD_END = /^Plan: `[^`\n]+` · record: `RECORD\.md` in the plan folder$/m;
const CLOSING = /^(?:Closes [A-Z][A-Z0-9]*-\d+\s*)+/;

/**
 * The body GitHub has with cairn's part replaced by the new one. With no marked part, a body cairn wrote before 0.48 is
 * replaced up to its last line and what follows is kept; any other text is the user's and stays, below cairn's part.
 */
export function withCairnPart(existing: string, mine: string): string {
  const from = existing.indexOf(BODY_START);
  const to = existing.lastIndexOf(BODY_END);
  if (from >= 0 && to > from) return `${existing.slice(0, from)}${mine}${existing.slice(to + BODY_END.length)}`;
  const text = existing.replaceAll(BODY_START, '').replaceAll(BODY_END, '');
  const old = OLD_END.exec(text);
  const rest = (old ? text.slice(old.index + old[0].length) : text).trim().replace(CLOSING, '').trim();
  return rest ? `${mine}\n\n${rest}` : mine;
}

const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x.replace(/\s*\n\s*/g, ' ')}`) : ['- None']);

/** The pull request body: what was built, then Done, Calls made for you, and Not done. */
export function prBody(pc: PlanCtx, s: State): { title: string; body: string; report: PrReport } {
  const r = prReport(pc, s);
  // Work in another plan this one builds on: an order to merge in, not something left undone.
  let after: string[] = [];
  try {
    after = crossPlanBlockers(pc.ctx, s);
  } catch {
    // Other plans that can't be read never block a pull request.
  }
  const built = (sections(readText(planFile(pc, 'RECORD.md')) ?? '').get('what was built') ?? '').trim();
  // A pass lists the notes it moved out as too big, so they are not mistaken for dropped ones.
  const moved = (s.suggestions ?? []).filter((x) => x.kind === 'moved').map((x) => x.text);
  // A batch says which of its tickets it did not build, and why: left out on purpose, so not something undone.
  const left = isBatch(s) ? (s.linear?.issues ?? []).filter((i) => i.released && !parentKeys(s.linear!.issues).has(i.key)).map((i) => `${i.key} ${i.title}: ${i.released!.reason}`) : [];
  // Linear closes each of these when the pull request merges.
  const closes = closingKeys(pc, s).map((k) => `Closes ${k}`);
  const text = [
    ...(built ? [built, ''] : []),
    '## Done',
    ...list(r.done),
    '',
    `## Calls made for you (${r.calls.length})`,
    ...list(r.calls),
    '',
    `## Not done (${r.notDone.length})`,
    ...list(r.notDone),
    '',
    ...(moved.length ? [`## Moved out of this pass (${moved.length})`, ...list(moved), '', 'Too big for a polish pass: kept as follow-ups (filed in Linear when the repo uses it).', ''] : []),
    ...(left.length ? [`## Left out (${left.length})`, ...list(left), ''] : []),
    ...(after.length ? [`**Merge after:** ${after.join('; ')}`, ''] : []),
    r.draft ? 'This is a draft because something above is not done. Merge it as it is, or send it back with notes.' : isBatch(s) ? 'Every ticket taken is built and green. Merging is your sign-off.' : 'Everything the PRD asked for is done and green. Merging is your sign-off.',
    '',
    ...(approvedPage(pc, s) ? [`Visual brief${s.visual?.built ? ', updated to what was built' : ', as approved'}: \`${VISUAL_PAGE}\` in the plan folder (open it in a browser)${s.visual?.copy ? ` · private copy, for the person who ran this: ${s.visual.copy.url}` : ''}`, ''] : []),
    `Plan: \`${s.slug}\` · record: \`RECORD.md\` in the plan folder`,
    ...(closes.length ? ['', ...closes] : []),
  ].join('\n');
  // The record is free text: it can't end cairn's part early.
  const body = `${BODY_START}\n${text.replaceAll('<!-- cairn:', '<!-- cairn ')}\n${BODY_END}`;
  return { title: s.title, body, report: r };
}

const gh = (args: string[], cwd: string) => {
  const r = spawnSync('gh', args, { cwd, encoding: 'utf8', timeout: 60_000 });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

/** The open pull request's body and target, or undefined when they can't be read. */
function currentPr(cwd: string, branch: string): { body: string; base?: string } | undefined {
  const r = spawnSync('gh', ['pr', 'view', branch, '--json', 'body,baseRefName'], { cwd, encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) return undefined;
  try {
    const d = JSON.parse(r.stdout) as { body?: unknown; baseRefName?: unknown };
    return { body: typeof d.body === 'string' ? d.body : '', ...(typeof d.baseRefName === 'string' && d.baseRefName ? { base: d.baseRefName } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * `cairn pr not-done` records an unmet part of the goal that no check covers. `cairn pr body` prints the pull request body. `cairn pr open` pushes the plan branch and opens the pull request, or
 * updates the one that is open: its body and whether it is a draft both come from `prReport`, never from a flag.
 */
export function cmdPr(ctx: Ctx, action: string | undefined, opts: Opts, what?: string): Result {
  if (action !== 'body' && action !== 'open' && action !== 'not-done') throw new CliError('usage: cairn pr body | cairn pr open | cairn pr not-done "<what is not done>" --why "<why; what was tried; the fix you propose>"');
  const pc = planCtx(ctx);
  // A part of the goal no check covers (a requirement the checker found unmet, a leaked secret): said here, so the PR lists it.
  if (action === 'not-done') {
    const why = typeof opts.why === 'string' ? opts.why.trim() : '';
    if (!what?.trim() || !why) throw new CliError('usage: cairn pr not-done "<what is not done>" --why "<why; what was tried; the fix you propose>"');
    return mutate(pc, 'not done recorded', (s) => {
      (s.notDone ??= []).push({ at: now(), event: 'reported', what: what.trim(), why });
      log(s, 'not done: reported', what.trim(), why);
      return { message: `Recorded as not done: ${what.trim()}. The pull request will list it and open as a draft.` };
    });
  }
  const wt = pc.plan.worktree;
  const s0 = loadState(pc.plan.dir);
  const { title, body, report } = prBody(pc, s0);
  if (action === 'body') return { message: body, data: { title, body, ...report } };

  if (!['ship', 'learn', 'closed'].includes(s0.stage)) throw new Refusal(`the pull request opens at ship; the plan is in ${s0.stage}`, ['cairn next']);
  const record = fastLane(s0) ? undefined : recordCheck(pc, isBatch(s0) ? 'batch' : 'feature');
  if (record?.problems.length) throw new Refusal(record.problems.join('; '), [record.fix]);
  refreshAfter(pc);
  const pushed = gitTry(['push', '-u', 'origin', s0.branch], wt);
  if (!pushed.ok) throw new Refusal(`could not push ${s0.branch}: ${pushed.out}`, ['check the remote and credentials, then run cairn pr open again']);
  const head = git(['rev-parse', 'HEAD'], wt);
  const seen = gh(['pr', 'view', s0.branch, '--json', 'url,isDraft,state', '-q', '[.url, (.isDraft|tostring), .state] | join(" ")'], wt);
  const [seenUrl, seenDraft, seenState] = seen.ok ? seen.out.split(' ') : [];
  // Merged already (in GitHub, while the plan was still closing): what was just pushed is cairn's own record, not a new pull request.
  if (seen.ok && seenState === 'MERGED' && s0.pullRequest?.url === seenUrl && !changesSince(wt, s0.pullRequest.head, planRelOf(pc.plan), s0.baseMerges ?? []).length)
    return { message: `The pull request is already merged: ${seenUrl}. Nothing to update.`, data: { url: seenUrl, head, merged: true, ...report } };
  let url = seenUrl;
  let target = planTarget(wt, s0, pc.cfg);
  if (seen.ok && seenState === 'OPEN') {
    const live = currentPr(wt, s0.branch);
    if (!live) throw new Refusal('could not read the open pull request, and updating it blind could lose notes written on it', ['check gh (gh auth status), then run cairn pr open again']);
    // Opened while the plan was stacked, and that plan has merged since: it goes into this plan's own target now.
    const stale = !!live.base && live.base === s0.unstackedFrom && !s0.stackedOn;
    if (live.base && !stale) target = live.base;
    const edited = gh(['pr', 'edit', s0.branch, '--title', title, ...(stale ? ['--base', target] : []), '--body', withCairnPart(live.body, body)], wt);
    if (!edited.ok) throw new Refusal(`could not update the pull request: ${edited.out}`);
    if (String(report.draft) !== seenDraft) {
      const flipped = gh(['pr', 'ready', s0.branch, ...(report.draft ? ['--undo'] : [])], wt);
      if (!flipped.ok) throw new Refusal(`could not mark the pull request ${report.draft ? 'as a draft' : 'ready'}: ${flipped.out}`);
    }
  } else {
    const made = gh(['pr', 'create', '--base', target, '--head', s0.branch, '--title', title, '--body', body, ...(report.draft ? ['--draft'] : [])], wt);
    if (!made.ok) throw new Refusal(`could not open the pull request: ${made.out}`, ['check that gh is installed and signed in (gh auth status), then run cairn pr open again']);
    url = made.out.split('\n').filter((l) => /^https?:\/\//.test(l)).pop() ?? made.out;
  }
  rememberPrState({ url, branch: s0.branch }, 'open', prCacheFile(ctx.mainRoot));
  // The slow tests run once the pull request is open: until then the plan is still at work, not left as a draft.
  const slowDue = s0.stage === 'ship' && ['not run', 'stale'].includes(slowStanding(pc, s0));
  return mutate(pc, 'pull request opened', (s) => {
    s.pullRequest = { url: url as string, draft: report.draft, base: target, notDone: report.notDone.length, ...(slowDue ? { awaitingSlow: true } : {}), at: now(), head };
    trackPlan(ctx, s);
    log(s, s0.pullRequest ? 'pull request updated' : 'pull request opened', `${report.draft ? 'draft' : 'ready'}: ${url}`);
    const state = report.draft ? `a draft: ${report.notDone.length} not done` : 'ready to merge';
    const copy = s.stage === 'ship' ? undefined : copyStanding(pc.cfg, approvedPage(pc, s), s.visual?.copy);
    return {
      message: `Pull request ${s0.pullRequest ? 'updated' : 'opened'} (${state}): ${url}\nThe user merging it is the sign-off.${slowDue ? ' Next: the slow tests, as the procedure says (cairn merge-check, then cairn test --slow in the background), and cairn pr open again.' : s.stage === 'ship' ? ' Next: cairn advance, then finish the record and close (procedures/learn.md).' : `${copy?.due ? ` The visual brief's private copy is out of date: follow ${copy.guide}.` : ''} End the turn with the link.`}`,
      data: { url, head, ...report, ...(copy ? { copy } : {}) },
    };
  });
}

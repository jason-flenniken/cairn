import type { Ctx } from '../locate.ts';
import { CliError, now, readText, Refusal } from '../util.ts';
import { computeVerdict, parseScorecard } from '../direction.ts';
import { currentPhase } from '../ready.ts';
import { gate, mutate, planCtx, planFile, type Opts, type Result } from '../shared.ts';
import { isBatch } from '../batch.ts';
import { git, gitOk } from '../git.ts';
import { cairnPathspecExcludes } from '../paths.ts';
import { levelOf, loadState, log } from '../state.ts';

function cmdEvidencePhase(ctx: Ctx, opts: Opts): Result {
  const pc = planCtx(ctx);
  return mutate(pc, 'phase direction verdict', (s) => {
    // In Build, the phase built and waiting to finish; in Check, the last phase, whose on-track check runs there.
    const phase = s.stage === 'verify' ? s.phases.at(-1) : currentPhase(s);
    const ready = s.stage === 'verify' ? !!phase : s.stage === 'execute' && phase?.status === 'awaiting_approval';
    if (!phase || !ready) throw new Refusal('no phase is built and waiting to finish', ['finish the phase\'s tasks first (cairn ready / cairn task done)']);
    const rel = `direction/${phase.id}.md`;
    const md = readText(planFile(pc, rel));
    if (md === undefined) throw new Refusal(`${rel} does not exist`, ['run the direction check and write the report with a cairn-direction scorecard']);
    const { rows, problems } = parseScorecard(md);
    const covered = [...new Set(phase.tasks.flatMap((x) => x.covers))];
    const have = new Set(rows.requirements.map((r) => r?.id));
    const missing = covered.filter((id) => !have.has(id));
    if (missing.length) problems.push(`no row for covered requirement(s): ${missing.join(', ')}`);
    if (problems.length) throw new Refusal(`${rel} is not a valid scorecard:\n  - ${problems.join('\n  - ')}`);
    const result = computeVerdict(rows);
    const commit = git(['rev-parse', 'HEAD'], pc.plan.worktree);
    phase.verdict = { result, at: now(), commit, ...(opts.note ? { note: String(opts.note) } : {}) };
    log(s, `direction ${result}`, phase.name);
    return { message: `Recorded the direction verdict for "${phase.name}": ${result} at ${commit.slice(0, 7)}.`, data: { verdict: result, commit } };
  });
}

export function cmdEvidence(ctx: Ctx, kind: string | undefined, result: string | undefined, opts: Opts): Result {
  if (kind === 'phase') return cmdEvidencePhase(ctx, opts);
  if ((kind !== 'verify' && kind !== 'review') || (result !== 'pass' && result !== 'fail'))
    throw new CliError('usage: cairn evidence verify|review pass|fail [--note "…"] [--blocking N] | evidence phase [--note "…"]');
  const pc = planCtx(ctx);
  // Check's pass needs a green full suite on the code as it is now: the last phase no longer runs one before Check.
  const green = loadState(pc.plan.dir).lastGreen;
  const suiteCovers = !!green && gitOk(['diff', '--quiet', green.commit, 'HEAD', '--', '.', ...cairnPathspecExcludes()], pc.plan.worktree);
  return mutate(pc, `${kind} ${result}`, (s) => {
    gate(s.stage === kind, s, `evidence ${kind}`, opts, `the plan is in ${s.stage}, not ${kind}`);
    const blocking = opts.blocking !== undefined ? Number(opts.blocking) : undefined;
    if (result === 'pass' && blocking) throw new Refusal(`a review with ${blocking} blocking finding(s) can't pass`, ['fix them in place, then record the review with --blocking 0']);
    // A batch has no Check stage, so its review is where the full suite must be green.
    if (kind === 'review' && result === 'pass' && isBatch(s) && pc.cfg.test)
      gate(suiteCovers && !s.lastRed, s, 'evidence review', opts, 'the full suite has not passed on the current code', ['cairn test, fixing until it is green'], 'what');
    if (kind === 'verify' && result === 'pass') {
      if (pc.cfg.test && levelOf(s) !== 'mvp')
        gate(suiteCovers && !s.lastRed, s, 'evidence verify', opts, 'the full suite has not passed on the current code', ['cairn test (procedures/verify.md step 2), fixing until it is green'], 'what');
      // The last phase's on-track check and the Linear refresh run in Check, so their gates are here.
      const last = s.phases.at(-1);
      gate(last?.verdict?.result !== 'red', s, 'evidence verify', opts, `the on-track check for "${last?.name}" is red${last?.verdict?.note ? ` (${last.verdict.note})` : ''}`, ['fix what the report flags, then re-run `cairn evidence phase`'], 'what');
      const open = (s.linear?.changes ?? []).filter((c) => !c.handled);
      gate(!open.length, s, 'evidence verify', opts, `changes in Linear are not handled yet: ${open.map((c) => c.id).join(', ')}`, ['handle each as procedures/phase-end.md says (cairn linear depends | ack | release)'], 'how');
    }
    s.evidence[kind] = { result, at: now(), ...(opts.note ? { note: String(opts.note) } : {}), ...(blocking !== undefined ? { blocking } : {}) };
    log(s, `${kind} ${result}`, opts.note ? String(opts.note) : undefined);
    return { message: `Recorded ${kind}: ${result}.` };
  });
}

export function cmdDriftAck(ctx: Ctx, path: string | undefined, opts: Opts): Result {
  if (!path && !opts.all) throw new CliError('usage: cairn drift ack <path>|--all [--note "…"]');
  const pc = planCtx(ctx);
  return mutate(pc, undefined, (s) => {
    const hits = s.drift.filter((d) => !d.acked && (opts.all || d.path === path));
    if (!hits.length) throw new Refusal(`no unreviewed drift${path ? ` for ${path}` : ''}`);
    for (const d of hits) d.acked = { at: now(), ...(opts.note ? { note: String(opts.note) } : {}) };
    log(s, 'drift reviewed', hits.map((d) => d.path).join(', '));
    return { message: `Marked ${hits.length} drift entr${hits.length === 1 ? 'y' : 'ies'} as reviewed.` };
  });
}

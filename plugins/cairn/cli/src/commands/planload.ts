import type { Ctx } from '../locate.ts';
import { mergeProgress, parsePlan } from '../plan-parse.ts';
import { allTasks, chainText, criticalPath, earlyBuild, scopeClashes, ticketChains } from '../ready.ts';
import { crossPlanScopeWarnings } from './status.ts';
import { levelOf, log, setStage } from '../state.ts';
import { hashText, readText, Refusal } from '../util.ts';
import { isFoundational, isPublished, issueOrderProblems, linearConfig, taskTickets } from '../linear.ts';
import { sections } from '../sections.ts';
import { loadState } from '../state.ts';
import { onPlanLoaded } from './linear.ts';
import { keepPublishedTickets } from './publish.ts';
import { mutate, planCtx, planFile, type Opts, type Result } from '../shared.ts';
import { isBatch } from '../batch.ts';
import { loadBatch } from './batch.ts';
import { mergeProofs, parseProofs, proofsRequired, type ParsedProofs } from '../endproofs.ts';

export function cmdPlanLoad(ctx: Ctx, opts: Opts): Result {
  const pc = planCtx(ctx);
  if (isBatch(loadState(pc.plan.dir))) return loadBatch(pc, opts);
  const planMd = readText(planFile(pc, 'plan.md'));
  const prdMd = readText(planFile(pc, 'prd.md')) ?? '';
  if (!planMd) throw new Refusal('plan.md does not exist', ['write it from templates/plan.md']);
  const parsed = parsePlan(planMd, prdMd);
  // Issues pulled from Linear keep their blocked-by order: a task for a blocked issue comes after the blocker's tasks.
  const link = loadState(pc.plan.dir).linear;
  if (link && !parsed.problems.length) parsed.problems.push(...issueOrderProblems(link, parsed.phases, prdMd, planMd));
  // A foundational issue asks for an explicit approach: the plan names the one chosen and each one rejected.
  const approaches = (sections(planMd).get('approaches considered') ?? '').replace(/<!--[\s\S]*?-->/g, '').trim();
  // The template's placeholders (<approach>, <reason>) are not an approach.
  if (isFoundational(link, linearConfig(pc.cfg)) && (!approaches || /<(approach|reason)>/.test(approaches)))
    parsed.problems.push('this plan is foundational (an issue carries the foundational label), and plan.md has no ## Approaches considered: name the approach chosen and each one rejected, with a reason');
  // End-state proofs: written before the plan is approved, so the build has a done it can't redefine.
  // --plan-only: the plan-writer loads its plan while the proof-writer may still be writing proofs.md. The proofs stay
  // as they are in state; cairn advance still refuses until the full load has the proofs in it.
  const planOnly = !!opts['plan-only'];
  const proofsMd = planOnly ? undefined : readText(planFile(pc, 'proofs.md'));
  const proofs: ParsedProofs | undefined = proofsMd ? parseProofs(proofsMd, prdMd, planMd, pc.plan.worktree) : undefined;
  if (proofs) parsed.problems.push(...proofs.problems);
  else if (!planOnly && proofsRequired(loadState(pc.plan.dir))) parsed.problems.push('proofs.md does not exist: the proof-writer writes it (and the proof code); load the plan alone meanwhile with cairn plan load --plan-only');
  if (proofs && pc.cfg.proofServer && !proofs.sharedServer && proofs.list.length)
    proofs.warnings.push('the config has proofServer, but proofs.md does not say `server: shared`, so each proof starts its own server: when the proof configs reuse a running one (CAIRN_SERVER), add `server: shared` to the cairn-proofs block');
  if (parsed.problems.length) throw new Refusal(`plan.md is not loadable:\n  - ${parsed.problems.join('\n  - ')}`, ['fix plan.md, then cairn plan load']);
  return mutate(pc, 'plan loaded', (s) => {
    const replanning = s.stage !== 'plan';
    if (planOnly && replanning) throw new Refusal(`--plan-only is for the first load, while the proofs are still being written; the plan is in ${s.stage}`, ['cairn plan load --replan']);
    if (replanning && !opts.replan) throw new Refusal(`the plan is in ${s.stage}; changing it mid-flight is a re-plan`, ['cairn plan load --replan']);
    if (!['plan', 'execute', 'verify', 'review'].includes(s.stage)) throw new Refusal(`a plan can't be loaded in ${s.stage}`);
    const keptId = s.log.some((l) => l.event === 'escalated') ? allTasks(s).find((x) => x.id === 'fix' || x.id === 'change')?.id : undefined;
    if (keptId && !parsed.phases.some((p) => p.tasks.some((x) => x.id === keptId))) throw new Refusal(`the new plan drops the "${keptId}" task that escalate kept`, [`keep a task with id "${keptId}" in plan.md`]);
    // Tasks that started before the lock are being built from the plan as it was: a reload may not move them.
    if (!replanning) {
      const next = new Map(parsed.phases.flatMap((p) => p.tasks).map((x) => [x.id, x]));
      const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
      const moved = allTasks(s).filter((x) => x.status !== 'pending' && next.has(x.id) && !(same(x.scope, next.get(x.id)!.scope) && same(x.blockedBy, next.get(x.id)!.blockedBy)));
      if (moved.length)
        throw new Refusal(`the new plan changes the scope or blockers of tasks that already started: ${moved.map((x) => x.id).join(', ')}`, ['keep their scope and blocked_by as they were in plan.md, or put the change in a new task']);
    }
    const { phases, lostDone } = mergeProgress(parsed.phases, s.phases);
    if (lostDone.length) throw new Refusal(`the new plan drops tasks that already started or finished: ${lostDone.join(', ')}`, ['keep them in plan.md']);
    // A ticket's status in Linear moves when the tasks that build it do. At Polished each task builds one ticket; below
    // it, related tickets (shared files, a chain) may share one task, and each moves when that task does.
    if (s.linear && isPublished(s.linear)) keepPublishedTickets(s.linear, phases);
    else if (s.linear) {
      const { issueOf, spans } = taskTickets(s.linear, phases, prdMd);
      const started = new Set(allTasks(s).filter((x) => x.status !== 'pending').map((x) => x.id));
      const open = levelOf(s) === 'polished' ? spans.filter((x) => !started.has(x.task)) : [];
      if (open.length)
        throw new Refusal(`at Polished each task builds one ticket, and ${open.map((x) => `task "${x.task}" covers requirements of ${x.keys.join(' and ')}`).join('; ')}`, [
          'split each such task into one task per ticket in plan.md, then cairn plan load',
        ]);
      for (const t of phases.flatMap((p) => p.tasks)) {
        const many = spans.find((x) => x.task === t.id)?.keys;
        const k = many?.[0] ?? issueOf.get(t.id);
        if (k) t.issue = k;
        else delete t.issue;
        if (many) t.issues = many;
        else delete t.issues;
      }
    }
    s.phases = phases;
    s.planHash = hashText(planMd);
    if (planOnly) s.planOnly = true;
    else delete s.planOnly;
    if (proofs && proofsMd) s.endProofs = mergeProofs(s.endProofs, proofs, hashText(proofsMd));
    onPlanLoaded(s);
    if (replanning) {
      setStage(s, 'plan');
      delete s.approvals.plan;
      delete s.evidence.verify;
      delete s.evidence.review;
      for (const p of s.phases) delete p.verdict;
      log(s, 're-plan loaded', `${allTasks(s).length} tasks`);
      // A re-plan changes how the goal is reached, not the goal: recorded for the pull request, never asked.
      if (s.approvals.prd || s.repro) (s.calls ??= []).push({ at: new Date().toISOString(), event: 're-plan', what: `the plan was changed mid-build (${allTasks(s).length} tasks now)`, why: typeof opts.call === 'string' && opts.call.trim() ? opts.call.trim() : 'no reason given' });
    } else log(s, 'plan loaded', `${s.phases.length} phases, ${allTasks(s).length} tasks`);
    // Reports only: a serial plan or a shared file is the user's call, never a refusal.
    const chain = criticalPath(s.phases);
    const chainLine = chain.total ? `\nLongest chain: ${chain.count} of ${chain.total} tasks (${chainText(chain.tasks)}); at most ${pc.cfg.maxParallel} at once.` : '';
    // Tasks with no dependency between them that still cannot run together: they share a file.
    const shared = scopeClashes(s.phases);
    const sharedLine = shared.length
      ? `\nShared files: ${shared.length} pair${shared.length === 1 ? '' : 's'} of tasks cannot run side by side (${shared.slice(0, 3).map((c) => `${c.a} and ${c.b}: ${c.glob}`).join('; ')}${shared.length > 3 ? '; …' : ''}). Narrow a scope, or have one task own the shared file.`
      : '';
    // One ticket cut into steps that wait on each other: each step costs a builder, a review and a merge, and none runs beside the others.
    const chained = ticketChains(s.phases);
    const chainedLine = chained.length
      ? `\nChained steps: ${chained.slice(0, 3).map((c) => `${c.ticket} is ${c.tasks.length} tasks in a row (${c.tasks.join(' → ')})`).join('; ')}${chained.length > 3 ? '; …' : ''}. Fold them into one task, or cut them so they can run side by side.`
      : '';
    const clashes = crossPlanScopeWarnings(pc.ctx, s.slug, s.phases);
    const opus = allTasks(s).filter((x) => x.model === 'opus');
    // Each task costs a worktree, a builder and a merge: at Standard, small ones are better folded into a neighbour.
    const small = levelOf(s) === 'standard' ? allTasks(s).filter((x) => x.complexity === 'simple').map((x) => x.id) : [];
    const smallLine = small.length >= 2 ? `\nSmall tasks: ${small.join(', ')}. Fold each into the task it feeds unless it runs beside real work.` : '';
    const opusLine = opus.length ? `\nOpus builds: ${opus.map((x) => `${x.name} (${x.modelReason})`).join(', ')}.` : '';
    return {
      message: `Loaded ${s.phases.length} phases and ${allTasks(s).length} tasks.${replanning ? ' The re-plan is recorded for the pull request (give the reason with --call).' : ''}${chainLine}${sharedLine}${chainedLine}${smallLine}${opusLine}${[...clashes, ...(proofs?.warnings ?? [])].map((c) => `\nWarning: ${c}`).join('')}${planOnly ? `\nproofs.md was not read (--plan-only).${earlyBuild(s) ? ' Next: start the first tasks now (cairn task start --ready; they merge after the lock). Once the proofs are written and seen failing, cairn plan load loads both.' : ' Next: once the proofs are written and seen failing, cairn plan load loads both.'}` : earlyBuild(s) ? '\nNext: start the first tasks now (cairn task start --ready; they merge after the lock), see every proof fail (cairn prove), then cairn advance. No approval is needed.' : '\nNext: see every proof fail (cairn prove), then cairn advance. No approval is needed.'}`,
      data: { phases: s.phases.map((p) => ({ id: p.id, name: p.name, tasks: p.tasks.map((x) => x.id) })), chain, ...(shared.length ? { shared } : {}), ...(chained.length ? { chained } : {}), ...(small.length >= 2 ? { small } : {}), warnings: [...clashes, ...(proofs?.warnings ?? [])] },
    };
  });
}

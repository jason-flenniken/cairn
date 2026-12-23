import { LEVEL_LABEL, STAGES, STAGE_LABEL, STEP_LABEL } from './types.ts';
import { leftOut } from './ready.ts';
import type { Approval, Phase, Stage, Task, State } from './types.ts';

const day = (iso?: string) => (iso ? iso.slice(0, 10) : '');

export interface Next {
  procedure: string;
  substep?: string;
  text: string;
}

const names = (xs: Task[]) => xs.map((x) => x.name).join(', ');

/** The pull request was opened so the slow tests could run on it, and they have not ended green yet. */
const slowDue = (s: State): boolean => s.stage === 'ship' && !!s.pullRequest?.awaitingSlow;
const SLOW_DUE = 'The pull request is open as a draft until the slow tests pass. Run them (cairn merge-check, then cairn test --slow in the background), fix what fails, then run cairn pr open again.';

/** The single correct next step for a plan. */
export function nextFor(s: State): Next {
  if (s.stage === 'closed' && s.track === 'batch' && !s.phases.length) return { procedure: 'status', text: 'Every ticket of this batch was left out, so it closed with nothing built.' };
  if (s.stage === 'closed') return { procedure: 'status', text: 'This plan is closed. Its record is in RECORD.md.' };
  if (s.paused) return { procedure: 'resume', text: `Paused ${day(s.paused.at)}. Resume to pick up where it stopped.` };
  const all = s.phases.flatMap((p) => p.tasks);
  // A quick plan has one procedure for every stage it passes through.
  if (s.track === 'quick') {
    const built = all.length > 0 && all.every((x) => x.status === 'done');
    if (s.stage === 'execute') return { procedure: 'quick', text: built ? 'The change is built. Advance to review.' : all.some((x) => x.status === 'in_progress') ? 'Continue building the change.' : 'Build the change in its one task.' };
    if (s.stage === 'review') return { procedure: 'quick', text: 'Review the change and record the result.' };
    return { procedure: 'quick', text: slowDue(s) ? SLOW_DUE : s.pullRequest ? `The pull request is open${s.pullRequest.draft ? ' as a draft' : ''} (${s.pullRequest.url}). Advance to close the plan, then run cairn pr open again and end the turn.` : 'Write the short record, then open the pull request (cairn pr open).' };
  }
  if (s.track === 'batch') {
    const p = { procedure: 'batch' };
    if (s.stage === 'plan') return { ...p, text: s.linear ? 'Group the tickets in batch.md, then load it (cairn plan load): that starts the build.' : 'Pull the tickets in (cairn linear import).' };
    if (s.stage === 'review') return { ...p, text: 'Review the whole branch once, with the full suite beside it, and record the result.' };
    if (s.stage === 'ship') return { ...p, text: slowDue(s) ? SLOW_DUE : s.pullRequest ? `The pull request is open${s.pullRequest.draft ? ' as a draft' : ''} (${s.pullRequest.url}). Advance to close the plan, then run cairn pr open again and end the turn.` : 'Write the short record, then open the pull request (cairn pr open).' };
    const out = new Set(leftOut(s).map((x) => x.id));
    if (all.every((x) => x.status === 'done' || out.has(x.id))) return { ...p, text: 'Every group that can be built is built. Run `cairn phase finish` to go to review.' };
    const running = all.filter((x) => x.status === 'in_progress' && !out.has(x.id));
    return { ...p, text: running.length ? `Continue the running groups: ${names(running)}.` : 'Start the groups (cairn task start --ready).' };
  }
  switch (s.stage) {
    case 'repro':
      return s.repro
        ? { procedure: 'fix', substep: 'advance', text: 'Repro recorded. Advance to the fix.' }
        : { procedure: 'fix', text: 'Record a command that reproduces the bug (cairn repro).' };
    case 'discover':
      return { procedure: 'discover', text: 'Interview: settle the open decisions, then move on to the PRD.' };
    case 'prd':
      return s.approvals.prd
        ? { procedure: 'prd', substep: 'advance', text: 'PRD approved. Advance to planning; from here the run does not stop until the pull request is open.' }
        : { procedure: 'prd', text: 'Draft the PRD and get it approved.' };
    case 'plan':
      return { procedure: 'plan', text: 'Write the phased plan and the proofs, load them, see the proofs fail, then advance to the build. No approval.' };
    case 'execute': {
      const phase = s.phases.find((p) => p.status !== 'done');
      if (!phase && s.track === 'fix' && s.repro) return { procedure: 'review', text: 'The fix is built. Advance to review.' };
      if (!phase) return { procedure: 'verify', text: 'All phases are done. Advance to verification.' };
      if (phase.status === 'awaiting_approval')
        return { procedure: 'phase-end', text: `Phase "${phase.name}" is built. Run \`cairn phase finish\` to continue.` };
      const running = all.filter((x) => x.status === 'in_progress');
      if (running.length)
        return { procedure: 'execute', substep: 'continue', text: `Continue running tasks: ${running.map((x) => `${x.name} (${x.substep ?? 'implementing'})`).join(', ')}.` };
      return { procedure: 'execute', text: `Start the next ready tasks in phase "${phase.name}".` };
    }
    case 'verify':
      return { procedure: 'verify', text: 'Verify the build against the PRD and record the result.' };
    case 'review':
      return { procedure: 'review', text: 'Review the whole branch and record the result.' };
    case 'ship':
      if (slowDue(s)) return { procedure: 'ship', substep: 'slow-tests', text: SLOW_DUE };
      return s.pullRequest
        ? { procedure: 'ship', substep: 'advance', text: `The pull request is open${s.pullRequest.draft ? ' as a draft' : ''} (${s.pullRequest.url}). Advance, finish the record and close, then run cairn pr open again and end the turn: the user merges or sends it back.` }
        : { procedure: 'ship', text: 'Write the completion record, then open the pull request (cairn pr open).' };
    case 'learn':
      return { procedure: 'learn', text: 'Capture anything worth keeping, then close the plan.' };
  }
}

/** The step in words, for the current stage only: "fixing 3 findings", "waiting on approval". */
export function stepText(s: State): string | undefined {
  const st = s.step;
  if (!st || st.stage !== s.stage) return undefined;
  const label = STEP_LABEL[st.name] ?? st.name;
  if (st.name === 'fixing' && st.count !== undefined) return `${label} ${st.count} finding${st.count === 1 ? '' : 's'}`;
  return label;
}

/** The level in words for display; empty for a plan that never chose one (old plans, the fix track). */
export const levelLabel = (s: State): string => (s.level && LEVEL_LABEL[s.level]) || '';

/** Per-stage time as text: "Discover 4m · Plan 12m"; "n/a" for a plan with no history. */
export function timingText(times: Partial<Record<Stage, number>> | null): string {
  if (!times) return 'n/a';
  const fmt = (ms: number) => {
    const m = Math.round(ms / 60_000);
    return ms < 60_000 ? '<1m' : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
  };
  return STAGES.filter((st) => times[st] !== undefined).map((st) => `${STAGE_LABEL[st]} ${fmt(times[st]!)}`).join(' · ') || 'n/a';
}

/** How a plan's pull request reads after its stage. `checking`: it merged, and its Linear tickets are not checked yet. */
export function prLabel(pr: 'open' | 'merged' | 'closed' | undefined, checking = false): string | undefined {
  if (pr === 'open') return 'PR open';
  if (pr === 'closed') return 'PR closed, not merged';
  return pr === 'merged' ? (checking ? 'Merged · checking tickets' : 'Merged') : undefined;
}

export function progress(s: State, pr?: string): string {
  const stage = `${STAGE_LABEL[s.stage]}${pr ? ` · ${pr}` : ''}`;
  // After Build the phases are finished: show the stage and its step, not the phase count.
  if (STAGES.indexOf(s.stage) > STAGES.indexOf('execute')) {
    const step = stepText(s);
    return step ? `${stage} · ${step}` : stage;
  }
  const all = s.phases.flatMap((p) => p.tasks);
  if (!s.phases.length) return stage;
  const done = all.filter((x) => x.status === 'done').length;
  const running = all.filter((x) => x.status === 'in_progress').length;
  const pi = s.phases.findIndex((p) => p.status !== 'done');
  const phase = pi === -1 ? '' : ` · phase ${pi + 1}/${s.phases.length} "${s.phases[pi].name}"`;
  return `${stage}${phase} · ${done}/${all.length} tasks done${running ? ` · ${running} running` : ''}`;
}

const SOURCE_LABEL = { mod: 'you, in the menu', terminal: 'you, in the terminal' } as const;

/** Who gave an approval: the user (menu or terminal) or the agent relaying. */
const approvedBy = (a: Approval): string => {
  if (a.source === 'mod' || a.source === 'terminal') return ` (${SOURCE_LABEL[a.source]})`;
  if (a.via === 'brief') return ` (by your approval of the ${a.milestone ?? 'milestone'} brief)`;
  return a.via === 'agent' ? ' (relayed by agent)' : '';
};

/** The proof source an override logged in its detail, as a label. */
const overrideSource = (detail = ''): string => {
  const m = detail.match(/\(source: (mod|terminal)\)\s*$/);
  return m ? ` (${SOURCE_LABEL[m[1] as 'mod' | 'terminal']})` : '';
};

const openDrift = (s: State) => s.drift.filter((d) => !d.acked);

export function summary(s: State, pr?: string): string {
  const drift = openDrift(s).length;
  return `${s.title} (${s.slug}): ${progress(s, pr)}${s.paused ? ' · PAUSED' : ''}${drift ? ` · ${drift} out-of-scope edit(s)` : ''}`;
}

const taskIcon = (x: Task, done: Set<string>) =>
  x.status === 'done' ? '✓' : x.status === 'in_progress' ? '◐' : x.blockedBy.some((b) => !done.has(b)) ? '⊘' : '○';
const phaseIcon = (p: Phase) => ({ done: '✓', awaiting_approval: '◆', in_progress: '◐', pending: '○' })[p.status];

export function renderStatus(s: State): string {
  const next = nextFor(s);
  const all = s.phases.flatMap((p) => p.tasks);
  const byId = new Map(all.map((x) => [x.id, x]));
  const done = new Set(all.filter((x) => x.status === 'done').map((x) => x.id));
  const out: string[] = [
    `# ${s.title}: status`,
    '',
    '<!-- Generated by cairn from state.json. Edits here are overwritten. -->',
    '',
    `**Where we are:** ${progress(s)}`,
    `**Next:** ${next.text}`,
  ];
  if (s.paused) out.push(`**Paused** since ${day(s.paused.at)}. See handoff.md.`);
  out.push('', `Branch \`${s.branch}\` from \`${s.base}\` · started ${day(s.created)} · updated ${day(s.updated)}`);

  if (s.phases.length) {
    out.push('', '## Phases');
    for (const p of s.phases) {
      out.push(`- ${phaseIcon(p)} ${p.name}${p.status === 'awaiting_approval' ? ' (built, ready to finish)' : ''}`);
      for (const x of p.tasks) {
        let tail = '';
        if (x.status === 'in_progress') tail = ` (${x.substep ?? 'implementing'}${x.fixRound ? `, fix attempt ${x.fixRound}` : ''})`;
        else if (x.status === 'pending') {
          const on = x.blockedBy.filter((b) => !done.has(b)).map((b) => byId.get(b)?.name ?? b);
          if (on.length) tail = ` (waits on ${on.join(', ')})`;
        }
        out.push(`  - ${taskIcon(x, done)} ${x.name}${tail}`);
      }
    }
  }

  const checkpoints: string[] = [];
  const a = s.approvals;
  if (a.prd) checkpoints.push(`PRD approved ${day(a.prd.at)}${approvedBy(a.prd)}`);
  if (a.plan) checkpoints.push(`Plan locked ${day(a.plan.at)}`);
  if (s.evidence.verify) checkpoints.push(`Verify: ${s.evidence.verify.result}${s.evidence.verify.note ? ` (${s.evidence.verify.note})` : ''}`);
  if (s.evidence.review) checkpoints.push(`Review: ${s.evidence.review.result}${s.evidence.review.note ? ` (${s.evidence.review.note})` : ''}`);
  if (a.ship) checkpoints.push(`Ship approved ${day(a.ship.at)}${approvedBy(a.ship)}`);
  if (s.pullRequest) checkpoints.push(`Pull request ${s.pullRequest.draft ? 'opened as a draft' : 'opened'} ${day(s.pullRequest.at)}: ${s.pullRequest.url}`);
  if (checkpoints.length) out.push('', '## Checkpoints', ...checkpoints.map((c) => `- ${c}`));

  const drift = openDrift(s);
  if (drift.length) out.push('', '## Out-of-scope edits to review', ...drift.map((d) => `- \`${d.path}\`: ${d.reason}`));

  const overrides = s.log.filter((l) => l.override);
  if (overrides.length) out.push('', '## Overrides', ...overrides.map((l) => `- ${day(l.at)} ${l.event}: ${l.override}${overrideSource(l.detail)}`));

  out.push('', '## Recent activity', ...s.log.slice(-8).reverse().map((l) => `- ${l.at.slice(0, 16).replace('T', ' ')} ${l.event}${l.detail ? `: ${l.detail}` : ''}`));
  return out.join('\n') + '\n';
}

export interface IndexRow {
  state: State;
  live: boolean;
  worktree?: string;
  /** Set by `cairn status` only: closed or in learn, and the branch is not merged yet. */
  prOpen?: boolean;
  /** Absolute plan folder: in its worktree, else where it would sit in the main checkout. */
  dir: string;
}

// What a plan's row says in words: its stage, its tasks, its pull request, how long it has left. The pane draws these
// (header.tsx re-exports them) and the CLI's web view prints the same words, so this file imports nothing from the
// engine: only estimate.ts and call.ts, which import nothing either.
import { clean } from './call.ts'
import { planRange, rangeText, type EstPlan, type EstTask, type PlanHistory } from './estimate.ts'

export type Task = EstTask & {
  worktree?: string
  /** Where a running task is: implementing, reviewing, fixing, merging or blocked. */
  substep?: string
  /** How many times its review sent it back for fixes. */
  fixRound?: number
}
export type Phase = { name?: string; status?: string; tasks?: unknown; verdict?: { result?: string } }

/** The parts of a plan's state these words read. The pane's `CairnPlanState` fits it. */
export type RowState = EstPlan & {
  slug?: string
  title?: string
  step?: { stage?: string; name?: string } | null
  paused?: { at?: string } | null
  approvals?: Record<string, unknown>
  pullRequest?: { url?: string; draft?: boolean; notDone?: number } | null
  notDone?: unknown
}

/** The parts of a `cairn status --all --json` row these words read. The pane's `CairnPlanRow` fits it. */
export type Row = {
  state: RowState
  stepText?: string
  prLabel?: string
  prOpen?: boolean
  ready?: { kind?: string } | null
  timing?: Record<string, number> | null
  maxParallel?: number
}

/** What finished plans say about times, and when the rows were read. */
export type Times = { history?: Record<string, PlanHistory>; readAt?: number }

export const STAGE_LABEL: Record<string, string> = {
  discover: 'Discover', repro: 'Repro', prd: 'PRD', plan: 'Plan', execute: 'Build', verify: 'Check',
  review: 'Review', ship: 'Ship', learn: 'Learn', closed: 'Closed',
}

/** The stages after Build: the phases are finished, so the header shows the stage and its step instead. */
export const LATE_STAGES = ['verify', 'review', 'ship', 'learn']

/** 1h 05m; with `isCoarse` whole minutes below an hour (4m), otherwise 4m 12s. */
export function fmtDuration(ms: number, isCoarse = false): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`
  if (isCoarse) return `${Math.max(1, Math.round(total / 60))}m`
  return m > 0 ? `${m}m ${total % 60}s` : `${total}s`
}

export const list = <T,>(x: unknown): T[] => (Array.isArray(x) ? (x.filter(v => v !== null && typeof v === 'object') as T[]) : [])
export const phasesOf = (s: RowState) => list<Phase>(s.phases)
export const tasksOf = (s: RowState) => phasesOf(s).flatMap(p => list<Task>(p.tasks))
/** The index of the phase being built: the first not done; -1 once every phase is done. */
export const phaseAt = (s: RowState) => phasesOf(s).findIndex(p => p.status !== 'done')
export const stageOf = (s: RowState, pr?: string) => `${STAGE_LABEL[s.stage ?? ''] ?? String(s.stage ?? '?')}${pr === undefined ? '' : ` · ${pr}`}`
/** How the plan's pull request stands, as the CLI worded it; undefined before there is one. */
export const prText = (r: Row): string | undefined => r.prLabel ?? (r.prOpen === true ? 'PR open' : undefined)
export const isActive = (r: Row) => r.state.stage !== 'closed'
/** True while the plan's agent has put a question to the person that only its own session can take. */
export const isAsking = (r: Row) => r.state.step?.name === 'asking' && r.state.step.stage === r.state.stage
/** The plans other than `here` that want the person: a document waits on approval, or the plan asks in its own session. */
export const waitingOn = <R extends Row>(plans: R[], here: string | undefined) =>
  plans.filter(r => r.state.slug !== here && (r.ready !== undefined || (isActive(r) && isAsking(r))))

/** What a finished-plans history says about a plan of this one's level; undefined with too few finished plans. */
export const historyFor = (row: Row, times: Times) => times.history?.[row.state.level ?? 'standard']

/** `45m–1h45m`: how long until the plan's pull request; undefined when there is nothing honest to say. */
export function prRange(row: Row, times: Times, nowMs: number): string | undefined {
  const range = planRange(row.state, historyFor(row, times), nowMs, row.maxParallel)
  return range === undefined ? undefined : rangeText(range)
}

const STAGE_DOING: Record<string, string> = { plan: 'planning', execute: 'building', verify: 'checking', review: 'in review', ship: 'shipping' }

/** `27m building`: the time in the current stage, which goes on counting from when the CLI gave it. */
export function stageTime(row: Row, times: Times, nowMs: number): string | undefined {
  const ms = stageElapsed(row, times, nowMs)
  return ms === undefined ? undefined : `${fmtDuration(ms, true)} ${stageDoing(row)}`
}

/** How long the plan has been in its stage, paused time left out; undefined when the CLI gave no time or it is closed. */
export function stageElapsed(row: Row, times: Times, nowMs: number): number | undefined {
  const stage = row.state.stage ?? ''
  const ms = row.timing?.[stage]
  if (typeof ms !== 'number' || stage === 'closed') return undefined
  const since = row.state.paused || times.readAt === undefined ? 0 : Math.max(0, nowMs - times.readAt)
  return ms + since
}

/** `building`, `in review`, `in PRD`: the stage as the time beside it reads. */
export function stageDoing(row: Row): string {
  const stage = row.state.stage ?? ''
  return STAGE_DOING[stage] ?? `in ${STAGE_LABEL[stage] ?? stage}`
}

/** After Build: " · fixing 3 findings", then " · 2 running" while agents work. */
export function lateTail(row: Row, running: number): string {
  if (!LATE_STAGES.includes(row.state.stage ?? '')) return ''
  const step = row.stepText
  return `${step !== undefined ? ` · ${step}` : ''}${running > 0 ? ` · ${running} running` : ''}`
}

/** In Build: " · wrapping up phase", the CLI's step for the stage, after the phase text. */
export function buildStep(row: Row): string {
  return row.state.stage === 'execute' && row.stepText !== undefined && row.stepText !== '' ? ` · ${row.stepText}` : ''
}

/**
 * The hands-off lines under the plan title: "Hands-off · <step>" once the PRD is approved and the plan is not closed
 * (a PRD edited since waits on the person, so it is not hands-off), and the pull request as the CLI recorded it:
 * A batch has no approval and is hands-off from its start.
 * "PR ready: <url>", or "PR draft · 2 not done: <url>" (the count is the recorded not-done entries; "PR draft: <url>" when none).
 */
export function handsOffLines(row: Row): string[] {
  const s = row.state
  const lines: string[] = []
  const isFixing = s.track === 'fix' && s.stage !== 'discover' && s.stage !== 'repro'
  if (s.stage !== 'closed' && row.ready?.kind !== 'prd' && (Boolean(s.approvals?.prd) || isFixing || s.track === 'batch')) {
    lines.push(row.stepText !== undefined && row.stepText !== '' ? `Hands-off · ${row.stepText}` : 'Hands-off')
  }
  const pr = s.pullRequest
  if (pr !== undefined && pr !== null && typeof pr.url === 'string') {
    const n = typeof pr.notDone === 'number' ? pr.notDone : Array.isArray(s.notDone) ? s.notDone.length : 0
    lines.push(pr.draft === true ? `PR draft${n > 0 ? ` · ${n} not done` : ''}: ${pr.url}` : `PR ready: ${pr.url}`)
  }
  return lines
}

/** What a task's substep reads as in the header. */
const TASK_STEP: Record<string, string> = { implementing: 'building', reviewing: 'in review', fixing: 'fixing', merging: 'merging', blocked: 'blocked' }

/**
 * "1 fixing · 2 in review": where the started, unfinished tasks are, so a done count that holds still
 * (a task counts only once it merges) still shows the work moving. Empty when no task reports a step.
 */
export function taskSteps(tasks: Task[]): string {
  const counts = new Map<string, number>()
  for (const t of tasks) {
    if (t.status === 'done' || typeof t.substep !== 'string' || t.substep === '') continue
    const step = TASK_STEP[t.substep] ?? clean(t.substep)
    counts.set(step, (counts.get(step) ?? 0) + 1)
  }
  return [...counts].map(([step, n]) => `${n} ${step}`).join(' · ')
}

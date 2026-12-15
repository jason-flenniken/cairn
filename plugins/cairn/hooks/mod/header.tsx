// The plan header the pane draws over Now (FR-09) with how far it is from its pull request, the status line `$.ui.status` shows (FR-11),
// and the plan-reading helpers the other pane modules share.
import type { Elements, EngineInterface, RenderSurface } from 'claude-code'
import type { CairnPlanRow, CairnPlanState, CairnView } from '../../types/index.d.ts'
import { readAgents } from './activity.ts'
import { planRange, rangeText, type EstTask } from './estimate.ts'
import { clean, fmtDuration } from './util.ts'

/** The element table a render hook resolved, as the pane modules draw with it. */
export type Ui = Elements[RenderSurface]

export type Task = EstTask & {
  worktree?: string
  /** Where a running task is: implementing, reviewing, fixing, merging or blocked. */
  substep?: string
  /** How many times its review sent it back for fixes. */
  fixRound?: number
}
export type Phase = { name?: string; status?: string; tasks?: unknown; verdict?: { result?: string } }

export const STAGE_LABEL: Record<string, string> = {
  discover: 'Discover', repro: 'Repro', prd: 'PRD', plan: 'Plan', execute: 'Build', verify: 'Check',
  review: 'Review', ship: 'Ship', learn: 'Learn', closed: 'Closed',
}

/** One color per stage: the header, progress bar and borders of working cards use it. */
export const STAGE_COLOR: Record<string, string> = {
  discover: 'cyan', repro: 'red', prd: 'magenta', plan: 'blue', execute: 'yellowBright', verify: 'greenBright',
  review: 'magentaBright', ship: 'cyanBright', learn: 'blueBright', closed: 'gray',
}

/** The stages after Build: the phases are finished, so the header shows the stage and its step instead. */
const LATE_STAGES = ['verify', 'review', 'ship', 'learn']

/** What the header reads beside the plan's own row: what finished plans say about times, and when the rows were read. */
export type Times = Pick<CairnView, 'history' | 'readAt'>

/** What a finished-plans history says about a plan of this one's level; undefined with too few finished plans. */
export const historyFor = (row: CairnPlanRow, times: Times) => times.history?.[row.state.level ?? 'standard']

/** `45m–1h45m`: how long until the plan's pull request; undefined when there is nothing honest to say. */
export function prRange(row: CairnPlanRow, times: Times, nowMs: number): string | undefined {
  const range = planRange(row.state, historyFor(row, times), nowMs, row.maxParallel)
  return range === undefined ? undefined : rangeText(range)
}

const STAGE_DOING: Record<string, string> = { plan: 'planning', execute: 'building', verify: 'checking', review: 'in review', ship: 'shipping' }

/** `27m building`: the time in the current stage, which goes on counting from when the CLI gave it. */
export function stageTime(row: CairnPlanRow, times: Times, nowMs: number): string | undefined {
  const stage = row.state.stage ?? ''
  const ms = row.timing?.[stage]
  if (typeof ms !== 'number' || stage === 'closed') return undefined
  const since = row.state.paused || times.readAt === undefined ? 0 : Math.max(0, nowMs - times.readAt)
  return `${fmtDuration(ms + since, true)} ${STAGE_DOING[stage] ?? `in ${STAGE_LABEL[stage] ?? stage}`}`
}

/** After Build: " · fixing 3 findings", then " · 2 running" while agents work. */
export function lateTail(row: CairnPlanRow, running: number): string {
  if (!LATE_STAGES.includes(row.state.stage ?? '')) return ''
  const step = row.stepText
  return `${step !== undefined ? ` · ${step}` : ''}${running > 0 ? ` · ${running} running` : ''}`
}

/**
 * The hands-off lines under the plan title: "Hands-off · <step>" once the PRD is approved and the plan is not closed
 * (a PRD edited since waits on the person, so it is not hands-off), and the pull request as the CLI recorded it:
 * "PR ready: <url>", or "PR draft · 2 not done: <url>" (the count is the recorded not-done entries; "PR draft: <url>" when none).
 */
export function handsOffLines(row: CairnPlanRow): string[] {
  const s = row.state
  const lines: string[] = []
  const isFixing = s.track === 'fix' && s.stage !== 'discover' && s.stage !== 'repro'
  if (s.stage !== 'closed' && row.ready?.kind !== 'prd' && (Boolean(s.approvals?.prd) || isFixing)) {
    lines.push(row.stepText !== undefined && row.stepText !== '' ? `Hands-off · ${row.stepText}` : 'Hands-off')
  }
  const pr = s.pullRequest
  if (pr !== undefined && pr !== null && typeof pr.url === 'string') {
    const n = typeof pr.notDone === 'number' ? pr.notDone : Array.isArray(s.notDone) ? s.notDone.length : 0
    lines.push(pr.draft === true ? `PR draft${n > 0 ? ` · ${n} not done` : ''}: ${pr.url}` : `PR ready: ${pr.url}`)
  }
  return lines
}

/** How many rows those lines take: inline they share one. */
export const handsOffRows = (row: CairnPlanRow, isInline: boolean) => (isInline ? Math.min(1, handsOffLines(row).length) : handsOffLines(row).length)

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

/** In Build: " · wrapping up phase", the CLI's step for the stage, after the phase text. */
function buildStep(row: CairnPlanRow): string {
  return row.state.stage === 'execute' && row.stepText !== undefined && row.stepText !== '' ? ` · ${row.stepText}` : ''
}

export const list = <T,>(x: unknown): T[] => (Array.isArray(x) ? (x.filter(v => v !== null && typeof v === 'object') as T[]) : [])
export const phasesOf = (s: CairnPlanState) => list<Phase>(s.phases)
export const tasksOf = (s: CairnPlanState) => phasesOf(s).flatMap(p => list<Task>(p.tasks))
/** The index of the phase being built: the first not done; -1 once every phase is done. */
export const phaseAt = (s: CairnPlanState) => phasesOf(s).findIndex(p => p.status !== 'done')
export const stageOf = (s: CairnPlanState, pr?: string) => `${STAGE_LABEL[s.stage ?? ''] ?? String(s.stage ?? '?')}${pr === undefined ? '' : ` · ${pr}`}`
/** How the plan's pull request stands, as the CLI worded it; undefined before there is one. */
export const prText = (r: CairnPlanRow): string | undefined => r.prLabel ?? (r.prOpen === true ? 'PR open' : undefined)
export const isActive = (r: CairnPlanRow) => r.state.stage !== 'closed'
/** True while the plan's agent has put a question to the person that only its own session can take. */
export const isAsking = (r: CairnPlanRow) => r.state.step?.name === 'asking' && r.state.step.stage === r.state.stage
/** The plans other than `here` that want the person: a document waits on approval, or the plan asks in its own session. */
export const waitingOn = (plans: CairnPlanRow[], here: string | undefined) =>
  plans.filter(r => r.state.slug !== here && (r.ready !== undefined || (isActive(r) && isAsking(r))))

/** `cairn · Build 9/19 tasks · 1 fixing · PR in ~45m–1h45m`; away from a plan, how many are active. */
export async function statusLine($: EngineInterface, v: CairnView): Promise<string | undefined> {
  const row = v.plans.find(r => r.state.slug === v.here)
  const active = v.plans.filter(isActive).length
  const waiting = waitingOn(v.plans, v.here).length
  const waits = waiting === 0 ? '' : ` · ${waiting} plan${waiting === 1 ? ' waits' : 's wait'} on you`
  if (row === undefined) return active > 0 ? `${active} active plan${active === 1 ? '' : 's'}${waits}` : undefined
  const tasks = tasksOf(row.state)
  const working = (await readAgents($)).filter(c => c.status === 'working').length
  const late = LATE_STAGES.includes(row.state.stage ?? '')
  const range = prRange(row, v, await $.clock.now())
  const left = row.state.paused ? 'paused' : range !== undefined && `PR in ~${range}`
  const steps = taskSteps(tasks)
  const parts = late ? [`${stageOf(row.state, prText(row))}${lateTail(row, working)}`, left] : [
    tasks.length > 0 ? `${stageOf(row.state, prText(row))} ${tasks.filter(x => x.status === 'done').length}/${tasks.length} tasks` : stageOf(row.state, prText(row)),
    steps,
    // The running tasks say it better than a count of agents.
    steps === '' && working > 0 && `${working} running`,
    left,
  ]
  return ['cairn', ...parts.filter(Boolean)].join(' · ') + waits
}

/**
 * The plan's title, stage and level over its progress bar and its times, in one Box so a gap never splits them. Inline
 * has no row for the times: the bar's label ends with the time to the pull request.
 */
export function planHeader(ui: Ui, row: CairnPlanRow, accent: string, bodyColumns: number, nowMs: number, times: Times, running = 0, isInline = false) {
  const { Box, Text } = ui
  const s = row.state
  const tasks = tasksOf(s)
  const late = LATE_STAGES.includes(s.stage ?? '')
  const where = late ? lateTail(row, running) : buildStep(row)
  const done = tasks.filter(x => x.status === 'done').length
  const rest = row.ready?.kind !== undefined ? 'Waiting on you' : row.next?.text
  const range = prRange(row, times, nowMs)
  const isBuild = s.stage === 'execute'
  // A control character in any text makes the engine refuse the whole pane, so what plans wrote is cleaned here.
  const label = clean([
    tasks.length > 0 && (isBuild ? `${done} of ${tasks.length} tasks merged` : `${done}/${tasks.length} tasks`),
    (!isBuild || tasks.length === 0) && rest,
    isInline && range !== undefined && `PR in ~${range}`,
  ].filter(Boolean).join(' · '))
  const time = isInline ? '' : [stageTime(row, times, nowMs), range !== undefined && `PR in roughly ${range}`].filter(Boolean).join(' · ')
  const bar = Math.min(20, Math.max(6, bodyColumns - 2 - label.length - 1))
  const filled = tasks.length === 0 ? 0 : Math.round((done / tasks.length) * bar)
  return (
    <Box key="header" flexDirection="column">
      <Text key="head" bold color={accent} wrap="truncate-end">{clean(`${row.epic === undefined || row.epic === '' ? '' : `${row.epic} `}${s.title ?? s.slug} · ${stageOf(s, prText(row))}${where}${row.levelLabel ? ` · ${row.levelLabel}` : ''}`)}</Text>
      {isInline
        ? handsOffLines(row).length > 0 && <Text key="handsoff" color={accent} wrap="truncate-end">{clean(handsOffLines(row).join(' · '))}</Text>
        : handsOffLines(row).map((l, i) => <Text key={`handsoff:${i}`} color={accent} wrap="truncate-end">{clean(l)}</Text>)}
      {!!s.paused && <Text key="paused" color="yellow">{`Paused since ${(s.paused?.at ?? '?').slice(0, 10)}`}</Text>}
      {tasks.length > 0 ? <Text key="bar" color={accent} wrap="truncate-end">{`${'█'.repeat(filled)}${'░'.repeat(bar - filled)} ${label}`}</Text> : label !== '' && <Text key="bar" dimColor color={accent} wrap="truncate-end">{label}</Text>}
      {time !== '' && <Text key="time" dimColor wrap="truncate-end">{time}</Text>}
    </Box>
  )
}

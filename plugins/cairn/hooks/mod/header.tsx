// The plan header the pane draws over Now (FR-09) with how far it is from its pull request, the status line `$.ui.status` shows (FR-11),
// and the plan-reading helpers the other pane modules share.
import type { Elements, EngineInterface, RenderSurface } from 'claude-code'
import type { CairnPlanRow, CairnView } from '../../types/index.d.ts'
import { readAgents } from './activity.ts'
import { buildStep, handsOffLines, LATE_STAGES, lateTail, prRange, prText, stageOf, stageTime, taskSteps, tasksOf, waitingOn, isActive } from './plan-text.ts'
import { clean } from './util.ts'

// The words a plan's row says live in plan-text.ts, which the CLI's web view shares; the pane modules keep importing them from here.
export {
  buildStep, handsOffLines, historyFor, isActive, isAsking, lateTail, list, phaseAt, phasesOf, prRange, prText,
  STAGE_LABEL, stageOf, stageTime, taskSteps, tasksOf, waitingOn,
} from './plan-text.ts'
export type { Phase, Task, Times } from './plan-text.ts'

/** The element table a render hook resolved, as the pane modules draw with it. */
export type Ui = Elements[RenderSurface]

/** One color per stage: the header, progress bar and borders of working cards use it. */
export const STAGE_COLOR: Record<string, string> = {
  discover: 'cyan', repro: 'red', prd: 'magenta', plan: 'blue', execute: 'yellowBright', verify: 'greenBright',
  review: 'magentaBright', ship: 'cyanBright', learn: 'blueBright', closed: 'gray',
}

/** How many rows the hands-off lines take: inline they share one. */
export const handsOffRows = (row: CairnPlanRow, isInline: boolean) => (isInline ? Math.min(1, handsOffLines(row).length) : handsOffLines(row).length)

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
export function planHeader(ui: Ui, row: CairnPlanRow, accent: string, bodyColumns: number, nowMs: number, times: Pick<CairnView, 'history' | 'readAt'>, running = 0, isInline = false) {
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

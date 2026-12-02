// Lanes: one row per plan of the milestone run a session drives, in the order the run moves them. A plan built
// from Linear leads its row with its ticket key.
import type { EngineInterface } from 'claude-code'
import type { CairnLane, CairnLaneSession, CairnMilestoneRun, CairnPlanRow } from '../../types/index.d.ts'
import { openDoc } from './doc.tsx'
import { stageOf, tasksOf, type Ui } from './header.tsx'
import { act, cells, clean } from './util.ts'
import { cairn } from './cli.ts'

export type LaneLine = {
  slug: string
  key?: string
  /** The plan's title. */
  name: string
  /** Where it stands, in words. */
  text: string
  color?: string
  mark: '▸' | '✓'
  /** Each ticket of a plan with more than one, with how far its tasks are: ◉ built, ◐ started, · not yet. */
  tickets?: string
  /** The plan's own document to open on a press. */
  doc?: { file: string; title: string }
  /** Docked only: one line per agent working in the plan's background session. */
  agents?: string[]
  /** Docked only: the command that brings the plan's session terminal to the front in Orca. */
  orca?: string[]
}

/** A session quiet this long, with no tool call waiting on its result, reads as quiet. */
const QUIET_SEC = 300
const AGENTS_SHOWN = 3

/** `4s`, `7m`, `2h`. */
export function age(sec: number): string {
  return sec < 60 ? `${Math.round(sec)}s` : sec < 3600 ? `${Math.floor(sec / 60)}m` : `${Math.floor(sec / 3600)}h`
}

/** What a running plan's session says on its lane, and in which colour; undefined with no session. */
export function sessionText(se: CairnLaneSession | undefined): { text: string; color?: string } | undefined {
  if (se === undefined) return undefined
  if (!se.alive) return { text: 'session ended · runs again next', color: 'yellow' }
  const sec = se.lastSeenSec
  if (sec !== undefined && sec > QUIET_SEC && !se.isBusy) return { text: `quiet ${age(sec)}`, color: 'gray' }
  const doing = se.activity === undefined ? '' : clean(se.activity)
  return { text: [doing, sec === undefined ? '' : age(sec)].filter(Boolean).join(' · ') }
}

/** One line per agent still working in the session, at most three, then a count. */
export function agentLines(se: CairnLaneSession | undefined): string[] | undefined {
  const working = (se?.alive === true ? se.agents : []).filter(a => !a.finished)
  if (working.length === 0) return undefined
  const shown = working.slice(0, AGENTS_SHOWN).map(a => `● ${clean(a.description)}${a.activity === undefined ? '' : ` · ${clean(a.activity)}`}`)
  return working.length > AGENTS_SHOWN ? [...shown, `+${working.length - AGENTS_SHOWN} more agents`] : shown
}

const planDir = (r: CairnPlanRow) => r.dir ?? `${r.worktree}/docs/cairn/plans/${r.state.slug}`

/** The key a plan row is known by in Linear: its epic, else its one ticket. */
export function keyOfRow(r: CairnPlanRow): string | undefined {
  if (r.epic !== undefined && clean(r.epic) !== '') return clean(r.epic)
  const keys = [...new Set(Object.values(r.taskIssues ?? {}).flat())]
  return keys.length === 1 && keys[0] !== undefined ? clean(keys[0]) : undefined
}

/** `SAV-101 ◉ SAV-102 ◐`: each ticket and how far the tasks that build it are; undefined with fewer than two. */
export function ticketMarks(r: CairnPlanRow | undefined, issues: readonly string[]): string | undefined {
  if (issues.length < 2) return undefined
  const tasks = r === undefined ? [] : tasksOf(r.state)
  return issues.map(key => {
    const mine = tasks.filter(t => (r?.taskIssues?.[t.name ?? t.id ?? ''] ?? []).includes(key))
    const mark = mine.length > 0 && mine.every(t => t.status === 'done') ? '◉' : mine.some(t => t.status === 'done' || t.status === 'in_progress') ? '◐' : '·'
    return `${clean(key)} ${mark}`
  }).join('  ')
}

/** Stage and task count: `Build 3/5`. */
function taskCount(r: CairnPlanRow): string {
  const tasks = tasksOf(r.state)
  const done = tasks.filter(t => t.status === 'done').length
  return tasks.length > 0 ? `${stageOf(r.state, r.prOpen)} ${done}/${tasks.length}` : stageOf(r.state, r.prOpen)
}

/** Stage, task count and the step it is on: `Build 3/5 · fixing 2`. */
export function progress(r: CairnPlanRow): string {
  const head = taskCount(r)
  const step = r.stepText === undefined ? '' : clean(r.stepText)
  return step === '' ? head : `${head} · ${step}`
}

const prNumber = (url: string | undefined) => (url === undefined ? undefined : /\/pull\/(\d+)/.exec(url)?.[1])

function docOf(r: CairnPlanRow | undefined, title: string): LaneLine['doc'] {
  return r?.worktree === undefined ? undefined : { file: `${planDir(r)}/plan.md`, title: `Plan: ${title}` }
}

/** The run's plans as lines, in the order the run moves them, each joined to its plan row when it has one. */
export function runLanes(run: CairnMilestoneRun, rows: readonly CairnPlanRow[]): LaneLine[] {
  return run.lanes.map((l: CairnLane): LaneLine => {
    const r = rows.find(x => x.state.slug === l.slug)
    const key = l.key === undefined || clean(l.key) === '' ? undefined : clean(l.key)
    const base = { slug: l.slug, ...(key === undefined ? {} : { key }), name: clean(l.title), mark: '▸' as const }
    const tickets = ticketMarks(r, l.issues)
    const doc = docOf(r, clean(l.title))
    const extra = { ...(tickets === undefined ? {} : { tickets }), ...(doc === undefined ? {} : { doc }) }
    switch (l.where) {
      case 'landed': {
        const n = prNumber(l.url)
        return { ...base, mark: '✓', text: n === undefined ? 'landed' : `landed #${n}`, color: 'green' }
      }
      case 'held':
        return { ...base, ...extra, text: `held: ${clean(l.why ?? '')}`, color: 'red' }
      case 'toLand':
        return { ...base, ...extra, text: 'ready to land', color: 'green' }
      case 'running': {
        if (r !== undefined && r.needsUser === true) return { ...base, ...extra, text: `${progress(r)} · needs you`, color: 'yellow' }
        const live = sessionText(l.session)
        const agents = agentLines(l.session)
        // With its session read, the lane says what the session does rather than the step it last recorded.
        const head = r === undefined ? stageOf({ slug: l.slug, stage: l.stage }) : live === undefined ? progress(r) : taskCount(r)
        const inOrca = l.session?.host === 'orca' && l.session.alive
        return {
          ...base, ...extra,
          text: live === undefined || live.text === '' ? head : `${head} · ${live.text}`,
          ...(live?.color === undefined ? {} : { color: live.color }),
          ...(agents === undefined ? {} : { agents }),
          ...(inOrca ? { orca: ['milestone', 'open', l.slug, '--run', run.slug] } : {}),
        }
      }
      case 'waiting':
        return { ...base, text: `waits on ${(l.on ?? []).map(clean).join(', ')}`, color: 'gray' }
      default:
        return { ...base, text: 'can start', color: 'gray' }
    }
  })
}

/** One lane as the text of its row: `▸ SAV-100 Checkout  Build 3/5`. */
export const laneText = (l: LaneLine) => `${l.mark} ${l.key === undefined ? '' : `${l.key} `}${clean(l.name)}  ${l.text}`

/** The run's head line: its milestone and how many plans have landed. */
export function runHead(run: CairnMilestoneRun): string {
  const landed = run.lanes.filter(l => l.where === 'landed').length
  const cost = run.costUsd === undefined || run.costUsd <= 0 ? '' : ` · $${run.costUsd.toFixed(2)}${run.budgetTotalUsd === undefined ? '' : ` of $${Math.round(run.budgetTotalUsd)}`}`
  const orca = run.lanes.some(l => l.where === 'running' && l.session?.host === 'orca') ? ' · in Orca' : ''
  return `${clean(run.milestone)} · ${landed}/${run.lanes.length} landed${cost}${orca}${run.approved ? '' : ' · brief not approved'}`
}

/**
 * The lanes as rows. Inline, one row each within `room`, the rest counted on a last row. Docked, each lane is a
 * full-width button that opens its plan, with its tickets under it when it builds more than one.
 */
export function laneRows($: EngineInterface, ui: Ui, lanes: readonly LaneLine[], isInline: boolean, room: number, columns: number) {
  const { Box, Button, Text } = ui
  if (isInline) {
    const fits = lanes.length <= room ? lanes : lanes.slice(0, Math.max(0, room - 1))
    const rest = lanes.length - fits.length
    return [
      ...fits.map(l => <Text key={`lane:${l.slug}`} {...(l.color === undefined ? {} : { color: l.color })} wrap="truncate-end">{laneText(l)}</Text>),
      ...(rest > 0 ? [<Text key="lanes:more" dimColor wrap="truncate-end">{`+${rest} more`}</Text>] : []),
    ]
  }
  // A plain button holds only text, so each line of a lane is its own press on the same plan.
  return lanes.flatMap(l => {
    const doc = l.doc
    const press = doc === undefined ? undefined : () => act($, () => openDoc($, 'cairn', { file: doc.file, title: doc.title, kind: 'plan' }))
    const lines: { key: string; text: string; color?: string; isDim?: boolean }[] = [
      { key: `lane:${l.slug}`, text: laneText(l), ...(l.color === undefined ? {} : { color: l.color }) },
      ...(l.tickets === undefined ? [] : [{ key: `lane:${l.slug}:tickets`, text: `   ${l.tickets}`, isDim: true }]),
      ...(l.agents ?? []).map((a, i) => ({ key: `lane:${l.slug}:agent:${i}`, text: `   ${a}`, isDim: true })),
    ]
    const orca = l.orca
    const show = orca === undefined ? undefined : () => act($, async () => { await cairn($, orca) })
    return [
      ...lines.map(x => {
        // Padded to the pane's width: a press lands only where the button's own text is drawn.
        const padded = `${x.text}${' '.repeat(Math.max(0, columns - cells(x.text)))}`
        const text = <Text {...(x.color === undefined ? {} : { color: x.color })} dimColor={x.isDim === true} wrap="truncate-end">{padded}</Text>
        return press === undefined ? <Box key={x.key}>{text}</Box> : <Button key={x.key} plain onPress={press}>{text}</Button>
      }),
      ...(show === undefined ? [] : [<Button key={`lane:${l.slug}:orca`} plain onPress={show}><Text color="cyan" wrap="truncate-end">{'   open in Orca'}</Text></Button>]),
    ]
  })
}

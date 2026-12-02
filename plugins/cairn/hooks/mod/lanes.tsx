// Lanes: one row per plan of the milestone run a session drives, in the order the run moves them. A plan built
// from Linear leads its row with its ticket key.
import type { EngineInterface } from 'claude-code'
import type { CairnLane, CairnMilestoneRun, CairnPlanRow } from '../../types/index.d.ts'
import { openDoc } from './doc.tsx'
import { stageOf, tasksOf, type Ui } from './header.tsx'
import { act, cells, clean } from './util.ts'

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

/** Stage, task count and the step it is on: `Build 3/5 · fixing 2`. */
export function progress(r: CairnPlanRow): string {
  const tasks = tasksOf(r.state)
  const done = tasks.filter(t => t.status === 'done').length
  const head = tasks.length > 0 ? `${stageOf(r.state, r.prOpen)} ${done}/${tasks.length}` : stageOf(r.state, r.prOpen)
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
      case 'running':
        if (r !== undefined && r.needsUser === true) return { ...base, ...extra, text: `${progress(r)} · needs you`, color: 'yellow' }
        return { ...base, ...extra, text: r === undefined ? stageOf({ slug: l.slug, stage: l.stage }) : progress(r) }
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
  return `${clean(run.milestone)} · ${landed}/${run.lanes.length} landed${run.approved ? '' : ' · brief not approved'}`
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
    ]
    return lines.map(x => {
      // Padded to the pane's width: a press lands only where the button's own text is drawn.
      const padded = `${x.text}${' '.repeat(Math.max(0, columns - cells(x.text)))}`
      const text = <Text {...(x.color === undefined ? {} : { color: x.color })} dimColor={x.isDim === true} wrap="truncate-end">{padded}</Text>
      return press === undefined ? <Box key={x.key}>{text}</Box> : <Button key={x.key} plain onPress={press}>{text}</Button>
    })
  })
}

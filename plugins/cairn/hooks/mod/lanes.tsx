// Lanes: the plans of a milestone run and what each wants (the person first, then building, free to start, waiting on
// another plan, landed). Docked, the Plans tab draws them as cards and lines (plans.tsx) and a press shows one in full
// (lane.tsx); inline, they are one line each here, in the same order. A plan built from Linear leads with its key.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'
import type { CairnLane, CairnLaneSession, CairnMilestoneRun, CairnPlanRow } from '../../types/index.d.ts'
import { list, prText, stageOf, tasksOf, type Task, type Ui } from './header.tsx'
import { cells, clean, fit } from './util.ts'

/** The plan the Plans tab shows in full in place of the list; null shows the list. Docked only. */
const focusLane = atom({ plugin: 'cairn', key: 'focusLane' } as const, null as string | null)

/** The plan shown in full, by slug; null while the list shows. (The engine follows an atom only in the file that declares it.) */
export async function readFocus($: EngineInterface): Promise<string | null> {
  return read($, focusLane)
}

/** Shows that plan in full, or the list again for null. */
export async function setFocus($: EngineInterface, slug: string | null): Promise<void> {
  if ((await read($, focusLane)) !== slug) await update($, focusLane, () => slug)
}

/** Where a lane sits in the docked list, in the order the groups are drawn. */
export type LaneGroup = 'you' | 'building' | 'start' | 'waiting' | 'landed'
const GROUPS: LaneGroup[] = ['you', 'building', 'start', 'waiting', 'landed']

export type LaneLine = {
  slug: string
  key?: string
  /** The plan's title. */
  name: string
  /** Where it stands, in a few words, after the title. */
  text: string
  /** The one line inline shows when it says more than `text`. */
  brief?: string
  color?: string
  mark: '▸' | '✓'
  group: LaneGroup
  /** Waiting: the keys (else titles) of what it waits on. */
  waitsOn?: string
  /** Docked only: what more a held plan has to say. */
  details?: { text: string; color?: string }[]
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

/** The agents still working in a live session. */
export const workingAgents = (se: CairnLaneSession | undefined) => (se?.alive === true ? se.agents : []).filter(a => !a.finished)

/** One line per working agent, `● Build card form (sonnet) · Edit card.ts`; at most `most`, then a count. */
export function agentLines(se: CairnLaneSession | undefined, most = AGENTS_SHOWN, withModel = false): string[] | undefined {
  const working = workingAgents(se)
  if (working.length === 0) return undefined
  const shown = working.slice(0, most).map(a =>
    `● ${clean(a.description)}${withModel && a.model !== undefined ? ` (${clean(a.model)})` : ''}${a.activity === undefined ? '' : ` · ${clean(a.activity)}`}`)
  return working.length > most ? [...shown, `+${working.length - most} more agents`] : shown
}

/** The key a plan row is known by in Linear: its epic, else its one ticket. */
export function keyOfRow(r: CairnPlanRow): string | undefined {
  if (r.epic !== undefined && clean(r.epic) !== '') return clean(r.epic)
  const keys = [...new Set(Object.values(r.taskIssues ?? {}).flat())]
  return keys.length === 1 && keys[0] !== undefined ? clean(keys[0]) : undefined
}

/** The tasks of a plan that build one ticket. */
export const tasksFor = (r: CairnPlanRow | undefined, key: string): Task[] =>
  r === undefined ? [] : tasksOf(r.state).filter(t => (r.taskIssues?.[t.name ?? t.id ?? ''] ?? []).includes(key))

/** Where a running task is, in a word or two: `build`, `review`, `fixing r2`, `merging`, `blocked`. */
export function substepText(t: Task): string {
  switch (t.substep) {
    case 'reviewing': return 'review'
    case 'fixing': return typeof t.fixRound === 'number' && t.fixRound > 0 ? `fixing r${t.fixRound}` : 'fixing'
    case 'merging': return 'merging'
    case 'blocked': return 'blocked'
    default: return 'build'
  }
}

/** Stage and task count: `Build 3/5`. */
function taskCount(r: CairnPlanRow): string {
  const tasks = tasksOf(r.state)
  const done = tasks.filter(t => t.status === 'done').length
  return tasks.length > 0 ? `${stageOf(r.state, prText(r))} ${done}/${tasks.length}` : stageOf(r.state, prText(r))
}

/** Stage, task count and the step it is on: `Build 3/5 · fixing 2`. */
export function progress(r: CairnPlanRow): string {
  const head = taskCount(r)
  const step = r.stepText === undefined ? '' : clean(r.stepText)
  return step === '' ? head : `${head} · ${step}`
}

/** `$12.40`; empty with nothing spent. */
export const money = (usd: number | undefined) => (usd === undefined || usd <= 0 ? '' : `$${usd.toFixed(2)}`)

const prNumber = (url: string | undefined) => (url === undefined ? undefined : /\/pull\/(\d+)/.exec(url)?.[1])

/** What a plan of the run is called on a line: its Linear key, else its title; a name outside the run as given. */
export function laneLabel(run: CairnMilestoneRun, slug: string): string {
  const l = run.lanes.find(x => x.slug === slug)
  if (l === undefined) return clean(slug)
  return l.key !== undefined && clean(l.key) !== '' ? clean(l.key) : clean(l.title)
}

/** The not-done entries of a plan's pull request. */
export const notDoneOf = (r: CairnPlanRow | undefined) => list<{ what?: string; why?: string }>(r?.state.notDone)

/** A held plan: its short state, its line under the title, and the line inline shows. */
function heldText(l: CairnLane, r: CairnPlanRow | undefined): Pick<LaneLine, 'text' | 'brief' | 'details'> {
  const pr = r?.state.pullRequest
  if (pr?.draft === true) {
    const items = notDoneOf(r)
    const n = typeof pr.notDone === 'number' ? pr.notDone : items.length
    const first = items[0]?.what
    const count = n > 0 ? `${n} not done` : 'draft pull request'
    return {
      text: 'held · draft PR',
      brief: `held · draft PR · ${count}`,
      details: [{ text: first === undefined ? count : `${count} · first: ${clean(first)}` }],
    }
  }
  const why = clean(l.why ?? '')
  return { text: 'held', brief: why === '' ? 'held' : `held: ${why}`, ...(why === '' ? {} : { details: [{ text: why }] }) }
}

/** What a running plan's session does now, as one line: its first working agent, else the session itself. */
export function liveLine(se: CairnLaneSession | undefined): { text: string; color?: string } | undefined {
  const live = sessionText(se)
  const working = workingAgents(se)
  // A quiet or ended session says so even with agents listed: it is what needs seeing.
  if (live?.color !== undefined || working.length === 0) return live === undefined || live.text === '' ? undefined : { text: `↳ ${live.text}`, ...(live.color === undefined ? {} : { color: live.color }) }
  const first = agentLines(se, 1)?.[0] as string
  return { text: working.length > 1 ? `${first} · +${working.length - 1} agents` : first }
}

/** The run's plans as lines, in the order the run moves them, each joined to its plan row when it has one. */
export function runLanes(run: CairnMilestoneRun, rows: readonly CairnPlanRow[]): LaneLine[] {
  return run.lanes.map((l: CairnLane): LaneLine => {
    const r = rows.find(x => x.state.slug === l.slug)
    const key = l.key === undefined || clean(l.key) === '' ? undefined : clean(l.key)
    const base = { slug: l.slug, ...(key === undefined ? {} : { key }), name: clean(l.title), mark: '▸' as const }
    const spent = money(l.usd)
    switch (l.where) {
      case 'landed': {
        const n = prNumber(l.url)
        return { ...base, group: 'landed', mark: '✓', text: n === undefined ? 'landed' : `landed #${n}`, color: 'green' }
      }
      case 'held': {
        const said = heldText(l, r)
        return { ...base, group: 'you', color: 'red', ...said }
      }
      case 'toLand':
        return { ...base, group: 'building', text: ['ready to land', spent].filter(Boolean).join(' · '), color: 'green' }
      case 'running': {
        const head = r === undefined ? stageOf({ slug: l.slug, stage: l.stage }) : progress(r)
        // Inline has one line: the session's own words stand in for the step it last recorded.
        const said = sessionText(l.session)
        const brief = said === undefined || said.text === '' ? head : `${r === undefined ? head : taskCount(r)} · ${said.text}`
        if (r !== undefined && r.needsUser === true) {
          return { ...base, group: 'you', text: `${taskCount(r)} · needs you`, color: 'yellow' }
        }
        return {
          ...base, group: 'building', text: [head, spent].filter(Boolean).join(' · '), brief,
          ...(said?.color === undefined ? {} : { color: said.color }),
        }
      }
      case 'waiting': {
        const on = (l.on ?? []).map(x => laneLabel(run, x)).join(', ')
        return { ...base, group: 'waiting', waitsOn: on, text: '', brief: `waits on ${on}`, color: 'gray' }
      }
      default:
        return { ...base, group: 'start', text: 'can start', color: 'gray' }
    }
  })
}

/** The lanes in the order they are drawn: by group, and in the run's order within one. */
export function grouped(lanes: readonly LaneLine[]): LaneLine[] {
  return GROUPS.flatMap(g => lanes.filter(l => l.group === g))
}

/** One lane as the text of its row: `▸ SAV-100 Checkout  Build 3/5`; `brief` swaps in the inline words. */
export const laneText = (l: LaneLine, isBrief = false) => {
  const said = isBrief ? (l.brief ?? l.text) : l.text
  return `${l.mark} ${l.key === undefined ? '' : `${l.key} `}${clean(l.name)}${said === '' ? '' : `  ${said}`}`
}

/** A lane's first line within `columns`: a long title is cut so its state always shows. */
export function laneHead(l: LaneLine, columns: number): string {
  const lead = `${l.mark} ${l.key === undefined ? '' : `${l.key} `}`
  const said = l.text === '' ? '' : `  ${l.text}`
  const name = clean(l.name)
  const room = columns - cells(lead) - cells(said)
  return cells(lead + name + said) <= columns || room < 6 ? laneText(l) : `${lead}${fit(name, room).trimEnd()}${said}`
}

/** The run's head line: its milestone and how many plans have landed. */
export function runHead(run: CairnMilestoneRun): string {
  const landed = run.lanes.filter(l => l.where === 'landed').length
  const cost = run.costUsd === undefined || run.costUsd <= 0 ? '' : ` · $${run.costUsd.toFixed(2)}${run.budgetTotalUsd === undefined ? '' : ` of $${Math.round(run.budgetTotalUsd)}`}`
  const orca = run.lanes.some(l => l.where === 'running' && l.session?.host === 'orca') ? ' · in Orca' : ''
  return `${clean(run.milestone)} · ${landed}/${run.lanes.length} landed${cost}${orca}${run.approved ? '' : ' · brief not approved'}`
}

/** The lanes inline, one row each in group order within `room`, the rest counted on a last row. */
export function laneRows(ui: Ui, lanes: readonly LaneLine[], room: number) {
  const { Text } = ui
  const ordered = grouped(lanes)
  const fits = ordered.length <= room ? ordered : ordered.slice(0, Math.max(0, room - 1))
  const rest = ordered.length - fits.length
  return [
    ...fits.map(l => <Text key={`lane:${l.slug}`} {...(l.color === undefined ? {} : { color: l.color })} wrap="truncate-end">{laneText(l, true)}</Text>),
    ...(rest > 0 ? [<Text key="lanes:more" dimColor wrap="truncate-end">{`+${rest} more`}</Text>] : []),
  ]
}

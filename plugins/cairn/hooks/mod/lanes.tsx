// Lanes: the plans of the milestone run a session drives. Docked, they are grouped by what they want (the person
// first, then building, free to start, waiting on another plan, landed), two or three lines each, and a press shows
// that plan in full (lane.tsx). Inline, one line each in the same order. A plan built from Linear leads with its key.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'
import type { CairnLane, CairnLaneSession, CairnMilestoneRun, CairnPlanRow } from '../../types/index.d.ts'
import { list, prText, stageOf, tasksOf, type Task, type Ui } from './header.tsx'
import { act, cells, clean, fit, fmtDuration } from './util.ts'

/** The run's plan the pane shows in full in place of the lanes; null shows the lanes. Docked only. */
const focusLane = atom({ plugin: 'cairn', key: 'focusLane' } as const, null as string | null)

/** The plan shown in full, by slug; null while the lanes show. (The engine follows an atom only in the file that declares it.) */
export async function readFocus($: EngineInterface): Promise<string | null> {
  return read($, focusLane)
}

/** Shows that plan in full, or the lanes again for null. */
export async function setFocus($: EngineInterface, slug: string | null): Promise<void> {
  if ((await read($, focusLane)) !== slug) await update($, focusLane, () => slug)
}

/** Where a lane sits in the docked list, in the order the groups are drawn. */
export type LaneGroup = 'you' | 'building' | 'start' | 'waiting' | 'landed'
const GROUPS: LaneGroup[] = ['you', 'building', 'start', 'waiting', 'landed']
const GROUP_HEAD: Record<Exclude<LaneGroup, 'waiting' | 'landed'>, string> = { you: 'NEEDS YOU', building: 'BUILDING', start: 'CAN START' }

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
  /** Docked only: the lines under the title, such as each ticket's state and what the session does now. */
  details?: { text: string; color?: string }[]
}

/** A session quiet this long, with no tool call waiting on its result, reads as quiet. */
const QUIET_SEC = 300
const AGENTS_SHOWN = 3
/** Before the run has gone this long, a spend rate says little. */
const PACE_AFTER_MS = 10 * 60_000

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

/**
 * `101 ✓  102 fixing r2  103 ·`: each ticket and where its tasks are. Every task done is ✓, a running one says its
 * step, some done is ◐, none started is ·. A team prefix all the keys share is left off. Undefined with fewer than two.
 */
export function ticketStates(r: CairnPlanRow | undefined, issues: readonly string[]): string | undefined {
  if (issues.length < 2) return undefined
  const prefixes = new Set(issues.map(k => /^([A-Za-z]+-)\d/.exec(k)?.[1]))
  const short = (k: string) => (prefixes.size === 1 && [...prefixes][0] !== undefined ? k.slice((prefixes.values().next().value as string).length) : k)
  return issues.map(key => {
    const mine = tasksFor(r, key)
    const running = mine.find(t => t.status === 'in_progress')
    const word = mine.length > 0 && mine.every(t => t.status === 'done') ? '✓'
      : running !== undefined ? substepText(running)
        : mine.some(t => t.status === 'done') ? '◐' : '·'
    return `${clean(short(key))} ${word}`
  }).join('  ')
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
function liveLine(se: CairnLaneSession | undefined): { text: string; color?: string } | undefined {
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
    const tickets = ticketStates(r, l.issues)
    const ticketLine = tickets === undefined ? [] : [{ text: tickets }]
    const spent = money(l.usd)
    switch (l.where) {
      case 'landed': {
        const n = prNumber(l.url)
        return { ...base, group: 'landed', mark: '✓', text: n === undefined ? 'landed' : `landed #${n}`, color: 'green' }
      }
      case 'held': {
        const said = heldText(l, r)
        return { ...base, group: 'you', color: 'red', ...said, details: [...(said.details ?? []), ...ticketLine] }
      }
      case 'toLand':
        return { ...base, group: 'building', text: ['ready to land', spent].filter(Boolean).join(' · '), color: 'green', details: ticketLine }
      case 'running': {
        const head = r === undefined ? stageOf({ slug: l.slug, stage: l.stage }) : progress(r)
        const live = liveLine(l.session)
        const details = [...ticketLine, ...(live === undefined ? [] : [live])]
        // Inline has one line: the session's own words stand in for the step it last recorded.
        const said = sessionText(l.session)
        const brief = said === undefined || said.text === '' ? head : `${r === undefined ? head : taskCount(r)} · ${said.text}`
        if (r !== undefined && r.needsUser === true) {
          return { ...base, group: 'you', text: `${taskCount(r)} · needs you`, color: 'yellow', details }
        }
        return {
          ...base, group: 'building', text: [head, spent].filter(Boolean).join(' · '), brief, details,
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

/** The run's second line: how long it has run, its spend per hour, and how many plans are where. */
export function runPace(run: CairnMilestoneRun, lanes: readonly LaneLine[], nowMs: number): string {
  const parts: string[] = []
  const start = Date.parse(run.startedAt ?? '')
  if (!Number.isNaN(start) && nowMs > start) {
    const ms = nowMs - start
    parts.push(fmtDuration(ms, true))
    if (ms >= PACE_AFTER_MS && run.costUsd !== undefined && run.costUsd > 0) parts.push(`~$${Math.round(run.costUsd / (ms / 3_600_000))}/h`)
  }
  const n = (g: LaneGroup) => lanes.filter(l => l.group === g).length
  const counts: [number, string][] = [[n('you'), 'need you'], [n('building'), 'building'], [n('start'), 'can start'], [n('waiting'), 'waiting']]
  for (const [k, words] of counts) if (k > 0) parts.push(`${k} ${k === 1 && words === 'need you' ? 'needs you' : words}`)
  return parts.join(' · ')
}

/**
 * The lanes as rows. Inline, one row each in group order within `room`, the rest counted on a last row. Docked, the
 * groups under their heads, each lane a full-width press that shows the plan in full, with its lines under it;
 * the landed plans share one line at the end.
 */
export function laneRows($: EngineInterface, ui: Ui, lanes: readonly LaneLine[], isInline: boolean, room: number, columns: number) {
  const { Box, Button, Text } = ui
  const ordered = grouped(lanes)
  if (isInline) {
    const fits = ordered.length <= room ? ordered : ordered.slice(0, Math.max(0, room - 1))
    const rest = ordered.length - fits.length
    return [
      ...fits.map(l => <Text key={`lane:${l.slug}`} {...(l.color === undefined ? {} : { color: l.color })} wrap="truncate-end">{laneText(l, true)}</Text>),
      ...(rest > 0 ? [<Text key="lanes:more" dimColor wrap="truncate-end">{`+${rest} more`}</Text>] : []),
    ]
  }
  // Padded to the pane's width: a press lands only where the button's own text is drawn.
  const pad = (text: string) => `${text}${' '.repeat(Math.max(0, columns - cells(text)))}`
  const laneButtons = (l: LaneLine) => {
    const press = () => act($, () => setFocus($, l.slug))
    // A plain button holds only text, so each line of a lane is its own press on the same plan.
    const lines = [
      { key: `lane:${l.slug}`, text: laneHead(l, columns), color: l.color, isDim: false },
      ...(l.details ?? []).map((d, i) => ({ key: `lane:${l.slug}:${i}`, text: `  ${d.text}`, color: d.color, isDim: d.color === undefined })),
    ]
    return lines.map(x => (
      <Button key={x.key} plain onPress={press}>
        <Text {...(x.color === undefined ? {} : { color: x.color })} dimColor={x.isDim} wrap="truncate-end">{pad(x.text)}</Text>
      </Button>
    ))
  }
  const head = (key: string, text: string) => <Text key={`group:${key}`} bold dimColor wrap="truncate-end">{text}</Text>
  const blocks = [
    ...(['you', 'building', 'start'] as const).flatMap(g => {
      const mine = ordered.filter(l => l.group === g)
      return mine.length === 0 ? [] : [<Box key={`group:${g}:box`} flexDirection="column">{head(g, GROUP_HEAD[g])}{mine.flatMap(laneButtons)}</Box>]
    }),
    // One block per plan waited on, so what holds the most plans back shows as one head over all of them.
    ...[...new Set(ordered.filter(l => l.group === 'waiting').map(l => l.waitsOn ?? ''))].map(on => (
      <Box key={`group:waiting:${on}:box`} flexDirection="column">
        {head(`waiting:${on}`, on === '' ? 'WAITING' : `WAITING ON ${on}`)}
        {ordered.filter(l => l.group === 'waiting' && (l.waitsOn ?? '') === on).flatMap(laneButtons)}
      </Box>
    )),
  ]
  const landed = ordered.filter(l => l.group === 'landed')
  const landedLine = landed.length === 0 ? [] : [
    <Text key="group:landed" color="green" wrap="truncate-end">{`✓ landed  ${landed.map(l => `${l.key ?? l.name}${l.text.startsWith('landed #') ? ` #${l.text.slice(8)}` : ''}`).join(' · ')}`}</Text>,
  ]
  return [...blocks, ...landedLine]
}

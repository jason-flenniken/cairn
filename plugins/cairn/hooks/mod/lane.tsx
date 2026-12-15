// One plan shown in full, in place of the Plans tab's list, after a press on it (docked only): its
// header, why it is held and what is not done, every task and where it is, its session and agents, and what waits on it.
import type { EngineInterface } from 'claude-code'
import type { CairnLane, CairnMilestoneRun, CairnPlanRow, CairnReady } from '../../types/index.d.ts'
import { cairn } from './cli.ts'
import { openDoc } from './doc.tsx'
import { planHeader, STAGE_COLOR, tasksOf, type Task, type Times, type Ui } from './header.tsx'
import { agentLines, age, laneLabel, money, notDoneOf, sessionText, setFocus, substepText } from './lanes.tsx'
import { act, clean } from './util.ts'

const planDir = (r: CairnPlanRow) => r.dir ?? `${r.worktree}/docs/cairn/plans/${r.state.slug}`

/** A task's line: its mark, name, tickets, and where it is or what it waits on. */
function taskLine(t: Task, r: CairnPlanRow, byId: Map<string, Task>): { text: string; color?: string } {
  const name = t.name ?? t.id ?? '?'
  const keys = (r.taskIssues?.[name] ?? []).map(clean).join(' ')
  const waits = (Array.isArray(t.blockedBy) ? t.blockedBy : []).filter(b => byId.get(b as string)?.status !== 'done')
  const mark = t.status === 'done' ? '✓' : t.status === 'in_progress' ? '◐' : '·'
  const where = t.status === 'in_progress' ? substepText(t) : t.status === 'pending' && waits.length > 0 ? 'waits' : ''
  const text = `${mark} ${clean(name)}${[keys, where].some(Boolean) ? `  ${[keys, where].filter(Boolean).join(' · ')}` : ''}`
  return t.substep === 'blocked' && t.status === 'in_progress' ? { text, color: 'red' } : t.status === 'done' ? { text, color: 'gray' } : { text }
}

/** The session's line: which launch, whether it runs, when it last did something, and what it cost. */
function sessionLine(l: CairnLane): string | undefined {
  const se = l.session
  if (se === undefined) return undefined
  const seen = se.lastSeenSec === undefined ? '' : `last call ${age(se.lastSeenSec)} ago`
  return [`attempt ${se.attempt}`, se.alive ? 'running' : 'ended', seen, money(l.usd)].filter(Boolean).join(' · ')
}

/** The stages whose plan has a plan.md to open. */
const hasPlanFile = (r: CairnPlanRow) => !['discover', 'repro', 'prd'].includes(r.state.stage ?? '')

/**
 * The plan as its own view: buttons, header, held reason, not done, tasks, session, what it waits on and blocks. A plan
 * in no run has no `run`; `onResume` is given when this session can ask for it back. Nothing here approves: that is
 * for the plan's own session.
 */
export function laneDetail($: EngineInterface, ui: Ui, run: CairnMilestoneRun | undefined, l: CairnLane, r: CairnPlanRow | undefined, bodyColumns: number, nowMs: number, times: Times, onResume?: () => void) {
  const { Box, Button, Text } = ui
  const title = clean(l.title)
  const isOrca = l.where === 'running' && l.session?.host === 'orca' && l.session.alive
  const buttons = (
    <Box key="lane:buttons" flexDirection="row" gap={1}>
      <Button key="lane:back" label="Back" onPress={() => act($, () => setFocus($, null))} />
      {r?.ready !== undefined && <Button key="lane:ready" label="Open PRD" onPress={() => act($, () => openDoc($, 'cairn', { file: (r.ready as CairnReady).file, title: `PRD: ${title}`, kind: 'prd' }))} />}
      {r?.worktree !== undefined && hasPlanFile(r) && (
        <Button key="lane:plan" label="Open plan" onPress={() => act($, () => openDoc($, 'cairn', { file: `${planDir(r)}/plan.md`, title: `Plan: ${title}`, kind: 'plan' }))} />
      )}
      {onResume !== undefined && <Button key={`resume:${l.slug}`} label="Resume" onPress={onResume} />}
      {isOrca && run !== undefined && <Button key="lane:orca" label="Open in Orca" onPress={() => act($, async () => { await cairn($, ['milestone', 'open', l.slug, '--run', run.slug]) })} />}
    </Box>
  )
  const accent = STAGE_COLOR[r?.state.stage ?? ''] ?? 'cyan'
  const header = r !== undefined
    ? planHeader(ui, r, accent, bodyColumns, nowMs, times)
    : <Text key="header" bold wrap="truncate-end">{`${l.key === undefined ? '' : `${clean(l.key)} `}${title}`}</Text>
  const section = (key: string, head: string, lines: { text: string; color?: string }[], wrap: 'wrap' | 'truncate-end' = 'truncate-end') =>
    lines.length === 0 ? false : (
      <Box key={`lane:${key}`} flexDirection="column">
        <Text key="head" bold dimColor>{head}</Text>
        {lines.map((x, i) => <Text key={`${key}:${i}`} {...(x.color === undefined ? {} : { color: x.color })} wrap={wrap}>{x.text}</Text>)}
      </Box>
    )

  // A draft pull request is said by the header's PR line and the not-done list; any other hold says why here.
  const isDraft = r?.state.pullRequest?.draft === true
  const held = l.where === 'held' && !isDraft && l.why !== undefined && clean(l.why) !== '' ? [{ text: clean(l.why), color: 'red' }] : []
  const notDone = notDoneOf(r).map(x => ({ text: `✗ ${clean(x.what ?? '?')}${x.why === undefined || clean(x.why) === '' ? '' : ` · ${clean(x.why)}`}` }))
  const tasks = r === undefined ? [] : tasksOf(r.state)
  const byId = new Map(tasks.filter(x => typeof x.id === 'string').map(x => [x.id as string, x]))
  const said = sessionText(l.session)
  const session = [
    ...(sessionLine(l) === undefined ? [] : [{ text: sessionLine(l) as string }]),
    ...(said === undefined || said.text === '' ? [] : [{ text: `↳ ${said.text}`, ...(said.color === undefined ? {} : { color: said.color }) }]),
    ...(agentLines(l.session, 8, true) ?? []).map(text => ({ text })),
  ]
  const labelOf = (slug: string) => (run === undefined ? clean(slug) : laneLabel(run, slug))
  const waitsOn = (l.where === 'waiting' ? l.on ?? [] : []).map(labelOf)
  const blocks = (l.blocks ?? []).map(labelOf)

  return [
    buttons,
    header,
    section('held', 'WHY HELD', held, 'wrap'),
    section('notdone', `NOT DONE (${notDone.length})`, notDone, 'wrap'),
    section('tasks', 'TASKS', tasks.map(t => taskLine(t, r as CairnPlanRow, byId))),
    section('session', 'SESSION', session),
    section('waits', 'WAITS ON', waitsOn.length === 0 ? [] : [{ text: waitsOn.join(', ') }]),
    section('blocks', 'BLOCKS', blocks.length === 0 ? [] : [{ text: blocks.join(', ') }]),
    // The header already gives the pull request of a plan that recorded one.
    l.url !== undefined && (r?.state.pullRequest ?? undefined) === undefined && <Text key="lane:url" dimColor wrap="truncate-end">{l.url}</Text>,
  ]
}

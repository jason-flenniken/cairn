// One plan shown in full, in place of the Plans tab's list, after a press on it (docked only): its header, why it is
// held and what is not done, then its work drawn as its own session's Now tab draws it (plan-view.tsx), then what it
// waits on and what waits on it.
import type { EngineInterface } from 'claude-code'
import type { CairnLane, CairnMilestoneRun, CairnPlanRow, CairnPlanSession, CairnReady } from '../../types/index.d.ts'
import type { CardContext, Main, OtherSession } from './cards.tsx'
import { cairn } from './cli.ts'
import { openDoc } from './doc.tsx'
import { historyFor, isAsking, planHeader, STAGE_COLOR, tasksOf, type Times } from './header.tsx'
import { laneLabel, money, notDoneOf, QUIET_SEC, setFocus } from './lanes.tsx'
import { planBody, type PlanWork } from './plan-view.tsx'
import { readTaskFocus, setTaskFocus, taskDetail } from './tasks.tsx'
import { act, clean } from './util.ts'

const planDir = (r: CairnPlanRow) => r.dir ?? `${r.worktree}/docs/cairn/plans/${r.state.slug}`

/** What its session does, as this session's own activity is kept: null while it sits idle. */
function mainOf(r: CairnPlanRow, s: CairnPlanSession): { main: Main; idleSince: number } {
  const seenAt = s.lastSeenSec === undefined ? 0 : s.at - s.lastSeenSec * 1000
  const launchedAt = Date.parse(s.startedAt ?? '') || seenAt
  const askedAt = Date.parse(r.state.step?.at ?? '') || seenAt
  if (isAsking(r)) return { main: { action: 'waiting for you', since: askedAt, isWaiting: true }, idleSince: 0 }
  const isQuiet = s.lastSeenSec === undefined || (s.lastSeenSec > QUIET_SEC && !s.isBusy)
  if (!s.alive || isQuiet) return { main: null, idleSince: seenAt }
  return { main: { action: 'thinking', since: launchedAt, turnAt: launchedAt, ...(s.isBusy ? { call: s.activity } : { lastCall: s.activity }) }, idleSince: 0 }
}

/** The stages whose plan has a plan.md to open. */
/** The file that says what the plan builds; a fix and a quick change have none. */
const planFileOf = (r: CairnPlanRow) => (r.state.track === 'batch' ? 'batch.md' : r.state.track === 'fix' || r.state.track === 'quick' ? undefined : 'plan.md')
const hasPlanFile = (r: CairnPlanRow) => planFileOf(r) !== undefined && !['discover', 'repro', 'prd'].includes(r.state.stage ?? '')

/** What the view draws from: the run the plan is in (none for a plan outside every run), its lane, its row, and its session once read. */
export type LaneView = {
  run?: CairnMilestoneRun
  lane: CairnLane
  row?: CairnPlanRow
  session?: CairnPlanSession
  times: Times
  bodyColumns: number
  /** Given when this session can ask for the plan back. */
  onResume?: () => void
}

/**
 * The plan as its own view. Nothing here approves, pauses or stops: that is for the plan's own session. `base` is the
 * pane's drawing context; what it says of a session is replaced by the plan's own.
 */
export async function laneDetail($: EngineInterface, base: Pick<CardContext, 'ui' | 'nowMs' | 'columns' | 'isGrid'>, v: LaneView) {
  const { run, lane: l, row: r } = v
  const { ui, nowMs } = base
  const { Box, Button, Text } = ui
  const title = clean(l.title)
  const isOrca = l.where === 'running' && l.session?.host === 'orca' && l.session.alive
  const showInOrca = async () => { await cairn($, ['milestone', 'open', l.slug, '--run', run?.slug ?? '']) }

  // Its session: in full once read, until then as the run's own read of every plan has it. A plan outside every run is
  // worked on by a session cairn does not know, so nothing is said of one.
  const read = v.session?.slug === l.slug ? v.session : undefined
  const known: CairnPlanSession | undefined = read ?? (l.session === undefined ? undefined : { ...l.session, slug: l.slug, at: nowMs, agents: [] })
  const other: OtherSession = {
    note: known === undefined ? '' : [known.attempt > 1 && `attempt ${known.attempt}`, money(l.usd)].filter(Boolean).join(' · '),
    ...(known === undefined || known.alive ? {} : { ended: l.where === 'running' ? 'runs again next' : '' }),
    onPress: () => act($, async () => {
      if (isOrca) return showInOrca()
      $.ui.toast(l.session === undefined ? 'cairn: this plan is worked on in another session.' : `cairn: this session is not in an open Orca terminal; its output is in ${clean(l.session.log)}`)
    }),
  }
  const cx: CardContext = {
    ...base, other,
    ...(r === undefined ? {} : { stage: r.state.stage, taskNames: tasksOf(r.state).map(x => x.name ?? x.id ?? ''), taskIssues: r.taskIssues }),
  }
  const said = r === undefined || known === undefined ? undefined : mainOf(r, known)
  const work: PlanWork | undefined = r === undefined ? undefined : {
    row: r, history: historyFor(r, v.times), isMainIdle: said?.main === null,
    ...(read === undefined ? {} : { agents: read.agents }), ...(said ?? {}),
  }

  const working = (read?.agents ?? []).filter(a => a.status === 'working').length
  const header = r !== undefined
    ? planHeader(ui, r, STAGE_COLOR[r.state.stage ?? ''] ?? 'cyan', v.bodyColumns, nowMs, v.times, working)
    : <Text key="header" bold wrap="truncate-end">{`${l.key === undefined ? '' : `${clean(l.key)} `}${title}`}</Text>

  const opened = await readTaskFocus($)
  const task = opened === null || r === undefined ? undefined : tasksOf(r.state).find(x => x.id === opened)
  if (task !== undefined && work !== undefined) return [header, ...taskDetail($, cx, work, task)]

  const buttons = (
    <Box key="lane:buttons" flexDirection="row" gap={1}>
      <Button key="lane:back" label="Back" onPress={() => act($, async () => { await setTaskFocus($, null); await setFocus($, null) })} />
      {r?.ready !== undefined && <Button key="lane:ready" label="Open PRD" onPress={() => act($, () => openDoc($, 'cairn', { file: (r.ready as CairnReady).file, title: `PRD: ${title}`, kind: 'prd' }))} />}
      {r?.worktree !== undefined && hasPlanFile(r) && (
        <Button key="lane:plan" label="Open plan" onPress={() => act($, () => openDoc($, 'cairn', { file: `${planDir(r)}/${planFileOf(r)}`, title: `Plan: ${title}`, kind: 'plan' }))} />
      )}
      {v.onResume !== undefined && <Button key={`resume:${l.slug}`} label="Resume" onPress={v.onResume} />}
      {isOrca && run !== undefined && <Button key="lane:orca" label="Open in Orca" onPress={() => act($, showInOrca)} />}
    </Box>
  )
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
  const labelOf = (slug: string) => (run === undefined ? clean(slug) : laneLabel(run, slug))
  const waitsOn = (l.where === 'waiting' ? l.on ?? [] : []).map(labelOf)
  const blocks = (l.blocks ?? []).map(labelOf)

  return [
    buttons,
    header,
    section('held', 'WHY HELD', held, 'wrap'),
    section('notdone', `NOT DONE (${notDone.length})`, notDone, 'wrap'),
    ...(work === undefined ? [] : planBody($, cx, work)),
    section('waits', 'WAITS ON', waitsOn.length === 0 ? [] : [{ text: waitsOn.join(', ') }]),
    section('blocks', 'BLOCKS', blocks.length === 0 ? [] : [{ text: blocks.join(', ') }]),
    // The header already gives the pull request of a plan that recorded one.
    l.url !== undefined && (r?.state.pullRequest ?? undefined) === undefined && <Text key="lane:url" dimColor wrap="truncate-end">{l.url}</Text>,
  ]
}

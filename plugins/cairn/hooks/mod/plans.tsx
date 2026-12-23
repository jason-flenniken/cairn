// The Plans tab: every plan under way in the repo, whichever session works on it. The plans of a milestone run sit
// under the run's progress, grouped by what they want; the rest come after. A plan being worked on or waiting on the
// person is a card with its stage steps; the others are a line each. A press shows the plan in full (lane.tsx).
// Read only: a plan is approved in its own session.
import type { CairnLane, CairnMilestoneRun, CairnPlanRow } from '../../types/index.d.ts'
import { bottomBorder, fitSegs, pressLine, STATUS_COLOR, topBorder, type CardContext, type Seg } from './cards.tsx'
import { isActive, isAsking, prRange, stageTime, taskSteps, tasksOf, type Times } from './header.tsx'
import { grouped, keyOfRow, laneHead, liveLine, money, runLanes, tasksFor, type LaneLine } from './lanes.tsx'
import { cells, clean, fitting, fmtDuration } from './util.ts'

/** What the tab draws from: every plan, the runs to show (the one this session drives first), and the session's own plan. */
export type PlansView = { rows: readonly CairnPlanRow[]; runs: readonly CairnMilestoneRun[]; here?: string; times: Times; /** The runs have not been read yet. */ isReading?: boolean; /** Shows that plan in full. */ onOpen: (slug: string) => void }

const STEPS = ['plan', 'build', 'check', 'review', 'PR'] as const
const STEP_AT: Record<string, number> = { discover: 0, repro: 0, prd: 0, plan: 0, execute: 1, verify: 2, review: 3, ship: 4, learn: 4, closed: 4 }
/** Before a run has gone this long, a spend rate says little. */
const PACE_AFTER_MS = 10 * 60_000

/** The run a plan shows under: the one it was started by, else the first that lists it (two runs may list a plan not started yet). */
export function runOf(slug: string, rows: readonly CairnPlanRow[], runs: readonly CairnMilestoneRun[]): CairnMilestoneRun | undefined {
  const holds = runs.filter(r => r.lanes.some(l => l.slug === slug))
  const own = rows.find(r => r.state.slug === slug)?.state.milestone
  return holds.find(r => r.slug === own) ?? holds[0]
}

/** The plans under way that none of the runs shown holds. */
export function loosePlans(rows: readonly CairnPlanRow[], runs: readonly CairnMilestoneRun[]): CairnPlanRow[] {
  const inRun = new Set(runs.flatMap(r => r.lanes.map(l => l.slug)))
  return rows.filter(r => isActive(r) && !inRun.has(r.state.slug))
}

/** A plan outside every run, as the lane its card and its full view draw from. */
export const looseLane = (r: CairnPlanRow): CairnLane => {
  const key = keyOfRow(r)
  return { slug: r.state.slug, title: r.state.title ?? r.state.slug, ...(key === undefined ? {} : { key }), issues: [], where: 'running', ...(r.state.stage === undefined ? {} : { stage: r.state.stage }) }
}

/** What a plan wants from the person, in words; undefined when it wants nothing. */
function askText(r: CairnPlanRow | undefined): string | undefined {
  if (r === undefined) return undefined
  if (r.ready !== undefined) return 'PRD approval, in its session'
  if (isActive(r) && isAsking(r)) return 'question waiting in its session'
  return r.needsUser === true ? 'waiting for you in its session' : undefined
}

/** `✓ plan ── ● build 3/5 ── ○ check ── ○ review ── ○ PR`, the steps drawn closer where the card is narrow. */
export function planSteps(stage: string | undefined, counts: { done: number; of: number }, inner: number, isHeld = false, track?: string): Seg[] {
  // Only a feature plan has a Check stage.
  const steps = STEPS.filter(s => s !== 'check' || track === undefined || track === 'feature')
  const now = steps.indexOf(STEPS[STEP_AT[stage ?? ''] ?? 0] ?? 'plan')
  const words = steps.map((s, i) => (i === 1 && i === now && counts.of > 0 ? `build ${counts.done}/${counts.of}` : s))
  const room = inner - words.reduce((n, w) => n + cells(w) + 2, 0)
  const gap = [' ── ', ' ─ ', ' '].find(g => cells(g) * (steps.length - 1) <= room) ?? ' '
  const at: Seg = isHeld ? { text: '✗ ', color: STATUS_COLOR.failed } : { text: '● ', color: STATUS_COLOR.running }
  return words.flatMap((word, i): Seg[] => [
    ...(i === 0 ? [] : [{ text: gap, isDim: true }]),
    i < now ? { text: '✓ ', color: STATUS_COLOR.completed } : i === now ? at : { text: '○ ', isDim: true },
    { text: word, ...(i > now ? { isDim: true } : {}) },
  ])
}

/** What a plan does now: what its session was seen doing, else the step it recorded, else where its tasks are. */
function doingSeg(l: CairnLane, r: CairnPlanRow | undefined): Seg {
  const live = liveLine(l.session)
  if (live !== undefined) return { text: live.text, ...(live.color === undefined ? {} : { color: live.color }) }
  const step = r?.stepText === undefined ? '' : clean(r.stepText)
  if (step !== '') return { text: step }
  const tasks = r === undefined ? '' : taskSteps(tasksOf(r.state))
  return { text: tasks !== '' ? tasks : clean(r?.next?.text ?? ''), isDim: tasks === '' }
}

/** `41m building · PR in roughly 45m–1h45m · $12.40`: the cost, then the words, drop first where it is narrow. */
function timeText(v: PlansView, r: CairnPlanRow | undefined, usd: number | undefined, nowMs: number, inner: number): string {
  const time = r === undefined ? undefined : stageTime(r, v.times, nowMs)
  const range = r === undefined ? undefined : prRange(r, v.times, nowMs)
  const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ')
  const full = range === undefined ? undefined : `PR in roughly ${range}`
  const short = range === undefined ? undefined : `PR in ~${range}`
  return fitting(inner, [join(time, full, money(usd)), join(time, full), join(time, short), short ?? time ?? ''])
}

/** A plan as a card: its key and title in the border, its stage steps, what it does or wants, and its times. */
function planCard(cx: CardContext, v: PlansView, l: CairnLane, line: LaneLine, r: CairnPlanRow | undefined) {
  const { Box, Button, Text } = cx.ui
  const key = `lane:${l.slug}`
  const isHeld = l.where === 'held'
  const ask = askText(r)
  const color = isHeld ? STATUS_COLOR.failed : line.group === 'you' ? STATUS_COLOR.waiting : l.where === 'toLand' ? STATUS_COLOR.completed : STATUS_COLOR.running
  const columns = cx.columns ?? 46
  const inner = columns - 4
  const tasks = r === undefined ? [] : tasksOf(r.state)
  const said: Seg[] = isHeld
    ? [{ text: line.text, color }, ...(line.details ?? []).slice(0, 1).map(d => ({ text: d.text }))]
    : l.where === 'toLand'
      ? [{ text: line.text, color }]
      : [ask !== undefined ? { text: ask, color } : doingSeg(l, r), { text: timeText(v, r, l.usd, cx.nowMs, inner), isDim: true }]
  const rows = [planSteps(r?.state.stage ?? l.stage, { done: tasks.filter(t => t.status === 'done').length, of: tasks.length }, inner, isHeld, r?.state.track), ...said.filter(s => s.text !== '').map(s => [s])]
  const title = `${line.key === undefined ? '' : `${line.key} `}${line.name}`
  const corner = l.slug === v.here ? 'this session' : ''
  const press = () => v.onOpen(l.slug)
  if (cx.isGrid === false) {
    return (
      <Box key={`${key}:card`} flexDirection="column" borderStyle="round" borderColor={color} paddingX={1}>
        <Box key={`${key}:head`} flexDirection="row" justifyContent="space-between" gap={1} minHeight={1}>
          <Button key={key} plain onPress={press}><Text bold wrap="truncate-end">{title}</Text></Button>
          {corner !== '' && <Text key="corner" dimColor wrap="truncate-end">{corner}</Text>}
        </Box>
        {rows.map((segs, k) => <Text key={`${key}:${k}`} wrap="truncate-end">{segs.map((g, i) => <Text key={i} color={g.color} dimColor={g.isDim}>{g.text}</Text>)}</Text>)}
      </Box>
    )
  }
  const edge = (text: string): Seg => ({ text, color })
  return (
    <Box key={`${key}:card`} flexDirection="column">
      {pressLine(cx, key, [edge(topBorder(title, columns, corner))], press)}
      {rows.map((segs, k) => pressLine(cx, `${key}:${k}`, [edge('│ '), ...fitSegs(segs, inner), edge(' │')], press))}
      {pressLine(cx, `${key}:end`, [edge(bottomBorder('', columns))], press)}
    </Box>
  )
}

/** A plan on one line: `▸ SAV-271 Focus page`. */
function planRow(cx: CardContext, v: PlansView, l: LaneLine) {
  const { Button, Text } = cx.ui
  const columns = cx.columns ?? 46
  const text = laneHead(l, columns)
  // Padded to the pane's width: a press lands only where the button's own text is drawn.
  return (
    <Button key={`lane:${l.slug}`} plain onPress={() => v.onOpen(l.slug)}>
      <Text dimColor wrap="truncate-end">{`${text}${cx.isGrid === false ? '' : ' '.repeat(Math.max(0, columns - cells(text)))}`}</Text>
    </Button>
  )
}

/** How many of a run's tickets are done: every task building one has merged, or its plan has landed. */
export function ticketsDone(run: CairnMilestoneRun, rows: readonly CairnPlanRow[]): { done: number; of: number } {
  const keys = [...new Set(run.lanes.flatMap(l => l.issues))]
  const isDone = (key: string) => run.lanes.filter(l => l.issues.includes(key)).every(l => {
    if (l.where === 'landed') return true
    const mine = tasksFor(rows.find(r => r.state.slug === l.slug), key)
    return mine.length > 0 && mine.every(t => t.status === 'done')
  })
  return { done: keys.filter(isDone).length, of: keys.length }
}

/** A run's head: its milestone, a bar of tickets done with the plans landed, then how long it has run and what it cost. */
export function runProgress(cx: CardContext, run: CairnMilestoneRun, rows: readonly CairnPlanRow[]) {
  const { Box, Text } = cx.ui
  const columns = cx.columns ?? 46
  const landed = run.lanes.filter(l => l.where === 'landed').length
  const plans = `${landed} of ${run.lanes.length} plans landed`
  const tickets = ticketsDone(run, rows)
  const label = tickets.of === 0 ? plans : `${tickets.done} of ${tickets.of} tickets · ${plans}`
  const share = tickets.of === 0 ? landed / Math.max(1, run.lanes.length) : tickets.done / tickets.of
  const bar = Math.min(20, Math.max(5, columns - cells(label) - 1))
  // Full only when it is: a last ticket to go still shows as a gap.
  const filled = share >= 1 ? bar : Math.min(bar - 1, Math.round(share * bar))
  const ms = cx.nowMs - Date.parse(run.startedAt ?? '')
  const usd = run.costUsd ?? 0
  const meta = [
    !run.approved && 'brief not approved',
    ms > 0 && fmtDuration(ms, true),
    usd > 0 && `$${usd.toFixed(2)}${run.budgetTotalUsd === undefined ? '' : ` of $${Math.round(run.budgetTotalUsd)}`}`,
    usd > 0 && ms >= PACE_AFTER_MS && `~$${Math.round(usd / (ms / 3_600_000))}/h`,
    run.lanes.some(l => l.where === 'running' && l.session?.host === 'orca') && 'in Orca',
  ].filter(Boolean).join(' · ')
  return (
    <Box key={`run:${run.slug}`} flexDirection="column">
      <Text key="head" bold wrap="truncate-end">{clean(run.milestone)}</Text>
      <Text key="bar" wrap="truncate-end">{`${'█'.repeat(filled)}${'░'.repeat(bar - filled)} ${label}`}</Text>
      {meta !== '' && <Text key="meta" dimColor wrap="truncate-end">{meta}</Text>}
    </Box>
  )
}

/** The tab: each run's progress and its plans by what they want, then the plans in no run. */
export function plansTab(cx: CardContext, v: PlansView) {
  const { Box, Text } = cx.ui
  const head = (key: string, text: string) => <Text key={`group:${key}`} bold dimColor wrap="truncate-end">{text}</Text>
  const rowOf = (slug: string) => v.rows.find(r => r.state.slug === slug)

  const ofRun = (run: CairnMilestoneRun) => {
    const lines = grouped(runLanes(run, v.rows)).filter(l => runOf(l.slug, v.rows, v.runs) === run)
    const laneOf = (l: LaneLine) => run.lanes.find(x => x.slug === l.slug) as CairnLane
    const cards = (key: string, text: string, mine: LaneLine[]) => mine.length === 0 ? [] : [
      <Box key={`${run.slug}:${key}`} flexDirection="column">{head(key, text)}{mine.map(l => planCard(cx, v, laneOf(l), l, rowOf(l.slug)))}</Box>,
    ]
    const rows = (key: string, text: string, mine: LaneLine[]) => mine.length === 0 ? [] : [
      <Box key={`${run.slug}:${key}`} flexDirection="column">{head(key, text)}{mine.map(l => planRow(cx, v, { ...l, text: '' }))}</Box>,
    ]
    const waiting = lines.filter(l => l.group === 'waiting')
    const landed = lines.filter(l => l.group === 'landed')
    return [
      runProgress(cx, run, v.rows),
      ...cards('you', 'NEEDS YOU', lines.filter(l => l.group === 'you')),
      ...cards('building', 'BUILDING', lines.filter(l => l.group === 'building')),
      ...rows('start', 'CAN START', lines.filter(l => l.group === 'start')),
      // One block per plan waited on, so what holds the most plans back shows as one head over all of them.
      ...[...new Set(waiting.map(l => l.waitsOn ?? ''))].flatMap(on => rows(`waiting:${on}`, on === '' ? 'WAITING' : `WAITING ON ${on}`, waiting.filter(l => (l.waitsOn ?? '') === on))),
      landed.length > 0 && <Text key={`${run.slug}:landed`} color="green" wrap="wrap">{`✓ landed  ${landed.map(l => `${l.key ?? l.name}${l.text.startsWith('landed #') ? ` #${l.text.slice(8)}` : ''}`).join(' · ')}`}</Text>,
    ]
  }

  const all = loosePlans(v.rows, v.runs)
  // Until its run is read, a run's plan is not shown as one outside any.
  const loose = v.isReading === true ? all.filter(r => r.state.milestone === undefined) : all
  const isWaitingForRuns = loose.length < all.length
  const isPaused = (r: CairnPlanRow) => !!r.state.paused
  const wants = (r: CairnPlanRow) => askText(r) !== undefined
  const order = (r: CairnPlanRow) => (wants(r) ? 0 : 1)
  const asCards = loose.filter(r => !isPaused(r)).sort((a, b) => order(a) - order(b))
  const asRows = loose.filter(isPaused)
  const lineOf = (r: CairnPlanRow): LaneLine => {
    const l = looseLane(r)
    return { slug: l.slug, ...(l.key === undefined ? {} : { key: l.key }), name: clean(l.title), mark: '▸', group: wants(r) ? 'you' : 'building', text: isPaused(r) ? 'paused' : '' }
  }
  return [
    ...v.runs.flatMap(ofRun),
    isWaitingForRuns && <Text key="reading" dimColor>Reading the milestone runs…</Text>,
    loose.length > 0 && (
      <Box key="loose" flexDirection="column">
        {(v.runs.length > 0 || isWaitingForRuns) && head('loose', 'NOT IN A MILESTONE')}
        {asCards.map(r => planCard(cx, v, looseLane(r), lineOf(r), r))}
        {asRows.map(r => planRow(cx, v, lineOf(r)))}
      </Box>
    ),
    v.runs.length === 0 && all.length === 0 && <Text key="none" dimColor>No plan in progress. Start one with /cairn:new.</Text>,
  ]
}

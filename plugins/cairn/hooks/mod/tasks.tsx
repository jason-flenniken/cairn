// A plan's tasks, on the Now tab and in a plan opened from the Plans tab: each running one as a card with its steps, its time against what is usual, and
// what its agents do; the waiting, merged and set-aside ones a line each. A press shows that task in full, agents included.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'
import type { AgentCard, CairnPlanRow } from '../../types/index.d.ts'
import { agentCard, bottomBorder, fitSegs, orderCards, pressLine, STATUS_COLOR, topBorder, type CardContext, type Seg } from './cards.tsx'
import { isSetAside, leftOutOf, phasesBefore, usualText, usualTime, workClock, type PlanHistory } from './estimate.ts'
import { list, phasesOf, tasksOf, type Task } from './header.tsx'
import { substepText } from './lanes.tsx'
import { modelName } from './usage.ts'
import { act, cells, clean, fit, fitting, fmtDuration } from './util.ts'

/** The task the pane shows in full in place of the list, by id; null shows the list. Docked only. */
const focusTask = atom({ plugin: 'cairn', key: 'focusTask' } as const, null as string | null)

export async function readTaskFocus($: EngineInterface): Promise<string | null> {
  return read($, focusTask)
}

export async function setTaskFocus($: EngineInterface, id: string | null): Promise<void> {
  if ((await read($, focusTask)) !== id) await update($, focusTask, () => id)
}

/** What the task views draw from: the plan's row, its history, whether the main session is idle, and the agents (absent when nobody can say what they are: then nothing is said of them). */
export type TaskView = { row: CairnPlanRow; history?: PlanHistory; isMainIdle: boolean; agents?: AgentCard[] }

const AGENTS_SHOWN = 2
const nameOf = (t: Task) => clean(t.name ?? t.id ?? '?')
const blockersOf = (t: Task) => (Array.isArray(t.blockedBy) ? (t.blockedBy as unknown[]) : []).filter((b): b is string => typeof b === 'string')
const keysOf = (r: CairnPlanRow, t: Task) => (r.taskIssues?.[t.name ?? t.id ?? ''] ?? []).map(clean).filter(k => k !== '')

/** Someone works on it: a task set aside stays `in_progress` to the end of the plan, and nobody does. */
export const isRunning = (t: Task) => t.status === 'in_progress' && !isSetAside(t)

/** True while the tasks are what the plan is about: in Build, and whenever one runs (a plan being written may start some). */
export const showsTasks = (r: CairnPlanRow) => {
  const tasks = tasksOf(r.state)
  return tasks.length > 0 && (r.state.stage === 'execute' || tasks.some(isRunning))
}

/**
 * The task an agent works on: from its brief's file name, `<task id>-<role>` (the longest id wins, since both hold
 * dashes), else from a "<Role> · <task name>" description that names one exactly.
 */
export function taskOfAgent(c: AgentCard, tasks: Task[]): Task | undefined {
  const brief = c.brief
  if (brief !== undefined) {
    const mine = tasks.filter(t => typeof t.id === 'string' && t.id !== '' && brief.startsWith(`${t.id}-`))
    if (mine.length > 0) return mine.reduce((a, b) => ((b.id as string).length > (a.id as string).length ? b : a))
  }
  const named = /^\w+ · (.+?)(?: \(security\))?$/.exec(clean(c.title))?.[1]
  return named === undefined ? undefined : tasks.find(t => nameOf(t) === named)
}

/** A task's agents, working and finished; one that ended before the task began was on another plan's task of that name. */
const agentsOf = (v: TaskView, t: Task) => {
  const tasks = tasksOf(v.row.state)
  const from = Date.parse(t.startedAt ?? '') || 0
  return (v.agents ?? []).filter(c => taskOfAgent(c, tasks) === t && (c.status === 'working' || (c.endedAt ?? 0) >= from))
}

/** How long a task has run, on the plan's work clock; NaN before it starts. */
function ranFor(v: TaskView, t: Task, untilMs: number): number {
  const clock = workClock(v.row.state)
  return clock(untilMs) - clock(Date.parse(t.startedAt ?? ''))
}

/** The agents no running task's card speaks for: whole-plan ones, and one still at work on a task that does not run. */
export function looseAgents(cards: AgentCard[], tasks: Task[]): AgentCard[] {
  return cards.filter(c => {
    const t = taskOfAgent(c, tasks)
    return t === undefined || (!isRunning(t) && c.status === 'working')
  })
}

/** `● build ── ○ review ── ○ merge`: done steps ticked, the one under way in colour. The review shows only for a task that gets one. */
export function stepSegs(r: CairnPlanRow, t: Task): Seg[] {
  const at = t.status === 'done' ? 'done' : t.status !== 'in_progress' ? 'waiting' : (t.substep ?? 'implementing')
  const round = typeof t.fixRound === 'number' ? t.fixRound : 0
  const hasReview = at === 'reviewing' || at === 'fixing' || round > 0 || r.reviewed === undefined || r.reviewed.includes(t.id ?? '')
  const names = ['build', ...(hasReview ? ['review'] : []), 'merge']
  const now = at === 'done' ? names.length : at === 'waiting' ? -1 : at === 'merging' ? names.length - 1 : at === 'reviewing' || at === 'fixing' ? 1 : 0
  return names.flatMap((name, i): Seg[] => {
    const isNow = i === now
    const word = isNow && at === 'fixing' ? (round > 1 ? `fix, round ${round}` : 'fix') : isNow && at === 'blocked' ? 'blocked' : name
    const mark: Seg = i < now ? { text: '✓ ', color: STATUS_COLOR.completed } : isNow ? { text: at === 'blocked' ? '✗ ' : '● ', color: at === 'blocked' ? STATUS_COLOR.failed : STATUS_COLOR.running } : { text: '○ ', isDim: true }
    return [...(i === 0 ? [] : [{ text: ' ── ', isDim: true }]), mark, { text: word, ...(i > now ? { isDim: true } : {}) }]
  })
}

/** `27m · usually 9–24m · running long`, yellow once it has run longer than three in four tasks of its size. */
function timeSeg(v: TaskView, t: Task, nowMs: number): Seg {
  const spent = ranFor(v, t, nowMs)
  const usual = usualTime(v.history, t.complexity)
  if (Number.isNaN(spent)) return { text: usual === undefined ? '' : `usually ${usualText(usual)}`, isDim: true }
  const isLong = usual !== undefined && spent > usual.high && !v.row.state.paused
  const text = [fmtDuration(spent, true), usual !== undefined && `usually ${usualText(usual)}`, isLong && 'running long'].filter(Boolean).join(' · ')
  return isLong ? { text, color: 'yellow' } : { text }
}

/** An agent on its task's card: its model, steps, cost and last call, the least telling left out first. */
function agentSeg(c: AgentCard, inner: number, withRole: boolean): Seg {
  const role = !withRole ? '' : c.type.endsWith('security-reviewer') ? 'Security' : c.type.endsWith('reviewer') ? 'Review' : 'Build'
  const steps = `${c.steps} step${c.steps === 1 ? '' : 's'}`
  const cost = c.usd === undefined ? '' : `$${c.usd.toFixed(2)}`
  const join = (...parts: string[]) => parts.filter(p => p !== '').join(' · ')
  const model = clean(modelName(c.model) ?? '')
  const doing = c.call ?? c.lastCall ?? 'starting'
  return { text: fitting(inner, [join(role, model, steps, cost, doing), join(role, model, steps, doing), join(role, model, doing), join(role, doing)]), isDim: c.call === undefined }
}

/** What a running task's agents do, a line each; with none at work, the last one's end, or that nobody is on it. */
function agentSegs(v: TaskView, t: Task, inner: number): Seg[] {
  if (v.agents === undefined) return []
  const mine = agentsOf(v, t)
  const working = mine.filter(c => c.status === 'working')
  if (working.length > 0) {
    const shown = working.slice(0, AGENTS_SHOWN).map(c => agentSeg(c, inner, working.length > 1))
    const more = working.length - AGENTS_SHOWN
    return more > 0 ? [...shown, { text: `+${more} more agent${more === 1 ? '' : 's'}`, isDim: true }] : shown
  }
  const last = orderCards(mine)[0]
  if (last?.status === 'failed') return [{ text: 'agent failed', color: STATUS_COLOR.failed }]
  // The main session takes it from here; idle, nobody does.
  return [{ text: 'no agent working', ...(v.isMainIdle && !v.row.state.paused ? { color: 'yellow' } : { isDim: true }) }]
}

/** A running task as a card: its name and ticket in the border, then steps, time and agents. Every line is a press that shows it in full. */
function taskCard($: EngineInterface, cx: CardContext, v: TaskView, t: Task) {
  const { Box, Button, Text } = cx.ui
  const key = `task:${t.id}`
  const color = STATUS_COLOR.running
  const keys = keysOf(v.row, t)
  const corner = keys.length === 0 ? '' : `${keys[0]}${keys.length > 1 ? ` +${keys.length - 1}` : ''}`
  const press = () => act($, () => setTaskFocus($, t.id ?? null))
  const columns = cx.columns ?? 46
  const inner = columns - 4
  const rows: [string, Seg[]][] = [['steps', stepSegs(v.row, t)], ['time', [timeSeg(v, t, cx.nowMs)]], ...agentSegs(v, t, inner).map((s, i): [string, Seg[]] => [`agent${i}`, [s]])]
  if (cx.isGrid === false) {
    return (
      <Box key={`${key}:card`} flexDirection="column" borderStyle="round" borderColor={color} paddingX={1}>
        <Box key={`${key}:head`} flexDirection="row" justifyContent="space-between" gap={1} minHeight={1}>
          <Button key={key} plain onPress={press}><Text bold wrap="truncate-end">{nameOf(t)}</Text></Button>
          {corner !== '' && <Text key="corner" dimColor wrap="truncate-end">{corner}</Text>}
        </Box>
        {rows.map(([k, segs]) => <Text key={`${key}:${k}`} wrap="truncate-end">{segs.map((g, i) => <Text key={i} color={g.color} dimColor={g.isDim}>{g.text}</Text>)}</Text>)}
      </Box>
    )
  }
  const edge = (text: string): Seg => ({ text, color })
  return (
    <Box key={`${key}:card`} flexDirection="column">
      {pressLine(cx, key, [edge(topBorder(nameOf(t), columns, corner))], press)}
      {rows.map(([k, segs]) => pressLine(cx, `${key}:${k}`, [edge('│ '), ...fitSegs(segs, inner), edge(' │')], press))}
      {pressLine(cx, `${key}:end`, [edge(bottomBorder('', columns))], press)}
    </Box>
  )
}

/** A task on one line: its mark and name at the left, what there is to say at the right. */
function taskRow($: EngineInterface, cx: CardContext, t: Task, mark: Seg, right: string) {
  const { Box, Button, Text } = cx.ui
  const key = `task:${t.id}`
  const press = () => act($, () => setTaskFocus($, t.id ?? null))
  if (cx.isGrid === false) {
    return (
      <Box key={`${key}:row`} flexDirection="row" justifyContent="space-between" gap={1}>
        <Button key={key} plain onPress={press}><Text wrap="truncate-end">{`${mark.text}${nameOf(t)}`}</Text></Button>
        {right !== '' && <Text key="right" dimColor wrap="truncate-end">{right}</Text>}
      </Box>
    )
  }
  const columns = cx.columns ?? 46
  const name = nameOf(t)
  // A long "waits on" gives way first, to two fifths of the line; then the name is cut.
  const rightRoom = Math.max(Math.floor(columns * 0.4), columns - cells(mark.text) - cells(name) - 2)
  const shown = right === '' ? '' : cells(right) > rightRoom ? fit(right, rightRoom).trimEnd() : right
  const left = columns - cells(mark.text) - (shown === '' ? 0 : cells(shown) + 2)
  return pressLine(cx, key, [mark, { text: fit(name, left) }, ...(shown === '' ? [] : [{ text: `  ${shown}`, isDim: true }])], press)
}

/** What a waiting task waits on: other tasks by name, else the phase that has to finish first; `next` when nothing holds it. */
function waitsOn(v: TaskView, t: Task): string[] {
  const tasks = tasksOf(v.row.state)
  const open = blockersOf(t).map(b => tasks.find(x => x.id === b)).filter((x): x is Task => x !== undefined && x.status !== 'done').map(nameOf)
  if (open.length > 0) return open
  const at = phasesOf(v.row.state).findIndex(p => list<Task>(p.tasks).some(x => x.id === t.id))
  const phase = phasesBefore(v.row.state, at).find(p => p.status !== 'done')
  return phase === undefined ? [] : [clean(phase.name ?? 'an earlier phase')]
}

function waitsText(v: TaskView, t: Task, out: ReadonlySet<string>): string {
  if (out.has(t.id ?? '')) {
    // The blocker that will not be built is the reason, whatever else it also waits on.
    const missing = tasksOf(v.row.state).find(x => out.has(x.id ?? '') && blockersOf(t).includes(x.id ?? ''))
    return `left out: needs ${missing === undefined ? 'a task set aside' : nameOf(missing)}`
  }
  const [first, ...more] = waitsOn(v, t)
  return first === undefined ? 'next' : `waits on ${first}${more.length > 0 ? ` +${more.length}` : ''}`
}

/** `1 fix  15m`: how a merged task went. */
function doneText(v: TaskView, t: Task): string {
  const took = ranFor(v, t, Date.parse(t.doneAt ?? ''))
  const round = typeof t.fixRound === 'number' ? t.fixRound : 0
  return [round > 0 && `${round} fix${round === 1 ? '' : 'es'}`, took >= 0 && fmtDuration(took, true)].filter(Boolean).join('  ')
}

/** Every task of the plan: a card for each running one, oldest first, then the waiting, set-aside and merged ones a line each. */
export function taskList($: EngineInterface, cx: CardContext, v: TaskView) {
  const { Box } = cx.ui
  const tasks = tasksOf(v.row.state)
  const started = (t: Task) => Date.parse(t.startedAt ?? '') || 0
  const running = tasks.filter(isRunning).sort((a, b) => started(a) - started(b))
  const aside = tasks.filter(isSetAside)
  const waiting = tasks.filter(t => t.status !== 'done' && !isRunning(t) && !isSetAside(t))
  const done = tasks.filter(t => t.status === 'done')
  const out = leftOutOf(v.row.state)
  return [
    ...running.map(t => taskCard($, cx, v, t)),
    waiting.length + aside.length + done.length > 0 && (
      <Box key="tasks" flexDirection="column">
        {waiting.map(t => taskRow($, cx, t, { text: '○ ', isDim: true }, waitsText(v, t, out)))}
        {aside.map(t => taskRow($, cx, t, { text: '✗ ', color: STATUS_COLOR.failed }, 'set aside'))}
        {done.map(t => taskRow($, cx, t, { text: '✓ ', color: STATUS_COLOR.completed }, doneText(v, t)))}
      </Box>
    ),
  ]
}

/** The running tasks for the inline fit, a line each: `● SAV-66 Cart · review · 12m · running long`. */
export function taskLines(v: TaskView, nowMs: number): { key: string; text: string; color?: string }[] {
  return tasksOf(v.row.state).filter(isRunning).map(t => {
    const time = timeSeg({ ...v, history: undefined }, t, nowMs).text
    const isLong = timeSeg(v, t, nowMs).color !== undefined
    const key = keysOf(v.row, t)[0]
    const text = `● ${key === undefined ? '' : `${key} `}${nameOf(t)} · ${[substepText(t), time, isLong && 'running long'].filter(Boolean).join(' · ')}`
    return { key: `task:${t.id}`, text, ...(isLong ? { color: 'yellow' } : {}) }
  })
}

const STEP_OF: Record<string, string> = { 'task started': 'build', 'task implementing': 'build', 'task reviewing': 'review', 'task fixing': 'fix', 'task merging': 'merge', 'task blocked': 'blocked' }

/** Each step the task went through with how long it took, from the plan's log, which names the task at the start of an entry. */
export function stepTimes(v: TaskView, t: Task, nowMs: number): string[] {
  const name = t.name ?? t.id ?? ''
  const clock = workClock(v.row.state)
  const mine = list<{ at?: string; event?: string; detail?: string }>(v.row.state.log)
    // Only the forms the CLI writes, so "Cart" does not take the steps of "Cart (mobile)".
    .filter(e => e.detail === name || e.detail?.startsWith(`${name}: `) === true || e.detail?.startsWith(`${name} (attempt `) === true)
  const steps: { word: string; at: number }[] = []
  for (const e of mine) {
    const at = Date.parse(e.at ?? '')
    const word = e.event === 'task done' ? 'done' : STEP_OF[e.event ?? '']
    if (word === undefined || Number.isNaN(at)) continue
    if (steps.at(-1)?.word !== word) steps.push({ word, at })
  }
  return steps.flatMap((s, i) => (s.word === 'done' ? [] : [`${s.word.padEnd(8)} ${fmtDuration(clock(steps[i + 1]?.at ?? nowMs) - clock(s.at), true)}${steps[i + 1] === undefined ? ' so far' : ''}`]))
}

/** One task in full: its tickets, steps with their times, what it waits on and holds up, and its agents as cards. */
export function taskDetail($: EngineInterface, cx: CardContext, v: TaskView, t: Task) {
  const { Box, Button, Text } = cx.ui
  const tasks = tasksOf(v.row.state)
  const keys = keysOf(v.row, t)
  const agents = orderCards(agentsOf(v, t))
  const waits = t.status === 'pending' ? waitsOn(v, t) : []
  const holds = tasks.filter(x => x.status !== 'done' && blockersOf(x).includes(t.id ?? '')).map(nameOf)
  const section = (key: string, head: string, lines: string[]) => lines.length > 0 && (
    <Box key={`task:${key}`} flexDirection="column">
      <Text key="head" bold dimColor>{head}</Text>
      {lines.map((x, i) => <Text key={`${key}:${i}`} wrap="truncate-end">{x}</Text>)}
    </Box>
  )
  const time = t.status === 'done' ? { text: doneText(v, t) } : isSetAside(t) ? { text: 'set aside: this run goes on without it', color: STATUS_COLOR.failed } : timeSeg(v, t, cx.nowMs)
  return [
    <Button key="task:back" label="Back" onPress={() => act($, () => setTaskFocus($, null))} />,
    <Box key="task:head" flexDirection="column">
      <Text key="name" bold wrap="wrap">{nameOf(t)}</Text>
      {keys.length > 0 && <Text key="keys" dimColor wrap="wrap">{keys.join(' ')}</Text>}
      <Text key="steps" wrap="truncate-end">{stepSegs(v.row, t).map((g, i) => <Text key={i} color={g.color} dimColor={g.isDim}>{g.text}</Text>)}</Text>
      {time.text !== '' && <Text key="time" color={time.color} wrap="truncate-end">{time.text}</Text>}
    </Box>,
    section('times', 'STEPS', stepTimes(v, t, cx.nowMs)),
    section('waits', 'WAITS ON', waits),
    section('holds', 'HOLDS UP', holds),
    ...agents.map(c => agentCard($, cx, c)),
    v.agents !== undefined && agents.length === 0 && isRunning(t) && <Text key="task:none" dimColor>No agent working on it.</Text>,
  ]
}

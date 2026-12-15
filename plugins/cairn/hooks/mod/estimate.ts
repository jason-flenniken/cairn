// How long a plan has until its pull request, as a rough range, and how long a task of a size usually takes. Both are
// learned from the repository's finished plans. The CLI builds the history (`historyOf`, sent once with `status --all
// --json`) and the pane reads it against the clock (`planRange`, `usualTime`), so this file imports nothing.

export type EstTask = { id?: string; name?: string; status?: string; complexity?: string; startedAt?: string; doneAt?: string; blockedBy?: unknown; substep?: string }
export type EstPlan = {
  slug?: string
  track?: string
  level?: string
  stage?: string
  created?: string
  paused?: unknown
  pullRequest?: unknown
  stageHistory?: unknown
  log?: unknown
  phases?: unknown
}

/** What finished plans say about the next one. Durations are in ms, shortest first, with idle time cut out. */
export type PlanHistory = {
  /** How many finished plans it was learned from. */
  plans: number
  /** Start to merge, by task size. */
  tasks: Record<string, number[]>
  /** Time spent in each stage after Build. */
  stages: Record<string, number[]>
  /** What the real time was, as a multiple of the plain estimate, on those plans: a low and a high one, during Build and after it. */
  off: { build: Off; late: Off }
}
type Off = { low: number; high: number }

const MIN = 60_000
/** No log entry for this long is time nobody worked: an overnight stop, a closed laptop. */
const IDLE_MS = 75 * MIN
/** The newest finished plans are the ones that look like the next one. */
const RECENT = 10
/** Fewer finished plans than this is too little to say a time from. */
export const MIN_PLANS = 5
/** Fewer finished tasks of a size than this is too little to call a time usual. */
export const MIN_TASKS = 8
/** A started task or stage is never closer to done than this: nothing that still runs counts as zero. */
const FLOOR_MS = 5 * MIN
const FALLBACK_MS: Record<string, number> = { simple: 5 * MIN, standard: 12 * MIN, complex: 25 * MIN }
const LATE = ['verify', 'review', 'ship'] as const
const DEFAULT_PARALLEL = 3

const rows = <T>(x: unknown): T[] => (Array.isArray(x) ? (x.filter(v => v !== null && typeof v === 'object') as T[]) : [])
const time = (x: unknown) => (typeof x === 'string' ? Date.parse(x) : NaN)
type EstPhase = { name?: string; status?: string; overlap?: unknown; tasks?: unknown }
const phasesIn = (p: EstPlan) => rows<EstPhase>(p.phases)
const tasksIn = (p: EstPlan) => phasesIn(p).flatMap(ph => rows<EstTask>(ph.tasks))
const after = (t: EstTask) => (Array.isArray(t.blockedBy) ? t.blockedBy : []).filter((b): b is string => typeof b === 'string')

/** A task the run gave up on: it keeps `in_progress` with the step `blocked` to the end of the plan, and nobody works on it. */
export const isSetAside = (t: EstTask) => t.status === 'in_progress' && t.substep === 'blocked'

/** The ids of the tasks this run will not build: set aside, or waiting behind one that is (as the CLI's `leftOut`). */
export function leftOutOf(p: EstPlan): Set<string> {
  const tasks = tasksIn(p)
  const out = new Set(tasks.filter(isSetAside).map(t => t.id ?? ''))
  for (let size = -1; size !== out.size; ) {
    size = out.size
    for (const t of tasks) if (t.status === 'pending' && after(t).some(b => out.has(b))) out.add(t.id ?? '')
  }
  return out
}

/** The phases that must finish before this one's tasks may start: all before it, or before the run of `overlap` phases it is in. */
export function phasesBefore(p: EstPlan, index: number): EstPhase[] {
  const phases = phasesIn(p)
  let from = index
  while (from > 0 && phases[from]?.overlap) from--
  return phases.slice(0, from)
}

/** Every task with what must be done before it starts: its own blockers, and the phases before its own. */
const ordered = (p: EstPlan) => phasesIn(p).flatMap((ph, i) => {
  const earlier = phasesBefore(p, i).flatMap(x => rows<EstTask>(x.tasks)).map(t => t.id ?? '')
  return rows<EstTask>(ph.tasks).map(t => ({ t, after: [...after(t), ...earlier] }))
})
const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b)

/** The value `p` of the way through a sorted list, between neighbours when it falls between them. */
export function quantile(xs: readonly number[], p: number): number {
  if (xs.length === 0) return NaN
  const at = p * (xs.length - 1)
  const low = Math.floor(at)
  const a = xs[low] as number
  return a + ((xs[Math.min(low + 1, xs.length - 1)] as number) - a) * (at - low)
}

/** A plan as times on its own work clock: every idle stretch between two log entries is cut out. */
type Timeline = { level: string; at: Record<string, number>; end: number; tasks: { id: string; size: string; after: string[]; start: number; done: number }[]; clock: (ms: number) => number; last: number }

function timeline(p: EstPlan): Timeline {
  const stages = rows<{ stage?: string; at?: string }>(p.stageHistory)
  const tasks = ordered(p)
  const marks = sorted([...rows<{ at?: string }>(p.log).map(e => time(e.at)), ...stages.map(h => time(h.at)), ...tasks.flatMap(({ t }) => [time(t.startedAt), time(t.doneAt)])].filter(x => !Number.isNaN(x)))
  const gaps: [from: number, ms: number][] = []
  for (let i = 1; i < marks.length; i++) {
    const ms = (marks[i] as number) - (marks[i - 1] as number)
    if (ms > IDLE_MS) gaps.push([marks[i - 1] as number, ms])
  }
  const clock = (ms: number) => ms - gaps.reduce((cut, [from, len]) => cut + Math.max(0, Math.min(len, ms - from)), 0)
  const at: Record<string, number> = {}
  for (const h of stages) if (h.stage !== undefined && at[h.stage] === undefined) at[h.stage] = clock(time(h.at))
  return {
    level: p.level ?? 'standard',
    at,
    // Ship ends with the pull request open.
    end: at.learn ?? at.closed ?? NaN,
    tasks: tasks.map(({ t, after }) => ({ id: t.id ?? '', size: t.complexity ?? 'standard', after, start: clock(time(t.startedAt)), done: clock(time(t.doneAt)) })),
    clock,
    last: marks.at(-1) ?? NaN,
  }
}

/**
 * A plan's own work clock: the time between two moments on it leaves out the stretches nobody worked, so a task left
 * overnight is not a long one. While the plan is paused it stands still.
 */
export function workClock(p: EstPlan): (ms: number) => number {
  const { clock } = timeline(p)
  const pausedAt = time((p.paused as { at?: string } | null | undefined)?.at)
  return ms => clock(Number.isNaN(pausedAt) ? ms : Math.min(ms, pausedAt))
}

type Known = Pick<PlanHistory, 'tasks' | 'stages'>

/** Task times by size and the late stages' times, from the newest finished plans; the stages from plans of the same level when enough are. */
function learn(past: readonly Timeline[], level: string): Known {
  const recent = past.slice(-RECENT)
  const bySize = (from: readonly Timeline[]) => {
    const out: Record<string, number[]> = {}
    for (const t of from.flatMap(p => p.tasks)) if (t.done >= t.start) (out[t.size] ??= []).push(t.done - t.start)
    return out
  }
  const tasks = bySize(recent)
  // A size the newest plans hardly used is read from every finished plan.
  for (const [size, all] of Object.entries(bySize(past))) if ((tasks[size]?.length ?? 0) < MIN_TASKS) tasks[size] = all
  const same = recent.filter(p => p.level === level)
  const from = same.length >= 3 ? same : recent
  const stages: Record<string, number[]> = {}
  LATE.forEach((stage, i) => {
    const next = LATE[i + 1]
    stages[stage] = sorted(from.flatMap(p => {
      const ms = (next === undefined ? p.end : (p.at[next] ?? NaN)) - (p.at[stage] ?? NaN)
      return Number.isNaN(ms) ? [] : [Math.max(0, ms)]
    }))
  })
  return { tasks: Object.fromEntries(Object.entries(tasks).map(([k, v]) => [k, sorted(v)])), stages }
}

/** What something that has run `spent` still has to go: what the ones that ran at least that long went on to take. */
function stillToGo(took: readonly number[], spent: number): number {
  const more = took.filter(ms => ms > spent).map(ms => ms - spent)
  return Math.max(FLOOR_MS, more.length >= 4 ? quantile(more, 0.5) : spent * 0.35)
}

const typical = (known: Known, size: string) => {
  const took = known.tasks[size]
  return took === undefined || took.length === 0 ? (FALLBACK_MS[size] ?? 12 * MIN) : quantile(took, 0.5)
}

type Work = { id: string; size: string; after: string[]; state: 'done' | 'running' | 'waiting'; spent: number }

/** How long the unfinished tasks take, run in dependency order with at most `cap` at once. */
function buildLeft(work: readonly Work[], known: Known, cap: number): number {
  const ids = new Set(work.map(t => t.id))
  const done = new Set(work.filter(t => t.state === 'done').map(t => t.id))
  const running = work.filter(t => t.state === 'running').map(t => ({ id: t.id, ends: stillToGo(known.tasks[t.size] ?? [], t.spent) }))
  let waiting = work.filter(t => t.state === 'waiting')
  let now = 0
  for (;;) {
    for (const t of [...waiting]) {
      if (running.length >= Math.max(1, cap)) break
      if (t.after.some(b => ids.has(b) && !done.has(b))) continue
      running.push({ id: t.id, ends: now + typical(known, t.size) })
      waiting = waiting.filter(x => x !== t)
    }
    running.sort((a, b) => a.ends - b.ends)
    const next = running.shift()
    // Nothing runs: all done, or the rest wait on each other, which a loaded plan never does.
    if (next === undefined) return now
    now = next.ends
    done.add(next.id)
  }
}

/** The time the stages from `stage` on take, with `spent` already gone in the first of them. */
function lateLeft(known: Known, stage: string | undefined, spent = 0): number {
  const from = stage === undefined ? 0 : LATE.indexOf(stage as (typeof LATE)[number])
  return LATE.slice(Math.max(0, from)).reduce((ms, name, i) => {
    const took = known.stages[name] ?? []
    if (stage !== undefined && i === 0) return ms + stillToGo(took, spent)
    return ms + (took.length === 0 ? 0 : quantile(took, 0.5))
  }, 0)
}

/** The plain estimate for a finished plan as it stood at `t` on its own clock, for checking the method against what happened. */
function estimateAt(p: Timeline, t: number, known: Known, cap: number): number {
  const late = LATE.filter(s => (p.at[s] ?? Infinity) <= t).at(-1)
  if (late !== undefined) return lateLeft(known, late, t - (p.at[late] as number))
  const work = p.tasks.map((x): Work => ({ id: x.id, size: x.size, after: x.after, state: x.done <= t ? 'done' : x.start <= t ? 'running' : 'waiting', spent: t - x.start }))
  return buildLeft(work, known, cap) + lateLeft(known, undefined)
}

const isFinished = (p: Timeline) =>
  p.at.execute !== undefined && !Number.isNaN(p.end) && p.tasks.length > 0 && p.tasks.every(t => !Number.isNaN(t.start) && !Number.isNaN(t.done))

/** Points through a finished plan's build, and through what follows it, where the method is checked. */
const CHECKED_AT = [0.1, 0.3, 0.5, 0.7, 0.9]

/** The finished feature plans as timelines, oldest first. */
export function finishedPlans(plans: readonly EstPlan[]): Timeline[] {
  return plans
    .filter(p => (p.track ?? 'feature') === 'feature' && (p.stage === 'closed' || p.stage === 'learn'))
    .sort((a, b) => time(a.created) - time(b.created))
    .map(timeline)
    .filter(isFinished)
}

/** What a plan of this level can expect, from the finished plans given; undefined with too few of them. */
export function historyOf(finished: readonly Timeline[], level = 'standard', cap = DEFAULT_PARALLEL): PlanHistory | undefined {
  if (finished.length < MIN_PLANS) return undefined
  // How far off the method was on the newest of them, each judged only by the plans finished before it.
  const build: number[] = []
  const late: number[] = []
  finished.forEach((p, i) => {
    if (i < MIN_PLANS || i < finished.length - RECENT) return
    const known = learn(finished.slice(0, i), p.level)
    const check = (from: number, to: number, into: number[]) => {
      for (const f of CHECKED_AT) {
        const t = from + f * (to - from)
        const said = estimateAt(p, t, known, cap)
        if (said > 0 && p.end > t) into.push((p.end - t) / said)
      }
    }
    const over = p.at.verify ?? p.at.review ?? p.end
    check(p.at.execute as number, over, build)
    check(over, p.end, late)
  })
  return { plans: finished.length, ...learn(finished, level), off: { build: offOf(build), late: offOf(late) } }
}

/** Four in five real times were at least the low multiple, and four in five at most the high one. */
const offOf = (seen: number[]): Off => {
  const xs = sorted(seen)
  // Too few checks to know the method's error: a wide guess.
  return xs.length < CHECKED_AT.length * 3 ? { low: 0.7, high: 2 } : { low: quantile(xs, 0.2), high: quantile(xs, 0.8) }
}

/** How long until the plan's pull request, low and high, in ms. Undefined when there is nothing honest to say. */
export function planRange(p: EstPlan, history: PlanHistory | undefined, nowMs: number, cap = DEFAULT_PARALLEL): { low: number; high: number } | undefined {
  if (history === undefined || (p.track ?? 'feature') !== 'feature' || p.paused || p.pullRequest) return undefined
  const line = timeline(p)
  // Left alone for hours, a plan gets no further from its pull request: its clock stops a while after its last log entry.
  const at = line.clock(Number.isNaN(line.last) ? nowMs : Math.min(nowMs, line.last + IDLE_MS))
  let ms: number
  if (p.stage === 'execute') {
    const tasks = tasksIn(p)
    if (tasks.length === 0) return undefined
    const out = leftOutOf(p)
    const work = tasks.flatMap((t, i): Work[] => {
      // The plan ships without these, so it does not wait for them.
      if (out.has(t.id ?? '')) return []
      const start = line.tasks[i]?.start ?? NaN
      const state = t.status === 'done' ? 'done' : t.status === 'in_progress' ? 'running' : 'waiting'
      return [{ id: t.id ?? '', size: t.complexity ?? 'standard', after: line.tasks[i]?.after ?? [], state, spent: Number.isNaN(start) ? 0 : Math.max(0, at - start) }]
    })
    ms = buildLeft(work, history, cap) + lateLeft(history, undefined)
  } else if (LATE.includes(p.stage as (typeof LATE)[number])) {
    // A stage entered again (a re-plan, a raised level) counts from the last time, not the first.
    const since = line.clock(time(rows<{ stage?: string; at?: string }>(p.stageHistory).filter(h => h.stage === p.stage).at(-1)?.at))
    ms = lateLeft(history, p.stage, Number.isNaN(since) ? 0 : Math.max(0, at - since))
  } else return undefined
  const off = p.stage === 'execute' ? history.off.build : history.off.late
  return { low: Math.max(FLOOR_MS, ms * off.low), high: Math.max(2 * FLOOR_MS, ms * off.high) }
}

/** What a task of this size usually takes, the middle half of the past ones; undefined with too few. */
export function usualTime(history: PlanHistory | undefined, size = 'standard'): { low: number; high: number } | undefined {
  const took = history?.tasks[size]
  return took === undefined || took.length < MIN_TASKS ? undefined : { low: quantile(took, 0.25), high: quantile(took, 0.75) }
}

/** Minutes rounded to what the estimate can carry: 5 under an hour, else 15. */
const rounded = (ms: number) => {
  const m = ms / MIN
  return m < 57.5 ? Math.max(5, Math.round(m / 5) * 5) : Math.round(m / 15) * 15
}

const said = (m: number) => (m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 === 0 ? '' : String(m % 60).padStart(2, '0')}${m % 60 === 0 ? '' : 'm'}`)

/** `45m–1h45m`, `1–2h`, `10–25m`; one value when both ends round to the same. */
export function rangeText(r: { low: number; high: number }): string {
  const low = rounded(r.low)
  const high = rounded(r.high)
  if (low >= high) return said(high)
  if (high < 60) return `${low}–${high}m`
  if (low % 60 === 0 && high % 60 === 0) return `${low / 60}–${high / 60}h`
  return `${said(low)}–${said(high)}`
}

/** `9–24m`: a usual time in whole minutes. */
export function usualText(r: { low: number; high: number }): string {
  const low = Math.max(1, Math.round(r.low / MIN))
  const high = Math.max(1, Math.round(r.high / MIN))
  return low >= high ? said(high) : high < 60 ? `${low}–${high}m` : `${said(low)}–${said(high)}`
}

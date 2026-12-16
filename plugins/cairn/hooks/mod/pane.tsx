// The live pane and status line (FR-08..FR-12, FR-05, FR-17). Every 2 s the mod stats the plans'
// state files and stop documents and re-reads `cairn status --all --json` only when one changed (NFR-01).
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, ProcessRunInit, RenderChildren, SessionStartInput, Timer } from 'claude-code'
import type { AgentCard, CairnBoard, CairnMilestoneRun, CairnPlanRow, CairnPlanSession, CairnPlanState, CairnRecord, CairnView } from '../../types/index.d.ts'
import { readAgents, readFeed, readMain, readMainIdleSince, readTick } from './activity.ts'
import { approvalCard, approveLine, approvePress, confirmAndApprove, confirmAndSetLevel, INLINE_WAITING, readBackCard, waitingBlock } from './approval.tsx'
import { approveAs, levelOrStandard, readReadBack, settleApproveNote } from './approve.ts'
import { isWorking, readActive, startActive, trackActive } from './active.ts'
import { activeStep, Bar, stageSteps, type BarLine } from './bar.tsx'
import { agentCard, agentLines, foldedLine, mainCard, orderCards, type CardContext } from './cards.tsx'
import { cairn } from './cli.ts'
import { isPersons } from './coldwake.ts'
import { closeDoc, docViewer, openDoc, readDoc, scrollToStart } from './doc.tsx'
import { gitLine, readGit, startGit, trackGit } from './git.ts'
import { linearRows, stripControl } from './linear.tsx'
import { handsOffRows, historyFor, isActive, list, waitingOn, planHeader, STAGE_COLOR, stageOf, statusLine, tasksOf, type Ui, prText } from './header.tsx'
import { commonDir } from './heartbeat.ts'
import { act, cells, clean, message, pluginVersion, shownVersion } from './util.ts'
import { flushWakes, hasWakes, pause, plan, resume, stopNow, turnRunning, wakeChat } from './pause.ts'
import { lastOwnPlan, ownPlan, ownRun } from './own.ts'
import { readAll } from './rows.ts'
import { laneRows, readFocus, runHead, runLanes, setFocus } from './lanes.tsx'
import { looseLane, plansTab, runOf, runProgress } from './plans.tsx'
import { laneDetail } from './lane.tsx'
import { planBody, shownCards, type PlanWork } from './plan-view.tsx'
import { isRunning as isRunningTask, looseAgents, readTaskFocus, setTaskFocus, showsTasks, taskDetail, taskLines } from './tasks.tsx'
import { inlineUsage, install as installUsage, limitsLine, modelLine, modelName, planLine, readUsage } from './usage.ts'
import { primeLedger, readPlanUsage, trackLedger } from './ledger.ts'

type CairnTab = 'now' | 'plans' | 'history' | 'records' | 'changelog' | 'linear' | null

// What the drawing reads lives in $.state, so a hot reload keeps the view.
const view = atom({ plugin: 'cairn', key: 'view' } as const, null as CairnView | null)
const isTurnRunning = atom({ plugin: 'cairn', key: 'isTurnRunning' } as const, false)
// The tab pressed last; null before any: the pane opens on Now, or on Plans in a session that drives a milestone run.
const tab = atom({ plugin: 'cairn', key: 'tab' } as const, null as CairnTab)
// Records tab: the last `cairn records --json` (null until read) and the plan whose record is open.
const records = atom({ plugin: 'cairn', key: 'records' } as const, null as CairnRecord[] | null)
const openRecord = atom({ plugin: 'cairn', key: 'openRecord' } as const, null as string | null)
// Linear tab: whether the repo's config has a "linear" block (the only reason the tab shows), the last good board, and the CLI's refusal.
const linearSetup = atom({ plugin: 'cairn', key: 'linearSetup' } as const, false)
const linearBoard = atom({ plugin: 'cairn', key: 'linearBoard' } as const, null as CairnBoard | null)
const linearNote = atom({ plugin: 'cairn', key: 'linearNote' } as const, null as string | null)
const TABS = [['now', 'Now'], ['plans', 'Plans'], ['history', 'History'], ['records', 'Records'], ['changelog', 'Changelog']] as const
const LINEAR_TAB = ['linear', 'Linear'] as const
// The milestone run this session drives, as last read; null while it drives none.
const run = atom({ plugin: 'cairn', key: 'run' } as const, null as CairnMilestoneRun | null)
// The other runs with a plan under way, read only while the Plans tab shows.
const otherRuns = atom({ plugin: 'cairn', key: 'otherRuns' } as const, null as { at: number; list: CairnMilestoneRun[] } | null)

// The session of the plan the Plans tab shows in full, read only while it does.
const laneSession = atom({ plugin: 'cairn', key: 'laneSession' } as const, null as CairnPlanSession | null)

// Why the plans could not be read again, so an old view is never shown as if it were now; null after a good read.
const readNote = atom({ plugin: 'cairn', key: 'readNote' } as const, null as string | null)

const PANE = 'cairn'
const PANE_PREF = 'pane'
const EVERY_MS = 2_000
const KINDS: readonly string[] = ['prd']
const DOCK_COLUMNS = 48
const INLINE_ROWS = 7
const quick: ProcessRunInit = { timeoutMs: 60_000 }

const COMMANDS = [
  { name: 'cairn-pane', description: 'Show or hide the cairn pane: on, off, or with no word, toggle. The choice sticks across sessions.' },
  {
    name: 'cairn-approve',
    description: 'Approve this cairn plan\'s PRD.',
    argumentHint: '[prd]',
  },
  { name: 'cairn-level', description: 'Change this cairn plan\'s depth level (MVP, Standard or Polished), after a menu.' },
] as const

const planDir = (r: CairnPlanRow) => r.dir ?? `${r.worktree}/docs/cairn/plans/${r.state.slug}`
/**
 * The docked bar's lines: the git line, the usage lines, then the stage steps at the bottom, with a
 * dim rule between each group shown. Empty lines and groups are left out.
 */
function docked(git: BarLine, usage: BarLine[], steps: BarLine[], columns: number, isGrid: boolean, tail: BarLine[] = []): BarLine[] {
  // Off a grid of cells a run of rules wraps or falls short, so the groups part with a blank row instead.
  const rule: BarLine = isGrid ? [{ text: '─'.repeat(columns), dim: true }] : []
  const groups = [[git], usage, steps].map(g => g.filter(line => line.length > 0)).filter(g => g.length > 0)
  return [...groups.flatMap((g, i) => (i === 0 ? g : [rule, ...g])), ...tail]
}

const stateFile = (r: CairnPlanRow) => `${planDir(r)}/state.json`
// The documents a stop waits on: writing one makes it ready with no change to state.json.
const STOP_DOCS = ['prd.md', 'plan.md', 'RECORD.md']

// Poll bookkeeping. Nothing here is drawn, and a reload's session.start sets it up again.
let ticking: Timer | undefined
let common: string | undefined
let seen: string | undefined
let isRetrying = false
let isPolling = false
// Why the last read of the plans failed; undefined after a good one.
let readFailure: string | undefined

/** Every plan from the CLI with what the finished ones say about times, or undefined when the read failed. */
async function readPlans($: EngineInterface): Promise<Pick<CairnView, 'plans' | 'history'> | undefined> {
  const r = await readAll($)
  if (r.rows === undefined) {
    readFailure = r.why
    return undefined
  }
  const history = r.json.history
  return { plans: r.rows, ...(typeof history === 'object' && history !== null ? { history } : {}) }
}

/** Reads `cairn records --json` into the Records tab; a failed read keeps what was there. */
async function fetchRecords($: EngineInterface): Promise<void> {
  const r = await cairn($, ['records', '--json'], quick).catch(() => undefined)
  const body = r?.json as { records?: unknown } | undefined
  if (r?.exitCode !== 0 || !Array.isArray(body?.records)) return
  const found = list<CairnRecord>(body.records).filter(x => typeof x.slug === 'string')
  await update($, records, () => found)
}

/** Reads `cairn linear board --json` into the Linear tab. A refusal clears the board and keeps its words; a failed run keeps what was there. */
async function fetchLinear($: EngineInterface): Promise<void> {
  const r = await cairn($, ['linear', 'board', '--json'], quick).catch(() => undefined)
  const body = r?.json as { ok?: unknown; refused?: unknown; milestones?: unknown } | undefined
  if (r?.exitCode === 0 && body?.ok === true && Array.isArray(body.milestones)) {
    await update($, linearBoard, () => body as unknown as CairnBoard)
    await update($, linearNote, () => null)
  } else if (typeof body?.refused === 'string') {
    await update($, linearBoard, () => null)
    await update($, linearNote, () => body.refused as string)
  }
}

/** True when the main checkout's or the shown plan's cairn config has a "linear" block: one or two small file reads, no CLI run. */
async function hasLinear($: EngineInterface, worktree: string | undefined): Promise<boolean> {
  const roots = [worktree, common?.endsWith('/.git') ? common.slice(0, -5) : undefined]
  for (const root of roots) {
    if (root === undefined) continue
    const raw = await $.fs.read(`${root}/.cairn/config.json`).catch(() => $.fs.read(`${root}/.sdlc/config.json`)).catch(() => undefined)
    try {
      const cfg = JSON.parse(raw ?? '') as { linear?: unknown }
      if (typeof cfg.linear === 'object' && cfg.linear !== null) return true
    } catch { /* absent or not JSON: not set up here */ }
  }
  return false
}

/** The files whose modification times say a plan changed: live state files and stop documents, plan branches, worktrees. */
function watched(plans: CairnPlanRow[]): string[] {
  return [
    ...plans.filter(r => r.worktree).map(stateFile),
    ...plans.filter(r => r.worktree && isActive(r)).flatMap(r => STOP_DOCS.map(doc => `${planDir(r)}/${doc}`)),
    ...['sdlc', 'feature', 'fix'].map(prefix => `${common}/refs/heads/${prefix}`),
    `${common}/worktrees`,
    ...(runFile === undefined ? [] : [runFile]),
  ]
}

// The run record of the milestone run this session drives, and the run last read; undefined while it drives none.
let runFile: string | undefined
let runAsked: string | undefined
// When the run was last read: its sessions change with no file the poll watches, so a run with plans building is read again every so often.
let runReadAt = 0
const RUN_EVERY_MS = 10_000
// When the session of the plan shown in full was last read: one plan is quick to read, so its cards are kept close to now.
let laneReadAt = 0
const LANE_EVERY_MS = 4_000
// Where the pane was last drawn: above the prompt it has no tabs, so what only a tab shows is not read.
let isDrawnInline = false
// Reads under way, by what they read: a slow one is waited for, not started again beside itself.
const reading = new Map<string, Promise<void>>()

function once(what: string, work: () => Promise<void>): Promise<void> {
  const under = reading.get(what) ?? work().catch(() => undefined).finally(() => reading.delete(what))
  reading.set(what, under)
  return under
}

/** True while the pane is open, in sight and wide enough for its tabs. */
async function isTabsDrawn($: EngineInterface): Promise<boolean> {
  return !isDrawnInline && (await $.ui.panes().catch(() => [])).some(p => p.id === PANE && p.isShown)
}

/** Reads the run this session drives into the view's lanes; a failed read keeps what was there, no run clears it. */
async function fetchRun($: EngineInterface): Promise<void> {
  const slug = await ownRun($)
  runAsked = slug
  runFile = slug === undefined || common === undefined ? undefined : `${common}/cairn/milestones/${slug}.json`
  if (slug === undefined) {
    if ((await read($, run)) !== null) await update($, run, () => null)
    return
  }
  // Counted from the try, so a run that cannot be read is tried again at the same pace.
  runReadAt = await $.clock.now()
  const next = await readRun($, slug)
  if (next === undefined) return
  await update($, run, () => next)
  await dropFocus($)
}

/** One run as `cairn milestone status <slug> --json` gives it; undefined when there is no such run or the read failed. */
async function readRun($: EngineInterface, slug: string): Promise<CairnMilestoneRun | undefined> {
  const r = await cairn($, ['milestone', 'status', slug, '--json'], quick).catch(() => undefined)
  const body = r?.json as { slug?: unknown; milestone?: unknown; approved?: unknown; lanes?: unknown; costUsd?: unknown; budgetTotalUsd?: unknown; startedAt?: unknown } | undefined
  if (r?.exitCode !== 0 || body === undefined || !Array.isArray(body.lanes)) return undefined
  const money = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? { value: v } : undefined)
  const cost = money(body.costUsd)
  const budget = money(body.budgetTotalUsd)
  return {
    slug, milestone: typeof body.milestone === 'string' ? body.milestone : slug, approved: body.approved === true, lanes: body.lanes as CairnMilestoneRun['lanes'],
    ...(cost ? { costUsd: cost.value } : {}), ...(budget ? { budgetTotalUsd: budget.value } : {}),
    ...(typeof body.startedAt === 'string' ? { startedAt: body.startedAt } : {}),
  }
}

/** The tab that shows: the one pressed last, else Plans while the session drives a run, else Now. */
async function tabShown($: EngineInterface): Promise<NonNullable<CairnTab>> {
  const stored = await read($, tab)
  if (stored === 'linear' && !(await read($, linearSetup))) return 'now'
  return stored ?? ((await read($, run)) !== null ? 'plans' : 'now')
}

/** Reads the runs the plans under way belong to, other than the one this session drives; a failed read keeps what was there. */
async function fetchOtherRuns($: EngineInterface): Promise<void> {
  const own = await ownRun($)
  const named = ((await read($, view))?.plans ?? []).filter(isActive).map(r => r.state.milestone)
  const slugs = [...new Set(named)].filter((s): s is string => typeof s === 'string' && s !== '' && s !== own)
  const before = (await read($, otherRuns))?.list ?? []
  const found = await Promise.all(slugs.map(async s => (await readRun($, s)) ?? before.find(x => x.slug === s)))
  const at = await $.clock.now()
  await update($, otherRuns, () => ({ at, list: found.filter((x): x is CairnMilestoneRun => x !== undefined) }))
  await dropFocus($)
}

/** Reads the session of the plan shown in full; nothing when none is, or cairn launched none for it. A failed read keeps what was there. */
async function fetchLaneSession($: EngineInterface): Promise<void> {
  const slug = await readFocus($)
  if (slug === null) return
  laneReadAt = await $.clock.now()
  const driven = await read($, run)
  const runs = [...(driven === null ? [] : [driven]), ...((await read($, otherRuns))?.list ?? [])]
  const inRunOf = runOf(slug, (await read($, view))?.plans ?? [], runs)
  if (inRunOf?.lanes.find(l => l.slug === slug)?.session === undefined) return
  const r = await cairn($, ['milestone', 'session', slug, '--run', inRunOf.slug, '--json'], quick).catch(() => undefined)
  const body = r?.json as Partial<CairnPlanSession> | undefined
  if (r?.exitCode !== 0 || body?.slug !== slug || !Array.isArray(body.agents)) return
  const at = await $.clock.now()
  const next: CairnPlanSession = {
    slug, at, attempt: Number(body.attempt), alive: body.alive === true, isBusy: body.isBusy === true,
    agents: list<AgentCard>(body.agents).filter(a => typeof a.agentId === 'string' && typeof a.title === 'string'),
    ...(typeof body.startedAt === 'string' ? { startedAt: body.startedAt } : {}),
    ...(typeof body.lastSeenSec === 'number' ? { lastSeenSec: body.lastSeenSec } : {}),
    ...(typeof body.activity === 'string' ? { activity: body.activity } : {}),
  }
  await update($, laneSession, () => next)
}

/** A press on a plan of the Plans tab: shows it in full from its top, its session read at once. A task open in another plan is not this one's. */
async function openLane($: EngineInterface, slug: string): Promise<void> {
  await setTaskFocus($, null)
  await setFocus($, slug)
  void scrollToStart($, PANE)
  await once(`laneSession:${slug}`, () => fetchLaneSession($))
}

/** A plan shown in full that is no longer under way or in a run is not shown again should it come back. */
async function dropFocus($: EngineInterface): Promise<void> {
  const shown = await readFocus($)
  if (shown === null) return
  const runs = [await read($, run), ...((await read($, otherRuns))?.list ?? [])]
  const isPlan = ((await read($, view))?.plans ?? []).some(r => isActive(r) && r.state.slug === shown)
  if (!isPlan && !runs.some(x => x?.lanes.some(l => l.slug === shown))) {
    await setFocus($, null)
    await setTaskFocus($, null)
  }
}

/** A tab press: shows that tab from its top, with nothing open in it, and reads what it alone shows. */
async function showTab($: EngineInterface, id: NonNullable<CairnTab>): Promise<void> {
  await update($, tab, () => id)
  await setFocus($, null)
  await setTaskFocus($, null)
  void scrollToStart($, PANE)
  if (id === 'records' || id === 'changelog') await fetchRecords($)
  if (id === 'linear') await fetchLinear($)
  if (id === 'plans') await once('otherRuns', () => fetchOtherRuns($))
}

async function signature($: EngineInterface, paths: string[]): Promise<string> {
  const stamps = await Promise.all(paths.map(p => $.fs.stat(p).then(s => `${p}@${s.mtimeMs}`, () => `${p}@-`)))
  return stamps.join('\n')
}

// The last status line set, so a poll only calls $.ui.status when the text changed; null before the first.
let shownStatus: string | undefined | null = null

async function showStatus($: EngineInterface, v: CairnView): Promise<void> {
  const text = await statusLine($, v)
  if (text === shownStatus) return
  shownStatus = text
  $.ui.status(text)
}

// Pull requests this session already told the chat about, so each outcome is told once (also kept in $.store across a reload).
const mergeTold = new Set<string>()
const MERGE_CHECK_MS = 30_000
let mergeCheckedAt = 0

const MERGE_NEWS = {
  merged: 'is merged. Run cairn next in its worktree to check that its Linear tickets are Done.',
  closed: 'was closed without merging. Run cairn next in its worktree to put its Linear tickets back to Todo.',
  reopened: 'was reopened. Run cairn next in its worktree to put its Linear tickets back in review.',
}

/**
 * The pull request of the session's own plan merged, closed or was reopened, and its Linear tickets are not checked
 * yet: wake the chat once so it runs that check. Another session's plan is never announced here.
 */
async function wakeMerged($: EngineInterface, v: CairnView): Promise<void> {
  // Only the plan this session itself worked on (stored per session id), closed or not: a plan closes before its pull
  // request merges. Never the fallback guess of the shown plan, which can be another session's.
  const slug = await lastOwnPlan($)
  const own = slug === undefined ? undefined : v.plans.find(r => r.state.slug === slug)
  if (own?.ticketsDue === undefined) return
  const key = `merged-told:${common ?? ''}:${own.state.slug}:${own.ticketsDue}`
  if (mergeTold.has(key)) return
  mergeTold.add(key)
  if ((await $.store.get(key).catch(() => undefined)) === 'yes') return
  await $.store.set(key, 'yes').catch(() => undefined)
  wakeChat($, `cairn: ${clean(own.state.title ?? own.state.slug)}'s pull request ${MERGE_NEWS[own.ticketsDue]}`)
}

/** Re-reads every plan into the view; false, keeping the last good view, when the read failed. */
async function refresh($: EngineInterface): Promise<boolean> {
  const found = await readPlans($)
  if (found === undefined) {
    // The run is a read of its own: the plans failing does not hold it back.
    void once('run', () => fetchRun($))
    return false
  }
  const { plans } = found
  // The CLI skips a state.json it cannot parse, so a live plan gone while its file is there was read mid-write.
  for (const old of (await read($, view))?.plans ?? []) {
    if (!old.worktree || plans.some(p => p.state.slug === old.state.slug)) continue
    if (await $.fs.stat(stateFile(old)).then(() => true, () => false)) {
      readFailure = `${clean(old.state.title ?? old.state.slug)} could not be read`
      void once('run', () => fetchRun($))
      return false
    }
  }
  readFailure = undefined
  if ((await read($, readNote)) !== null) await update($, readNote, () => null)
  // The session's own plan only: with several plans running, a guess would show (and approve) another session's.
  const next: CairnView = { ...found, here: await ownPlan($, plans), readAt: await $.clock.now() }
  await update($, view, () => next)
  await settleApproveNote($, plans.find(p => p.state.slug === next.here)?.ready === undefined ? undefined : next.here)
  // Waited for only the first time, since it decides which tab opens: a run takes the CLI seconds to read.
  const runRead = once('run', () => fetchRun($))
  if ((await read($, run))?.slug !== (await ownRun($))) await runRead
  const shown = await tabShown($)
  // Not waited for either: nothing below needs it.
  if (shown === 'plans' && (await isTabsDrawn($))) void once('otherRuns', () => fetchOtherRuns($))
  await dropFocus($)
  await showStatus($, next)
  await wakeMerged($, next).catch(() => undefined)
  const isSetUp = await hasLinear($, plans.find(p => p.state.slug === next.here)?.worktree)
  if (isSetUp !== (await read($, linearSetup))) await update($, linearSetup, () => isSetUp)
  if (shown === 'records' || shown === 'changelog') await fetchRecords($)
  if (shown === 'linear' && isSetUp) await fetchLinear($)
  return true
}

/** Two reads failed in a row: the pane says so, and a toast says it once, until a read works again. */
async function tellFailure($: EngineInterface): Promise<void> {
  const why = readFailure
  const told = await read($, readNote)
  if (why === undefined || told === why) return
  if (told === null) $.ui.toast(`cairn: ${why}, so the pane is out of date.`)
  await update($, readNote, () => why)
}

/** One poll: stats only, and one read when something changed. A failed read is retried once, next poll. */
async function poll($: EngineInterface): Promise<void> {
  if (isPolling) return
  isPolling = true
  try {
    // A session can start before `git init`: until the repo shows up, each poll only looks for it.
    if (common === undefined) {
      await findRepo($)
      return
    }
    // Stop now follows the main loop's turn, which pause.ts tracks; a change redraws the pane.
    const isRunning = turnRunning()
    if ((await read($, isTurnRunning)) !== isRunning) await update($, isTurnRunning, () => isRunning)
    const current = await read($, view)
    if ((await shownVersion($)) === undefined) await pluginVersion($)
    // A message for the chat that could not go out while a turn ran or the engine refused it goes out now.
    if (hasWakes()) flushWakes($)
    // A plan with its pull request open can merge with no file of its own changing: look again every so often. The
    // session's own plan counts closed too: it closes before its pull request merges.
    const ownSlug = (await lastOwnPlan($)) ?? current?.here
    const own = current?.plans.find(r => r.state.slug === ownSlug)
    if (own?.prOpen === true) {
      const at = await $.clock.now()
      if (at - mergeCheckedAt >= MERGE_CHECK_MS) {
        mergeCheckedAt = at
        seen = undefined
      }
    }
    // Working agents and the clock change the status line without any file changing.
    if (current !== null) {
      await showStatus($, current)
    }
    // The plan's usage: this session's figures written, the other sessions' read (both throttled).
    await trackLedger($).catch(() => undefined)
    // The active time and the git line move with the clock and the work, not with any file the poll watches.
    const shown = current?.plans.find(r => r.state.slug === current.here)
    const slug = shown !== undefined && isActive(shown) ? shown.state.slug : undefined
    await trackActive($, common, slug, !!shown?.state.paused).catch(() => undefined)
    await trackGit($, common, await isWorking($)).catch(() => undefined)
    // A run bound by a command that changed no file is read now.
    if ((await ownRun($)) !== runAsked) seen = undefined
    // Sessions write their transcripts, not plan files: while any plan builds, read the run again every 10 s. One that
    // has not been read yet is tried again too. Neither read is waited for: a run takes the CLI seconds.
    const now = await $.clock.now()
    const driven = await read($, run)
    const drives = await ownRun($)
    const isDue = drives !== undefined && (driven?.slug !== drives || driven.lanes.some(l => l.where === 'running'))
    if (isDue && now - runReadAt >= RUN_EVERY_MS) void once('run', () => fetchRun($))
    // Same for the other runs, while the Plans tab shows; the read also redraws its times.
    if ((await tabShown($)) === 'plans' && now - ((await read($, otherRuns))?.at ?? 0) >= RUN_EVERY_MS && (await isTabsDrawn($))) void once('otherRuns', () => fetchOtherRuns($))
    const focused = await readFocus($)
    if (focused !== null && now - laneReadAt >= LANE_EVERY_MS && (await tabShown($)) === 'plans' && (await isTabsDrawn($))) void once(`laneSession:${focused}`, () => fetchLaneSession($))
    const before = watched(current?.plans ?? [])
    const stamp = await signature($, before)
    if (stamp === seen && !isRetrying) return
    if (await refresh($)) {
      isRetrying = false
      const after = watched((await read($, view))?.plans ?? [])
      seen = after.join('\n') === before.join('\n') ? stamp : await signature($, after)
    } else {
      // Twice failed: wait for the next change rather than run the CLI every poll.
      if (isRetrying) {
        seen = stamp
        await tellFailure($)
      }
      isRetrying = !isRetrying
    }
  } finally {
    isPolling = false
  }
}

async function openPane($: EngineInterface): Promise<string> {
  const opened = await $.ui.open({ id: PANE, title: 'cairn', columns: DOCK_COLUMNS, rows: INLINE_ROWS })
  if (opened.isPlaced) return 'cairn: the pane is open.'
  const said = `cairn: the pane is not shown: ${opened.reason}`
  $.ui.toast(said)
  return said
}

/** Looks up the git common dir; the first time it is found, does the first plan read. */
async function findRepo($: EngineInterface): Promise<void> {
  const found = await commonDir($).catch(() => undefined)
  if (found === undefined) return
  common = found
  isRetrying = !(await refresh($))
  const v = await read($, view)
  seen = await signature($, watched(v?.plans ?? []))
}

/** Called by register.tsx's single session.start: commands, the first read, the pane, the poll. */

export async function onSessionStart($: EngineInterface, _e: SessionStartInput): Promise<void> {
  for (const spec of COMMANDS) await $.command.register(spec).catch(() => undefined)
  common = undefined
  // The plan's usage counts from here: what the session spent before is not this plan's.
  await primeLedger($)
  await startActive($)
  startGit()
  await pluginVersion($)
  // Outside a git repo there are no plans, but the agent cards still apply: the pane opens anyway.
  await findRepo($)
  ticking?.cancel()
  ticking = $.clock.every(EVERY_MS, () => void poll($).catch(() => undefined))
  // Open unless the user turned it off: the engine seats an unasked pane once the terminal is wide enough (144 columns, 110 after the user has opened it once).
  if (!(await isOff($))) await openPane($)
}

/** The user's on/off choice, kept across sessions; a store that fails reads as on. */
async function isOff($: EngineInterface): Promise<boolean> {
  return (await $.store.get(PANE_PREF).catch(() => undefined)) === 'off'
}

/** /cairn-pane [on|off]: with no word, hides the pane when shown and shows it when hidden. */
async function togglePane($: EngineInterface, arg: string): Promise<string> {
  if (!['', 'on', 'off'].includes(arg)) return 'cairn: use /cairn-pane, /cairn-pane on, or /cairn-pane off.'
  const isShown = (await $.ui.panes().catch(() => [])).some(p => p.id === PANE && p.isShown)
  if (arg === 'off' || (arg === '' && isShown)) {
    await $.store.set(PANE_PREF, 'off').catch(() => undefined)
    await $.ui.close({ id: PANE }).catch(() => undefined)
    return 'cairn: the pane is off, in this and later sessions. /cairn-pane brings it back.'
  }
  await $.store.set(PANE_PREF, 'on').catch(() => undefined)
  return openPane($)
}

/**
 * /cairn-approve [kind]: the stop waiting on the session's plan, resolved by `cairn status --json`. Typed by the
 * person, the command is the approval; run by anything else, such as another plugin, it is confirmed first.
 */
async function approveCommand($: EngineInterface, arg: string, isTyped: boolean): Promise<string> {
  if (arg !== '' && !KINDS.includes(arg)) return `cairn: "${arg}" is not an approval; the PRD is the only one (use prd, or no word).`
  const found = await plan($)
  if (typeof found === 'string') return `cairn: ${found}; nothing was approved.`
  const state = found.state as CairnPlanState
  const waiting = found.ready?.kind
  if (waiting === undefined) return `cairn: nothing is ready for approval on ${state.slug}.`
  if (arg !== '' && arg !== waiting) return `cairn: ${state.slug} is waiting for ${waiting} approval, not ${arg}; nothing was approved.`
  const said = isTyped ? await approveAs($, state.slug, waiting, '/cairn-approve') : await confirmAndApprove($, state.slug, waiting, '/cairn-approve')
  return said ?? `cairn: ${state.slug} ${waiting} is already approved.`
}

/** /cairn-level: asks which level for the session's plan; the menu offers only what the CLI would accept. */
async function levelCommand($: EngineInterface): Promise<string> {
  const found = await plan($)
  if (typeof found === 'string') return `cairn: ${found}; the level was not changed.`
  const state = found.state as CairnPlanState
  const current = levelOrStandard(state.level)
  const hasStarted = tasksOf(state).some(x => typeof x.startedAt === 'string')
  return confirmAndSetLevel($, state.slug, current, hasStarted)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Oct 21" for a record's YYYY-MM-DD date; the text itself when it is not one. */
const dateText = (date: string) => {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(date)
  const month = m === null ? undefined : MONTHS[Number(m[1]) - 1]
  return m === null || month === undefined ? date : `${month} ${Number(m[2])}`
}

/** "14:05" for an event today, "Oct 20 14:05" for one from any earlier day. */
const stampOf = (ms: number, nowMs: number) => {
  const d = new Date(ms)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return d.toDateString() === new Date(nowMs).toDateString() ? hm : `${MONTHS[d.getMonth()]} ${d.getDate()} ${hm}`
}

/** A plan log entry in plain words; undefined for the ones not worth a line. */
function logText(entry: { event?: string; detail?: string }): string | undefined {
  const { event = '', detail } = entry
  if (['created', 'task started', 'drift', 'drift reviewed'].includes(event)) return undefined
  if (event === 'task done') return `Task done: ${detail ?? ''}`.trim()
  if (event === 'advanced') return `Moved on to ${detail ?? 'the next stage'}`
  return `${event.charAt(0).toUpperCase()}${event.slice(1)}${detail ? `: ${detail}` : ''}`
}

/** Every event of the plan's log and the agents that finished, oldest first. */
function recentLines(s: CairnPlanState, feed: { at: number; text: string }[], nowMs: number): string[] {
  const fromLog = list<{ at?: string; event?: string; detail?: string }>(s.log).flatMap(entry => {
    const text = logText(entry)
    const at = Date.parse(entry.at ?? '')
    return text === undefined || Number.isNaN(at) ? [] : [{ at, text }]
  })
  return [...fromLog, ...feed].sort((a, b) => a.at - b.at).map(l => `${stampOf(l.at, nowMs)} ${l.text}`)
}

export function install(on: On): void {
  installUsage(on)
  // The engine heads a command's output with the plugin's name, so its text drops the toast's "cairn: ".
  const asOutput = (said: string) => ({ text: said.replace(/^cairn: /, '') })
  on('command.run', { command: 'cairn-pane' }, async ($, e) => asOutput(await togglePane($, (e.args ?? '').trim().toLowerCase()).catch(message)))
  // Closing it by hand turns it off too, so it doesn't come back next session.
  on('ui.close', { id: PANE }, async ($, e, next) => {
    if (e.origin.kind === 'person') await $.store.set(PANE_PREF, 'off').catch(() => undefined)
    return next(e)
  })
  on('command.run', { command: 'cairn-approve' }, async ($, e) => asOutput(await approveCommand($, (e.args ?? '').trim(), isPersons(e.origin)).catch(message)))
  on('command.run', { command: 'cairn-level' }, async ($, e) => asOutput(await levelCommand($).catch(message)))
  // The bar sits at the window's last rows, so every move of the window draws it again there.
  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    $.ui.invalidate('ui.render')
    return moved
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Markdown, Text } = ui
    const v = await read($, view)
    const isRunning = await read($, isTurnRunning)
    const isLinear = await read($, linearSetup)
    const shownTab = await tabShown($)
    const openedRecord = await read($, openRecord)
    await readTick($)
    const t = await $.clock.now()
    const isInline = e.props.placement === 'inline'
    isDrawnInline = isInline
    // The terminal draws text as a grid of cells; desktop, the editor and the phone draw it proportional, spaces collapsed.
    const isGrid = e.surface === 'terminal'
    const here = v?.plans.find(r => r.state.slug === v.here)
    // Driving a run, the session has no plan of its own: the run's plans show as lanes, not as other plans.
    const driven = here === undefined ? await read($, run) : null
    const inRun = new Set(driven?.lanes.map(l => l.slug) ?? [])
    const accent = STAGE_COLOR[here?.state.stage ?? ''] ?? 'cyan'
    const waiting = waitingOn(v?.plans ?? [], here?.state.slug).filter(r => !inRun.has(r.state.slug))
    // The waiting plans have their own block; the plain other-plans lines are for the rest.
    const others = (v?.plans ?? []).filter(r => r !== here && isActive(r) && !waiting.includes(r) && !inRun.has(r.state.slug))
    // Inline, the block lists a few waiting plans a row each; those past that are counted with the other plans.
    const waitingRows = isInline ? Math.min(waiting.length, INLINE_WAITING) : 0
    const othersCount = others.length + (isInline ? waiting.length - waitingRows : 0)
    // Every tab's root: 1 column in from each edge; docked, a blank line between its children (an absent
    // `false` child adds none). Claude Code paints the docked pane's background and the mod has no setting for it.
    const rootProps = { flexDirection: 'column', paddingX: 1, gap: isInline ? 0 : 1 } as const
    const status = <Button key="status" label="Status" onPress={() => act($, () => $.command.run({ command: 'cairn:status' }))} />
    const allAgents = await readAgents($)
    const cards = shownCards(allAgents, t)
    const main = await readMain($)
    const idleSince = await readMainIdleSince($)
    const used = await readUsage($)
    const planTotal = (await readPlanUsage($))?.total
    const gitState = await readGit($)
    const cx: CardContext = {
      ui, nowMs: t, columns: e.props.bodyColumns - 2, isGrid,
      stage: here !== undefined && isActive(here) ? here.state.stage : undefined,
      taskNames: here === undefined ? [] : tasksOf(here.state).map(x => x.name ?? x.id ?? ''),
      taskIssues: here?.taskIssues,
      model: modelName(used?.model),
    }
    // The bar's lines: docked, the git line, the usage lines, then every stage step; inline, the active step with the plan cost, active time and limits.
    const planSlug = here !== undefined && isActive(here) ? here.state.slug : undefined
    const active = await readActive($)
    const activeMs = planSlug !== undefined && active?.slug === planSlug ? active.ms : undefined
    const step = here === undefined ? [] : activeStep(here.state, prText(here))
    // Inline, the other plans fold into one line, so the budget below counts one row for them.
    const othersRows = isInline && othersCount > 0 ? 1 : 0
    // Set by the plan view when its agents and other-plans lines merge into one row; the other-plans line then is not drawn alone.
    let othersFolded = false
    const version = await shownVersion($)
    // Docked, the stage steps are the shown plan's; the rest of the bar is this session's whichever plan shows.
    const dockedBar = (row: CairnPlanRow | undefined) => docked(
      gitLine(gitState, activeMs, e.props.bodyColumns - 2),
      [modelLine(used, e.props.bodyColumns - 2), limitsLine(used, t, e.props.bodyColumns - 2), planLine(used, planTotal, e.props.bodyColumns - 2)],
      row === undefined ? [] : stageSteps(row.state, prText(row), e.props.bodyColumns - 2),
      e.props.bodyColumns - 2,
      isGrid,
      version === undefined ? [] : [[{ text: `cairn ${version}`, dim: true }]],
    )
    const barLines: BarLine[] = isInline
      ? step.length === 0
        ? []
        : [[...step, ...inlineUsage(used, planTotal, activeMs, e.props.bodyColumns - 2 - step.reduce((n, seg) => n + cells(seg.text), 0))]]
      : dockedBar(here)

    /**
     * A tab's root with the bar at the bottom (FR-01). Docked, the engine scrolls the body, so the bar is
     * absolute at the window's last rows, `offset + bodyRows - rows` from the top; the content is padded
     * by the bar's rows and a blank line, and fills at least the window so a short tab still has the bar
     * at the bottom. Inline the pane fits its tree, so the bar is just the last line.
     */
    const frame = (ev: typeof e, content: RenderChildren, lines: BarLine[]) => {
      const columns = ev.props.bodyColumns - 2
      if (ev.props.placement === 'inline' || lines.length === 0) {
        return <Box {...rootProps}>{content}{lines.length > 0 && Bar({ ui, lines, columns, isGrid })}</Box>
      }
      const { offset, bodyRows } = ev.props.scroll
      const rows = lines.length
      return (
        <Box {...rootProps} minHeight={bodyRows} paddingBottom={rows + 1}>
          {content}
          {Bar({ ui, lines, columns, top: offset + bodyRows - rows, isGrid })}
        </Box>
      )
    }

    /** The session's plan: header, progress, the stop, the cards, and its buttons (FR-09, FR-12). */
    const planLines = async (row: CairnPlanRow) => {
      const s = row.state
      const tasks = tasksOf(s)
      const ready = row.ready
      const isPaused = !!s.paused
      const isTaskRunning = tasks.some(isRunningTask)
      const isTasks = showsTasks(row)
      const work: PlanWork = { row, history: historyFor(row, v ?? {}), isMainIdle: main === null, agents: allAgents, main, idleSince }
      const loose = isTasks ? looseAgents(cards, tasks) : cards
      const buttons = (
        <Box key="buttons" flexDirection="row" gap={1}>
          {!isPaused && s.stage !== 'closed' && <Button key="pause" label="Pause" onPress={() => act($, () => pause($, 'drain'))} />}
          {(isTaskRunning || isRunning) && <Button key="stop" label="Stop now" onPress={() => act($, () => stopNow($))} />}
          {isPaused && <Button key="resume" label="Resume" onPress={() => act($, () => resume($))} />}
          {status}
        </Box>
      )
      const working = cards.filter(c => c.status === 'working').length
      // The stop waiting on the person: a document to approve, or the read-back question open in the chat.
      const rb = await readReadBack($)
      const approve = ready !== undefined
        ? await approvalCard($, ui, s.slug, ready, isInline)
        : rb !== null && rb.slug === s.slug && readBackCard(ui, rb, isInline)

      if (isInline) {
        // One budget over the seven inline rows. Title and progress, paused note, approval, buttons and bar are
        // fixed. The agents take what is left; with no room for even one agent line, the other-plans line merges
        // into the agents' fold line.
        const fixedRows = 2 + handsOffRows(row, true) + (isPaused ? 1 : 0) + (approve ? 1 : 0) + 1 + barLines.length + waitingRows
        const room = INLINE_ROWS - fixedRows - othersRows
        othersFolded = room < 1
        const running = isTasks ? taskLines(work, t) : []
        const folded = othersFolded ? foldedLine(cx, loose, othersCount, running.length) : undefined
        const lines = folded === undefined ? agentLines(cx, main, loose, room, running) : []
        const rows = fixedRows + (othersFolded ? 0 : othersRows) + lines.length + (folded === undefined ? 0 : 1)
        const tip = rows < INLINE_ROWS && <Text key="tip" dimColor wrap="truncate-end">Full-height side pane: run /tui fullscreen</Text>
        const header = planHeader(ui, row, accent, e.props.bodyColumns, t, v ?? {}, working, true)
        // The merged count line sits below the buttons, where the lone other-plans line is drawn.
        return [header, approve, ...lines, tip, buttons, folded]
      }
      const header = planHeader(ui, row, accent, e.props.bodyColumns, t, v ?? {}, working)
      const opened = await readTaskFocus($)
      const task = opened === null ? undefined : tasks.find(x => x.id === opened)
      if (task !== undefined) return [header, approve, ...taskDetail($, cx, work, task)]

      return [
        header,
        approve,
        ...planBody($, cx, work),
        buttons,
      ]
    }

    // Wrapped: with Linear, the six tabs are wider than the docked pane.
    const tabRow = (
      <Box key="tabs" flexDirection="row" flexWrap="wrap" columnGap={1}>
        {(isLinear ? [...TABS, LINEAR_TAB] : TABS).map(([id, name]) => (
          <Button key={`tab:${id}`} label={name} variant={shownTab === id ? 'primary' : undefined} onPress={() => act($, () => showTab($, id))} />
        ))}
      </Box>
    )

    const failed = await read($, readNote)
    const tabs = failed === null ? tabRow : (
      <Box key="tabs:noted" flexDirection="column">
        {tabRow}
        <Text key="readNote" color="yellow" wrap="wrap">{`Out of date: ${failed}.${v?.readAt === undefined ? '' : ` Showing ${stampOf(v.readAt, t)}.`}`}</Text>
      </Box>
    )

    // The viewer takes the tab's place; Approve is in it only while this very document waits on approval.
    const doc = isInline ? null : await readDoc($)
    if (doc !== null) {
      // Approve shows only on the session's own plan's document; another plan's is read here and approved in its session.
      const owner = v?.plans.find(r => r.ready?.file === doc.file && r.state.slug === v.here)
      const waiting = owner?.ready
      const going = owner === undefined ? undefined : await approveLine($, ui, owner.state.slug)
      const followUps = doc.kind === 'record' ? (await read($, records))?.find(x => x.record === doc.file)?.followUps.filter(f => f.status === 'open') ?? [] : []
      return frame(e, await docViewer(
        $, PANE, ui, doc,
        // An approval that went through closes the viewer, so the tab it was opened from shows again; a refusal keeps it open.
        waiting === undefined || owner === undefined || going?.isSettled === true ? undefined : () => act($, async () => {
          if (await approvePress($, owner.state.slug, waiting.kind)) await closeDoc($, PANE)
        }),
        followUps.length > 0 ? `**Follow-ups**\n\n${followUps.map(f => `- ${f.text} (${f.area})`).join('\n')}` : undefined,
        going?.line,
      ), barLines)
    }

    if (!isInline && shownTab === 'plans') {
      const rows = v?.plans ?? []
      const runs = [...(driven === null ? [] : [driven]), ...((await read($, otherRuns))?.list ?? []).filter(x => x.slug !== driven?.slug)]
      // A pressed plan shows in full until Back, a tab press, or it is gone.
      const slug = await readFocus($)
      const inRunOf = slug === null ? undefined : runOf(slug, rows, runs)
      const row = rows.find(r => r.state.slug === slug)
      const lane = inRunOf?.lanes.find(l => l.slug === slug) ?? (row !== undefined && isActive(row) ? looseLane(row) : undefined)
      if (lane !== undefined) {
        // A run brings its own plans back, read or not; a plan in none can be picked up from here.
        const onResume = inRunOf !== undefined || row === here || row?.state.milestone !== undefined ? undefined : () => act($, () => resumeOther($, lane.slug))
        const session = (await read($, laneSession)) ?? undefined
        const detail = await laneDetail($, { ui, nowMs: t, columns: cx.columns, isGrid }, { run: inRunOf, lane, row, session, times: v ?? {}, bodyColumns: e.props.bodyColumns, onResume })
        return frame(e, [tabs, ...detail], dockedBar(row))
      }
      return frame(e, [tabs, ...plansTab(cx, { rows, runs, ...(here === undefined ? {} : { here: here.state.slug }), times: v ?? {}, isReading: (await read($, otherRuns)) === null, onOpen: slug => act($, () => openLane($, slug)) })], barLines)
    }

    if (!isInline && shownTab === 'records') {
      const all = await read($, records)
      const shown = all?.find(x => x.slug === openedRecord)
      if (shown !== undefined) {
        const open = shown.followUps.filter(f => f.status === 'open')
        return frame(e, [
          tabs,
          <Button key="back" label="Back" onPress={() => act($, () => update($, openRecord, () => null))} />,
          <Text key="missing" dimColor>{shown.stage === 'closed' ? 'No record for this plan.' : 'Still in progress: no record yet.'}</Text>,
          open.length > 0 && <Markdown key="followups" text={`**Follow-ups**\n\n${open.map(f => `- ${f.text} (${f.area})`).join('\n')}`} />,
        ], barLines)
      }
      return frame(e, [
        tabs,
        ...(all ?? []).map(x => {
          // A record with a file opens in the doc viewer; one without shows its short note.
          const press = () => act($, () => x.record === undefined
            ? update($, openRecord, () => x.slug)
            : openDoc($, PANE, { file: x.record, title: x.title, kind: 'record' }))
          return (
          <Box key={`record:${x.slug}:row`} flexDirection="column">
            <Button key={`record:${x.slug}`} plain onPress={press}>
              <Text wrap="truncate-end">{clean(`${x.stage === 'closed' ? dateText(x.date) : 'In progress'} · ${x.title}`)}</Text>
            </Button>
            <Button key={`record:${x.slug}:why`} plain onPress={press}>
              <Text dimColor wrap="truncate-end">{clean(x.why)}</Text>
            </Button>
          </Box>
          )
        }),
        all !== null && !all.some(x => x.stage === 'closed') && <Text dimColor>No finished plans yet.</Text>,
      ], barLines)
    }

    if (!isInline && shownTab === 'changelog') {
      const all = await read($, records)
      // Closed plans only, newest first; the sort is stable, so equal dates keep the CLI's order.
      const closed = (all ?? []).filter(x => x.stage === 'closed').sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      return frame(e, [
        tabs,
        ...closed.map(x => {
          const entry = stripControl(x.entry || x.why || '').trim()
          const head = <Text key={`entry:${x.slug}:head`} bold wrap="wrap">{stripControl(`${dateText(x.date)} · ${x.title}`)}</Text>
          const text = entry === '' ? null : <Text key={`entry:${x.slug}:text`} wrap="wrap">{entry}</Text>
          // A plan with no RECORD.md has nothing to open, so its entry is plain text.
          const file = x.record
          const press = file === undefined ? undefined : () => act($, () => openDoc($, PANE, { file, title: x.title, kind: 'record' }))
          return (
            <Box key={`entry:${x.slug}:row`} flexDirection="column">
              {press === undefined ? head : <Button key={`entry:${x.slug}`} plain onPress={press}>{head}</Button>}
              {text !== null && (press === undefined ? text : <Button key={`entry:${x.slug}:body`} plain onPress={press}>{text}</Button>)}
            </Box>
          )
        }),
        all !== null && closed.length === 0 && <Text dimColor>No finished plans yet, so no changelog.</Text>,
      ], barLines)
    }

    if (!isInline && shownTab === 'linear') {
      const board = await read($, linearBoard)
      const note = await read($, linearNote)
      return frame(e, [tabs, ...linearRows(ui, board, note)], barLines)
    }

    if (!isInline && shownTab === 'history') {
      const lines = here === undefined ? [] : recentLines(here.state, await readFeed($), t).reverse()
      return frame(e, [
        tabs,
        <Box key="timeline" flexDirection="column">
          {lines.length === 0 && <Text dimColor>Nothing logged yet.</Text>}
          {lines.map((line, i) => <Text key={`history:${i}`} color={accent} wrap="truncate-end">{clean(line)}</Text>)}
        </Box>,
      ], barLines)
    }

    return frame(e, [
      !isInline && tabs,
      // A closed plan still shows while it waits on a stop (the ship approved again after code changed).
      here !== undefined && (isActive(here) || here.ready !== undefined)
        ? await planLines(here)
        : driven !== null
          ? [
            ...(isInline
              // The head and the buttons row take two of the seven rows; the plans get what is left.
              ? [<Text key="run:head" bold wrap="truncate-end">{runHead(driven)}</Text>, ...laneRows(ui, runLanes(driven, v?.plans ?? []), INLINE_ROWS - 2 - othersRows - waitingRows - barLines.length)]
              // Its plans are the Plans tab's; here is what this session itself does.
              : [runProgress(cx, driven, v?.plans ?? []), mainCard($, cx, main, cards, idleSince), ...orderCards(cards).map(c => agentCard($, cx, c))]),
            <Box key="buttons" flexDirection="row" gap={1}>{status}</Box>,
          ]
          : [
            <Box key="idle" flexDirection="column">
              <Text key="head" bold>cairn</Text>
              <Text key="none" dimColor wrap="truncate-end">{others.length + waiting.length > 0 ? 'This session is not in a plan.' : 'No plan in progress. Start one with /cairn:new.'}</Text>
            </Box>,
            ...(isInline ? agentLines(cx, main, cards, INLINE_ROWS - 2 - 1 - othersRows - waitingRows - barLines.length) : [mainCard($, cx, main, cards, idleSince), ...orderCards(cards).map(c => agentCard($, cx, c))]),
            <Box key="buttons" flexDirection="row" gap={1}>{status}</Box>,
          ],
      waitingBlock($, ui, waiting, isInline),
      othersCount > 0 && isInline && !othersFolded && (
        <Text key="others" dimColor wrap="truncate-end">{`+${othersCount} other active plan${othersCount === 1 ? '' : 's'}`}</Text>
      ),
      others.length > 0 && !isInline && (
        <Button key="others" plain onPress={() => act($, () => showTab($, 'plans'))}>
          <Text dimColor wrap="truncate-end">{`${others.length} other active plan${others.length === 1 ? '' : 's'}: see Plans`}</Text>
        </Button>
      ),
    ], barLines)
  })
}

/** FR-17: `cairn resume <slug>` shows where that plan lives; the list is read again either way. */
async function resumeOther($: EngineInterface, slug: string): Promise<void> {
  await resume($, slug)
  await refresh($)
}

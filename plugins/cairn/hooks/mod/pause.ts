// Pause, Stop now, and resume (FR-13..FR-16): the mod writes the handoff, then asks the CLI.
import type { EngineInterface, On, ProcessRunInit, SessionStartInput } from 'claude-code'
import { turnComplete, turnStart } from './activity.ts'
import type { CairnReady as Ready } from '../../types/index.d.ts'
import { cairn } from './cli.ts'
import { ownPlan } from './own.ts'
import { markGitStale } from './git.ts'
import { coldCheck, freshStart, isRestarting, stampTurn } from './coldwake.ts'

type Task = { id: string; status?: string; substep?: string; worktree?: string }
export type PlanState = {
  slug: string
  paused?: { at?: string; mode?: string } | null
  phases?: { tasks?: Task[] }[]
  stage?: string
  updated?: string
}
export type Outcome = { ok: boolean; message: string }

// A hung CLI must not hold the command forever.
const quick: ProcessRunInit = { timeoutMs: 60_000 }
const FRESH_MINUTES = 60
const RESUME_HERE = 'Resume here anyway'
const CLEAR_TIP = '/clear is safe now; the handoff has everything'

// What Stop now tells the model after the turn is cut. Fixed text: no plan or task names.
const STOP_NOW_MESSAGE =
  'Stop now was requested and your last turn was cut off. Stop every running subagent with TaskStop. ' +
  "Then record each in-progress task's current substep with `cairn task step`, commit work in progress in each task worktree, " +
  'and follow procedures/pause.md, finishing with `cairn pause --now`.'

// The main loop's running turn, from turn.start to turn.complete; a subagent's turns are not tracked.
let mainTurn: string | undefined
/** True while the main loop's turn runs; the pane shows Stop now then (FR-12). */
export const turnRunning = (): boolean => mainTurn !== undefined
// The id of the turn Stop now cut, until its message is sent. The engine refuses a prompt.submit made from the command's own
// hook (it would wait on the turn the hook holds), so the message goes out when that turn completes.
let stopMessageFor: string | undefined

// Messages for the chat that wait for a free turn: an approval made in the pane, a merged plan. A prompt.submit
// while a turn runs, or one the engine refuses (a command's own hook), is not lost: it goes out when the turn
// completes, or on a later poll. The send is not awaited (the engine settles it with the turn it starts), and
// one goes at a time: each starts a turn, and the next waits for it.
const wakes: { text: string; tries: number }[] = []
const WAKE_TRIES = 10

/** Queues `text` for the main chat (once while it waits) and sends it now when no turn runs. */
export function wakeChat($: EngineInterface, text: string): void {
  if (!wakes.some(w => w.text === text)) wakes.push({ text, tries: 0 })
  flushWakes($)
}

/** True while a wake message still waits to be sent. */
export const hasWakes = (): boolean => wakes.length > 0

/** Sends the first waiting message when no main turn runs and no Stop now message is owed; a refused one waits for the next try. */
export function flushWakes($: EngineInterface): void {
  if (wakes.length === 0 || mainTurn !== undefined || stopMessageFor !== undefined || isRestarting()) return
  const next = wakes.shift() as { text: string; tries: number }
  void sendWake($, next)
}

/** Sends one wake message; after a long idle on a big context, a fresh conversation resumed from disk gets it instead (coldwake.ts). */
async function sendWake($: EngineInterface, next: { text: string; tries: number }): Promise<void> {
  const cold = await coldCheck($).catch(() => undefined)
  if (cold !== undefined) {
    freshStart($, cold, next.text)
    return
  }
  await $.prompt.submit({ text: next.text }).catch(() => {
    if (++next.tries < WAKE_TRIES && !wakes.some(w => w.text === next.text)) wakes.unshift(next)
  })
}

// The template's own example line under Open questions (templates/handoff.md).
const TEMPLATE_QUESTION = '- <question> (recommended: <answer>)'
// What Open questions holds when there are none yet: a line for the agent to replace, not an answer.
const NO_QUESTIONS_YET = '- (none yet: fill in each open question with your recommended answer, or write "none" if there really are none)'

const sectionBody = (md: string, title: string): string => {
  const lines = md.split('\n')
  const from = lines.findIndex(l => l.trim().toLowerCase() === `## ${title}`)
  if (from < 0) return ''
  const rest = lines.slice(from + 1)
  const end = rest.findIndex(l => l.startsWith('## '))
  return (end < 0 ? rest : rest.slice(0, end)).join('\n')
}

const running = (state: PlanState): Task[] => {
  const phases = Array.isArray(state.phases) ? state.phases : []
  const tasks = phases.flatMap(p => (Array.isArray(p?.tasks) ? p.tasks : []))
  return tasks.filter(s => s?.status === 'in_progress')
}

/** handoff.md for a plan now: running tasks, the earlier file's open questions, the next action. */
export function handoffFromState(state: PlanState, existing = ''): string {
  const tasks = running(state)
  const flight = tasks.map(s => `- ${s.id} (${s.substep ?? 'no substep recorded'}): ${s.worktree ?? 'no worktree recorded'}`)
  const kept = sectionBody(existing, 'open questions')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l !== '' && l !== TEMPLATE_QUESTION && l !== NO_QUESTIONS_YET && !/^-?\s*none\.?$/i.test(l))
  const next =
    tasks.length > 0
      ? `Continue ${tasks.map(s => s.id).join(', ')} from the recorded substeps: run \`cairn status --json\`, then \`cairn next --json\` and follow the procedure it names.`
      : 'cairn next --json, then follow the procedure it names.'
  return [
    `# Handoff: ${state.slug}`,
    '',
    '## In flight',
    ...(flight.length > 0 ? flight : ['- Nothing in flight.']),
    '',
    '## Open questions',
    ...(kept.length > 0 ? kept : [NO_QUESTIONS_YET]),
    '',
    '## Next action',
    next,
    '',
  ].join('\n')
}

/** Whole minutes since the plan was paused; Infinity when paused.at is missing or unreadable. */
export function pauseAge(state: PlanState, now: number): number {
  const at = Date.parse(state.paused?.at ?? '')
  return Number.isNaN(at) ? Infinity : Math.floor((now - at) / 60_000)
}

const ageText = (minutes: number): string =>
  !Number.isFinite(minutes) ? 'an unknown time' : minutes < 60 ? `${minutes} min` : `${Math.round((minutes / 6)) / 10} h`

const said = (r: { stdout: string; stderr: string }): string => (r.stderr.trim() || r.stdout.trim())

type Plan = { state: PlanState; worktree: string; ready?: Ready; dir?: string }


/** The session's plan from `cairn status --json`; elsewhere, the session's own plan from `status --all` (never a plan it did not work on). */
export async function plan($: EngineInterface): Promise<Plan | string> {
  const r = await cairn($, ['status', '--json'], quick)
  const json = r.json as { state?: PlanState; planWorktree?: string; planDir?: string; ready?: Ready } | undefined
  const all = await cairn($, ['status', '--all', '--json'], quick)
  const rows = Array.isArray(all.json?.plans) ? (all.json.plans as { state: PlanState; worktree?: string; ready?: Ready; dir?: string }[]) : []
  const listed = all.exitCode === 0 ? rows.filter(p => typeof p.state?.slug === 'string') : []
  const own = listed.length === 0 ? undefined : await ownPlan($, listed)
  if (r.exitCode === 0 && json?.state !== undefined && json.planWorktree !== undefined) {
    // The folder's plan, unless the session already works on another: then it is that session's to act on.
    if (own !== undefined && own !== json.state.slug) return `this session works on ${own}, not ${json.state.slug}`
    return { state: json.state, worktree: json.planWorktree, ready: json.ready, dir: json.planDir }
  }
  const picked = listed.find(p => p.state.slug === own)
  if (picked?.worktree === undefined) return `no plan of this session's own here: ${said(r) || 'open Claude Code in a plan worktree'}`
  return { state: picked.state, worktree: picked.worktree, ready: picked.ready, dir: picked.dir }
}

const fail = ($: EngineInterface, message: string): Outcome => {
  $.ui.toast(`cairn: ${message}`)
  return { ok: false, message }
}

/** Writes handoff.md from the plan's state, then runs `cairn pause` (`--now` for mode now). */
export async function pause($: EngineInterface, mode: 'drain' | 'now'): Promise<Outcome> {
  const found = await plan($)
  if (typeof found === 'string') return fail($, found)
  const { state, worktree, dir } = found
  if (state.paused) return fail($, 'the plan is already paused')
  const file = `${dir ?? `${worktree}/docs/cairn/plans/${state.slug}`}/handoff.md`
  const existing = await $.fs.read(file).catch(() => undefined)
  await $.fs.write(file, handoffFromState(state, existing))
  const r = await cairn($, mode === 'now' ? ['pause', '--now'] : ['pause'], { ...quick, cwd: worktree })
  if (r.exitCode !== 0) return fail($, `pause refused: ${said(r)}`)
  $.ui.toast(`cairn: ${r.stdout.trim()}`)
  $.ui.toast(`cairn: ${CLEAR_TIP}`)
  return { ok: true, message: r.stdout.trim() }
}

/** The repo's config text: `.cairn/config.json`, else the legacy `.sdlc/config.json`. */
async function readConfig($: EngineInterface, worktree: string): Promise<string> {
  return await $.fs.read(`${worktree}/.cairn/config.json`).catch(() => $.fs.read(`${worktree}/.sdlc/config.json`))
}

async function freshMinutes($: EngineInterface, worktree: string): Promise<number> {
  try {
    const n = (JSON.parse(await readConfig($, worktree)) as { resumeFreshAfterMinutes?: unknown }).resumeFreshAfterMinutes
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : FRESH_MINUTES
  } catch {
    return FRESH_MINUTES
  }
}

async function runResume($: EngineInterface, args: string[], cwd?: string): Promise<Outcome> {
  const r = await cairn($, args, cwd === undefined ? quick : { ...quick, cwd })
  if (r.exitCode !== 0) return fail($, `resume refused: ${said(r)}`)
  const text = r.stdout.trim()
  $.ui.toast(`cairn: ${text.split('\n')[0]}`)
  return { ok: true, message: text }
}

/** Resumes in place when the pause is fresh; otherwise says to /clear first and offers to resume here anyway. */
export async function resume($: EngineInterface, slug?: string): Promise<Outcome> {
  if (slug !== undefined) return runResume($, ['resume', slug])
  const found = await plan($)
  if (typeof found === 'string') return fail($, found)
  const age = pauseAge(found.state, await $.clock.now())
  if (age < (await freshMinutes($, found.worktree))) return runResume($, ['resume'], found.worktree)
  const answer = await $.ui
    .ask(`Paused ${ageText(age)} ago. For a fresh context run /clear, then /cairn:resume. Resume here anyway?`, [RESUME_HERE, 'Not now'])
    .catch(() => undefined)
  if (answer !== RESUME_HERE) return { ok: false, message: 'Not resumed. Run /clear, then /cairn:resume.' }
  return runResume($, ['resume'], found.worktree)
}

/** Pauses with mode now, then cuts the running turn and tells the model to wind down; with no turn, just pauses. */
export async function stopNow($: EngineInterface): Promise<Outcome> {
  if (stopMessageFor !== undefined) {
    $.ui.toast('cairn: already stopping; waiting for the cut turn to finish')
    return { ok: false, message: 'Already stopping.' }
  }
  const turnId = mainTurn
  if (turnId === undefined) return pause($, 'now')
  // Paused first so the state is right even if the model never winds down; a refusal is toasted and the turn is still cut.
  const paused = await pause($, 'now')
  try {
    await $.turn.abort({ turnId })
  } catch {
    // The turn was already over; nothing to cut.
    return paused
  }
  mainTurn = undefined
  stopMessageFor = turnId
  return { ok: true, message: `${paused.ok ? 'Paused. ' : `${paused.message}. `}Stopped the running turn; Claude will wind down the agents.` }
}

const COMMANDS = [
  { name: 'cairn-pause-now', description: 'Stop the running turn and pause the cairn plan now.', immediate: true },
  { name: 'cairn-pause-mod', description: 'Pause the cairn plan once in-flight work reaches a safe point.' },
  { name: 'cairn-resume-mod', description: 'Resume the paused cairn plan, here or after /clear.', argumentHint: '[plan]' },
] as const

export async function onSessionStart($: EngineInterface, _e: SessionStartInput): Promise<void> {
  for (const spec of COMMANDS) await $.command.register(spec).catch(() => undefined)
}

export function install(on: On): void {
  on('turn.start', async ($, e, next) => {
    await turnStart($, e)
    if (e.agentId === undefined) {
      mainTurn = e.turnId
      // A different turn began, so the cut one will not report in time; the message is dropped.
      if (e.turnId !== stopMessageFor) stopMessageFor = undefined
    }
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    await turnComplete($, e)
    if (e.agentId === undefined) {
      markGitStale()
      await stampTurn($).catch(() => undefined)
      if (e.turnId === mainTurn) mainTurn = undefined
      if (e.turnId === stopMessageFor) {
        stopMessageFor = undefined
        void $.prompt.submit({ text: STOP_NOW_MESSAGE }).catch(() => undefined)
      } else {
        flushWakes($)
      }
    }
    return done
  })
  on('command.run', { command: 'cairn-pause-now' }, async $ => ({ text: await pauseNowCommand($) }))
  on('command.run', { command: 'cairn-resume-mod' }, async ($, e) => ({ text: await resumeCommand($, (e.args ?? '').trim() || undefined) }))
  on('command.run', { command: 'cairn-pause-mod' }, async $ => ({ text: await pauseModCommand($) }))
}

// A failing command becomes a toast and its reason, never a throw (NFR-07).
async function pauseNowCommand($: EngineInterface): Promise<string> {
  try {
    return (await stopNow($)).message
  } catch (err) {
    return fail($, err instanceof Error ? err.message : String(err)).message
  }
}

async function pauseModCommand($: EngineInterface): Promise<string> {
  try {
    return (await pause($, 'drain')).message
  } catch (err) {
    return fail($, err instanceof Error ? err.message : String(err)).message
  }
}

async function resumeCommand($: EngineInterface, slug: string | undefined): Promise<string> {
  try {
    return (await resume($, slug)).message
  } catch (err) {
    return fail($, err instanceof Error ? err.message : String(err)).message
  }
}

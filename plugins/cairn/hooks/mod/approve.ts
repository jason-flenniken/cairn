// FR-02 menu approval of the PRD, the one approval there is, and level changes. The secret that proves the user to
// the CLI lives only here, in memory; only its SHA-256 is on disk, and each use spends it.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, ProcessRunInit } from 'claude-code'
import type { CairnApproveNote, CairnReadBack, CairnRun, CairnView } from '../../types/index.d.ts'
import { cairn } from './cli.ts'
import { IDLE_MS } from './coldwake.ts'
import { commonDir } from './heartbeat.ts'
import { claimPlan, claimRun, hereSlug, isInferred, namedPlan, ownPlan, ownRun, releaseRun } from './own.ts'
import { wakeChat } from './pause.ts'
import { readFor } from './rows.ts'
import { pluginVersion } from './util.ts'

export type Kind = 'prd'
/** A plan's name as the CLI makes it. */
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** `milestone`: the tag approves a milestone run's brief, and `slug` is the run's. */
export type Tag = { kind?: Kind; slug: string; question: string; level?: true; milestone?: true }
export const LEVELS = ['mvp', 'standard', 'polished'] as const
export type Level = (typeof LEVELS)[number]

/** The three level labels the agent's menu and /cairn-level show, by the literal the CLI takes. */
export const LABEL_OF: Record<Level, string> = { mvp: 'MVP', standard: 'Standard', polished: 'Polished' }
/** The literal the CLI takes for each label. */
export const LEVEL_OF_LABEL: Record<string, Level> = Object.fromEntries(LEVELS.map(l => [LABEL_OF[l], l]))

/** A plan's stored level as one of the three, `standard` when absent or unrecognised. */
export const levelOrStandard = (v: unknown): Level => LEVELS.find(l => l === v) ?? 'standard'

// Only a PRD tag is a cairn approval tag: `[cairn:approve plan x]` and `[cairn:override x]` pass through untouched.
const APPROVE_TAG = /\[cairn:approve prd ([^\s\]]+)\]/
const MILESTONE_TAG = /\[cairn:approve milestone ([^\s\]]+)\]/
const LEVEL_TAG = /\[cairn:level ([^\s\]]+)\]/
const READBACK_TAG = /\[cairn:readback ([^\s\]]+)\]/
// How long a child may run: quick reads, and the commands that hold the secret.
const QUICK_MS = 60_000
const CLI_MS = 10 * 60_000
/**
 * How long the PRD question stays open. Its answer sends the whole conversation again, which is cheap only while the
 * prompt cache lasts (about an hour), so the question closes before that.
 */
export const ASK_MS = IDLE_MS - 10 * 60_000
export const NO_ANSWER = 'No answer yet'

/** The cairn tags in a dialog's questions, each with the question text its answer is keyed by. */
export function parseTags(questions: readonly { question?: unknown }[]): Tag[] {
  const tags: Tag[] = []
  for (const { question } of questions) {
    if (typeof question !== 'string') continue
    const approve = APPROVE_TAG.exec(question)
    if (approve) tags.push({ kind: 'prd', slug: approve[1] as string, question })
    const milestone = MILESTONE_TAG.exec(question)
    if (milestone) tags.push({ slug: milestone[1] as string, question, milestone: true })
    const level = LEVEL_TAG.exec(question)
    if (level) tags.push({ slug: level[1] as string, question, level: true })
  }
  return tags
}

/** The level a menu answer names: exactly one of the three labels, optionally marked "(Recommended)". Anything else is none. */
export function levelOfAnswer(answer: unknown): Level | undefined {
  if (typeof answer !== 'string') return undefined
  return LEVEL_OF_LABEL[answer.endsWith(' (Recommended)') ? answer.slice(0, -' (Recommended)'.length) : answer]
}

/** A label starting with "Approve", or free text that opens with an approving word. */
export function isApproveLabel(s: unknown): boolean {
  return typeof s === 'string' && (s.startsWith('Approve') || /^(approve|approved|lgtm|yes)\b/i.test(s))
}

type Asked = { question?: unknown; options?: readonly { label?: unknown }[]; multiSelect?: unknown }

// The read-back question open in the chat, which the pane shows while it is open; null otherwise.
const readBack = atom({ plugin: 'cairn', key: 'readBack' } as const, null as CairnReadBack | null)

// The pane's view atom (same key as pane.tsx's), read for the plan this session works on.
const view = atom({ plugin: 'cairn', key: 'view' } as const, null as CairnView | null)

// How the last approval went, for the pane's card; null while there is nothing to say.
const approveNote = atom({ plugin: 'cairn', key: 'approveNote' } as const, null as CairnApproveNote | null)

/** How the last approval of `slug` went, for its card. */
export async function readApproveNote($: EngineInterface, slug: string): Promise<CairnApproveNote | undefined> {
  const note = await read($, approveNote)
  return note?.slug === slug ? note : undefined
}

/**
 * The plans were read again: a recorded approval has nothing more to say, and a failed one only while its plan still
 * waits. `waiting` is the session's plan when its approval still waits.
 */
export async function settleApproveNote($: EngineInterface, waiting: string | undefined): Promise<void> {
  const note = await read($, approveNote)
  if (note === null || note.state === 'recording' || (note.state === 'failed' && note.slug === waiting)) return
  await update($, approveNote, () => null)
}

/** The open read-back question, for the pane. */
export function readReadBack($: EngineInterface): Promise<CairnReadBack | null> {
  return read($, readBack)
}

/**
 * A one-question dialog tagged `[cairn:readback <slug>]`: its slug, its question, the card (the first option
 * preview, empty when none has one) and its own option labels. Anything else is not a read-back.
 */
export function readBackOf(questions: readonly { question?: unknown; options?: readonly { label?: unknown; preview?: unknown }[] }[]): CairnReadBack | undefined {
  const [q] = questions
  if (questions.length !== 1 || typeof q?.question !== 'string') return undefined
  const tag = READBACK_TAG.exec(q.question)
  if (tag === null) return undefined
  const options = (q.options ?? []).map(o => o.label).filter((l): l is string => typeof l === 'string')
  const card = (q.options ?? []).map(o => o.preview).find((p): p is string => typeof p === 'string' && p !== '') ?? ''
  return { slug: tag[1] as string, question: q.question, card, options }
}

// The open read-back's answer, which a pane press gives; undefined while none is open.
let pressReadBack: ((label: string) => void) | undefined

/** A pane press on the open read-back: answers it with that label when the question offers it. */
export function answerReadBack(label: string): void {
  pressReadBack?.(label)
}

/** A clicked option approves only when its label starts with "Approve" (the model wrote the labels); typed text by isApproveLabel; a multi-select never. */
export function isApproval(answer: unknown, asked: Asked | undefined): boolean {
  if (typeof answer !== 'string' || asked?.multiSelect === true) return false
  return (asked?.options ?? []).some(o => o.label === answer) ? answer.startsWith('Approve') : isApproveLabel(answer)
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Runs `use` with a fresh one-time secret. Its SHA-256 names its own file, <git common dir>/cairn/approver-<hash>
 * (0600), so every use and every session has its own: worktrees share the common dir, and one shared file let
 * one session's approval invalidate another's secret. The CLI deletes the file when it spends it; this removes
 * one the CLI never reached.
 */
async function withSecret<T>($: EngineInterface, cwd: string, use: (secret: string) => Promise<T>): Promise<T> {
  const secret = hex(crypto.getRandomValues(new Uint8Array(32)))
  const digest = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))))
  const file = `${await commonDir($, cwd)}/cairn/approver-${digest}`
  await $.fs.write(file, digest)
  try {
    await $.process.run(['chmod', '600', file], { timeoutMs: QUICK_MS })
    return await use(secret)
  } finally {
    await $.process.run(['rm', '-f', file], { timeoutMs: QUICK_MS }).catch(() => undefined)
  }
}

const quick: ProcessRunInit = { timeoutMs: QUICK_MS }

/** Runs cli/bin/cairn in `cwd` with a one-time secret in its env; the timeout bounds how long the secret lives. */
function cairnWithSecret($: EngineInterface, args: string[], cwd: string): Promise<CairnRun> {
  return withSecret($, cwd, s => {
    const init: ProcessRunInit = { cwd, env: { CAIRN_APPROVER: s }, timeoutMs: CLI_MS }
    return cairn($, args, init)
  })
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

export type PlanState = { slug?: string; stage?: string; milestone?: string; approvals?: Record<string, unknown> }
type PlanRow = { state?: PlanState; worktree?: string; ready?: { kind?: string }; readyError?: string }

/** The plans to look `slugs` up in (`readFor`), or why they could not be read. */
async function planRows($: EngineInterface, slugs: readonly string[] = []): Promise<{ rows: PlanRow[]; why?: undefined } | { rows?: undefined; why: string }> {
  return (await readFor($, slugs)) as { rows: PlanRow[] } | { why: string }
}

/** Why this session may not act on plan `slug`: it is not the session's own plan. Undefined when it is. */
async function notOwn($: EngineInterface, rows: PlanRow[], slug: string, what: string): Promise<string | undefined> {
  const own = await ownPlan($, rows)
  if (own === slug) return undefined
  return own === undefined
    ? `cairn: this session has no plan of its own yet, so ${what} on ${slug} was not done; do it from that plan's session.`
    : `cairn: this session works on ${own}, so ${what} on ${slug} was not done; do it from ${slug}'s own session.`
}

/**
 * True when the CLI's status shows the PRD approved on plan `slug`. A PRD edited after its approval keeps its
 * approval entry but waits again (its row is ready for 'prd'), so it does not count as approved.
 */
function isApproved(rows: PlanRow[], slug: string, kind: Kind): boolean {
  const row = rows.find(p => p.state?.slug === slug)
  return Boolean(row?.state?.approvals?.[kind]) && row?.ready?.kind !== kind
}

// Open tagged dialogs, by `${kind} ${slug}`: each entry is told when its stop is approved from elsewhere.
const watchers = new Map<string, Set<() => void>>()

// AskUserQuestion dialogs open now: the plan's active time stops while one waits on the person.
let openDialogs = 0

export const isDialogOpen = () => openDialogs > 0

/** True while an open dialog asks for exactly this stop's approval. */
export const isAskedInChat = (kind: Kind, slug: string) => watchers.has(`${kind} ${slug}`)

/** Tells every open dialog waiting on this stop that it has an approval on record. */
function fireApproved(kind: Kind, slug: string): void {
  for (const tell of [...(watchers.get(`${kind} ${slug}`) ?? [])]) tell()
}

/**
 * Approves `kind` on plan `slug` with the secret, or says why not: the one approval path, shared by
 * the menu answer, the pane's Approve button and /cairn-approve. Each attempt gets its own one-time secret.
 * Only a stop the CLI reports ready is approved. A stop already approved says nothing (undefined), so a second pass is silent.
 * `from` names where an approval came from when it was not the chat's own menu answer ("the pane", "/cairn-approve"):
 * the person reads the outcome then, not the model. With `wakes`, the chat is not waiting on the approval, so a
 * recorded one sends it a message to carry on.
 * The pane's card says how it goes, and keeps the reason when nothing was recorded.
 */
export async function approveAs($: EngineInterface, slug: string, asked: Kind, from?: string, wakes = from !== undefined): Promise<string | undefined> {
  await update($, approveNote, () => ({ slug, state: 'recording' as const }))
  const said = await approveNow($, slug, asked, from, wakes).catch((err: unknown) => `cairn: ${slug} ${asked} approval failed: ${message(err)}`)
  await update($, approveNote, () => (isRecorded(slug, said) ? { slug, state: 'recorded' as const } : { slug, state: 'failed' as const, text: said }))
  return said
}

/** True for what `approveAs` answers when the approval is on record: nothing (it was already), or the CLI's own line. Its refusals use other prefixes. */
export const isRecorded = (slug: string, said: string | undefined): boolean => said === undefined || said.startsWith(`cairn: ${slug}: `)

async function approveNow($: EngineInterface, slug: string, asked: Kind, from: string | undefined, wakes: boolean): Promise<string | undefined> {
  const { rows, why } = await planRows($, [slug])
  if (rows === undefined) return `cairn: ${why}, so nothing was approved.`
  const row = rows.find(p => p.state?.slug === slug)
  if (row?.state === undefined) return `cairn: no plan "${slug}", so nothing was approved.`
  // The name goes into a message for the chat and onto the card: only a plain one, so nothing else can ride in it.
  if (!SLUG.test(slug)) return 'cairn: the plan name is not a plain slug, so nothing was approved.'
  const kind = asked
  const other = await notOwn($, rows, slug, `the ${kind} approval`)
  if (other !== undefined) return other
  if (row.worktree === undefined) return `cairn: plan "${slug}" is not checked out, so nothing was approved.`
  if (row.ready?.kind !== kind) {
    if (isApproved(rows, slug, kind)) {
      fireApproved(kind, slug)
      return undefined
    }
    if (row.readyError !== undefined) return `cairn: plan "${slug}" could not be checked for ${kind} approval (${row.readyError}), so nothing was approved.`
    return `cairn: plan "${slug}" is not waiting for ${kind} approval, so nothing was approved.`
  }
  const ran = await cairnWithSecret($, ['approve', kind], row.worktree).catch((err: unknown) => message(err))
  if (typeof ran === 'string') return `cairn: ${slug} ${kind} approval failed: ${ran}`
  const said = `${ran.stdout}${ran.stderr}`.trim()
  if (ran.exitCode !== 0) {
    // A menu answer and a pane press on one stop both pass the ready check; the one that lands second is refused
    // although the stop is approved. That is not a refusal to report.
    if (isApproved((await planRows($, [slug])).rows ?? [], slug, kind)) {
      fireApproved(kind, slug)
      return undefined
    }
    // The CLI found no proof from this session's cairn: the likely cause is an outdated cairn in this session,
    // not anything the user can fix in a terminal.
    if (said.includes('has no proof that one did')) {
      // A pane press or /cairn-approve shows the person a toast: no instruction meant for the model there.
      if (from !== undefined) return `cairn: ${slug} ${kind} approval was not recorded: this session's cairn (version ${(await pluginVersion($)) ?? 'unknown'}) looks outdated. Restart the session and approve again.`
      return `cairn: ${slug} ${kind} approval was not recorded: the CLI got no proof from this session's cairn (version ${(await pluginVersion($)) ?? 'unknown'}). This usually means the session runs an outdated cairn: restart the session, then ask the approval menu again. Do not send the user to the terminal.`
    }
    return `cairn: ${slug} ${kind} approval refused: ${said}`
  }
  fireApproved(kind, slug)
  if (wakes) {
    wakeChat($, `cairn: the PRD approval for ${slug} is recorded (from ${from}). Continue the plan: run cairn next in its worktree.`)
  }
  return `cairn: ${slug}: ${said}`
}

/**
 * Sets plan `slug` to `level` with a one-time secret, through the same secret path as approvals.
 * The CLI decides what is allowed (no lower once a task started, not while paused, not at ship); its refusal is the answer.
 */
export async function levelAs($: EngineInterface, slug: string, level: Level): Promise<string> {
  const { rows, why } = await planRows($, [slug])
  if (rows === undefined) return `cairn: ${why}, so the level was not changed.`
  const row = rows.find(p => p.state?.slug === slug)
  if (row?.state === undefined) return `cairn: no plan "${slug}", so the level was not changed.`
  const other = await notOwn($, rows, slug, 'the level change')
  if (other !== undefined) return other
  if (row.worktree === undefined) return `cairn: plan "${slug}" is not checked out, so the level was not changed.`
  const ran = await cairnWithSecret($, ['level', level], row.worktree).catch((err: unknown) => message(err))
  if (typeof ran === 'string') return `cairn: ${slug} level change failed: ${ran}`
  const said = `${ran.stdout}${ran.stderr}`.trim()
  return ran.exitCode !== 0 ? `cairn: ${slug} level change refused: ${said}` : `cairn: ${slug}: ${said}`
}

/**
 * Approves the brief of milestone run `slug` with a one-time secret: the one approval of the run, which stands in for
 * the PRD approval of each of its plans. The CLI decides what is allowed (the run exists, its brief is unchanged);
 * its refusal is the answer. A run belongs to no plan, so any session in the repo may carry the user's answer.
 */
export async function milestoneAs($: EngineInterface, slug: string): Promise<string> {
  const cwd = await $.session.cwd().catch(() => undefined)
  if (cwd === undefined) return `cairn: the ${slug} brief was not approved: this session has no folder to run cairn in.`
  const ran = await cairnWithSecret($, ['milestone', 'approve', slug], cwd).catch((err: unknown) => message(err))
  if (typeof ran === 'string') return `cairn: ${slug} brief approval failed: ${ran}`
  const said = `${ran.stdout}${ran.stderr}`.trim()
  return ran.exitCode !== 0 ? `cairn: ${slug} brief approval refused: ${said}` : `cairn: ${slug}: ${said}`
}

export const ALREADY_APPROVED = 'Already approved from the pane'

// The cairn program as a command word (`cairn …`, `…/bin/cairn …`), not a folder named cairn in a path.
const RUNS_CAIRN = /(^|[\s;&|(])(\S*\/)?cairn(\s|$)/

// `cairn milestone <sub> [<arg>]`: page, status, next, approve and pr name the run; start, land and hold name a plan and
// the run only with --run.
const MILESTONE_CMD = /(^|[\s;&|(])(\S*\/)?cairn\s+milestone(?:\s+(new|page|status|next|approve|start|launch|wait|land|hold|pr))?(?:\s+([a-z0-9][a-z0-9-]*))?/
const RUN_FLAG = /--run[\s=]+([a-z0-9][a-z0-9-]*)/

/** The run a `cairn milestone` command works on, as the CLI resolves it; undefined for any other command. */
async function runOfCommand($: EngineInterface, command: string): Promise<string | undefined> {
  const m = MILESTONE_CMD.exec(command)
  if (m === null) return undefined
  const sub = m[3] ?? 'status'
  const named = ['page', 'status', 'next', 'approve', 'wait', 'pr'].includes(sub) ? m[4] : RUN_FLAG.exec(command)?.[1]
  const r = await cairn($, ['milestone', 'status', ...(named === undefined ? [] : [named]), '--json'], quick)
  const slug = (r.json as { slug?: unknown } | undefined)?.slug
  return r.exitCode === 0 && typeof slug === 'string' ? slug : undefined
}

/**
 * A `cairn milestone` command makes its run the one the session drives; any other cairn command makes the one plan
 * whose worktree it names the session's own, when it has none yet.
 */
async function bindFromCommand($: EngineInterface, command: string): Promise<void> {
  if (MILESTONE_CMD.test(command)) {
    // A session in a plan's worktree runs that plan, never the run: a plan's own session may look at its run.
    if (hereSlug((await planRows($)).rows ?? [], await $.session.cwd().catch(() => '')) !== undefined) return
    const run = await runOfCommand($, command)
    if (run !== undefined) await claimRun($, run)
    return
  }
  // A command with no path names no worktree; it runs in the session's folder, which counts only while that is
  // how the session got its plan: no status read for it otherwise.
  const isHere = !command.includes('/')
  if (isHere && !(await isInferred($)) && (await ownRun($)) === undefined) return
  const { rows } = await planRows($)
  if (rows === undefined) return
  const slug = isHere ? hereSlug(rows, await $.session.cwd().catch(() => '')) : namedPlan(rows, command)
  if (slug === undefined) return
  // A plan outside the run the session drives ends that drive: the session has moved on to its own plan.
  const run = await ownRun($)
  if (run !== undefined && rows.find(r => r.state?.slug === slug)?.state?.milestone !== run) await releaseRun($)
  await claimPlan($, slug, rows)
}

// The whole message is an approval and nothing else: "approve, but change X" is not one.
const TYPED_APPROVAL = /^\s*(approve|approved|lgtm)[.!]?\s*$/i

/**
 * A message the person typed that only says "approve" while this session's plan waits on its PRD is the approval:
 * it is recorded before the message goes on, so no menu has to ask again. The message itself carries the chat on.
 */
export async function approveTyped($: EngineInterface, text: string): Promise<void> {
  if (!TYPED_APPROVAL.test(text)) return
  const v = await read($, view)
  const slug = v?.here
  const ready = v?.plans.find(p => p.state.slug === slug)?.ready
  if (slug === undefined || ready === undefined) return
  const said = await approveAs($, slug, ready.kind, 'your message', false)
  if (said !== undefined) $.ui.toast(said)
}

export function install(on: On): void {
  // A cairn command the session runs in a plan's worktree makes that plan the session's own, if it has none yet.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId === undefined && (ran as { deny?: unknown }).deny === undefined && RUNS_CAIRN.test(e.command)) await bindFromCommand($, e.command).catch(() => undefined)
    return ran
  })

  // No deny catch (NFR-02): a hook that fails is skipped, and the user's answer goes on as it was.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    // A malformed payload is not ours to read: it goes through untouched (FR-18).
    if (!Array.isArray(e.questions)) return next(e)
    // A question made only of approval tags is answered here, not shown, once its stops show approved:
    // now, or while the dialog is open (the pane button or /cairn-approve). This reports an approval that
    // exists; it records none. A subagent's, an untagged or a mixed dialog is left alone.
    let early: Promise<void> | undefined
    // The same question closes by itself after ASK_MS, with nothing approved.
    let late: Promise<void> | undefined
    let closing: { cancel: () => void } | undefined
    let stopWatching = () => {}
    const answeredEarly = () => ({ result: { questions: e.questions, answers: Object.fromEntries(asked.map(t => [t.question, ALREADY_APPROVED])) } as never })
    const asked = e.agentId === undefined ? parseTags(e.questions) : []
    const rows = asked.length > 0 ? (await planRows($, asked.filter(t => !t.milestone).map(t => t.slug))).rows : undefined
    // A session with no plan of its own yet takes the plan its first tagged question names, before it shows,
    // so the pane shows that plan's stop while the question is open.
    // A plan of a run is approved by its brief, never by a PRD question: asking one ends any drive of a run.
    if (asked.some(t => t.kind === 'prd')) await releaseRun($)
    if (rows !== undefined) for (const tag of asked) if (!tag.milestone) await claimPlan($, tag.slug, rows)
    for (const tag of asked) if (tag.milestone) await claimRun($, tag.slug)
    if (asked.length > 0 && asked.length === e.questions.length && asked.every(t => t.kind !== undefined)) {
      if (rows !== undefined && asked.every(t => isApproved(rows, t.slug, t.kind as Kind))) return answeredEarly()
      const waiting = new Set(asked.filter(t => rows === undefined || !isApproved(rows, t.slug, t.kind as Kind)).map(t => `${t.kind} ${t.slug}`))
      early = new Promise<void>(resolve => {
        const tells = [...waiting].map(key => {
          const tell = () => {
            waiting.delete(key)
            if (waiting.size === 0) resolve()
          }
          const set = watchers.get(key) ?? new Set()
          set.add(tell)
          watchers.set(key, set)
          return { key, tell }
        })
        stopWatching = () => {
          for (const { key, tell } of tells) {
            watchers.get(key)?.delete(tell)
            if (watchers.get(key)?.size === 0) watchers.delete(key)
          }
        }
      })
    }
    // A read-back question in the main session shows in the pane while it is open, and a press there answers it
    // with one of the question's own labels. It records nothing: the model records the card after a yes.
    const rb = e.agentId === undefined ? readBackOf(e.questions) : undefined
    let mine: ((label: string) => void) | undefined
    const pressed = rb === undefined
      ? undefined
      : new Promise<string>(resolve => {
          mine = label => {
            if (rb.options.includes(label)) resolve(label)
          }
          pressReadBack = mine
        })
    if (rb !== undefined) await update($, readBack, () => rb)
    if (early !== undefined) {
      late = new Promise<void>(resolve => {
        closing = $.clock.after(ASK_MS, resolve)
      })
    }
    // Answers the model wrote into its own call are not the user's: read them before the dialog runs.
    const prefilled = { ...(e as { answers?: Record<string, unknown> }).answers }
    let ran: Awaited<ReturnType<typeof next>>
    openDialogs++
    try {
      const shown = next(e)
      const elsewhere = [early?.then(() => ({ by: 'approval' }) as const), late?.then(() => ({ by: 'time' }) as const), pressed?.then(label => ({ by: 'press', label }) as const)]
        .filter(p => p !== undefined)
      if (elsewhere.length === 0) ran = await shown
      else {
        // If the stop is approved, or the read-back answered, elsewhere first, the open dialog is abandoned: its
        // later outcome is not ours.
        shown.catch(() => undefined)
        const won = await Promise.race([shown, ...elsewhere])
        if ('by' in won) {
          // The dialog is still open under its question: say where the answer came from. A dialog that has
          // already closed refuses the line; that is no reason to fail the answer.
          try {
            await $.ui.toast(won.by === 'approval' ? 'Approved in the pane' : won.by === 'press' ? 'Answered in the pane' : 'cairn: the PRD question closed with no answer. Approve in the pane, or reply "approve", when you are ready.')
          } catch {
            // The question closed first; the answer below still stands.
          }
          if (won.by === 'approval') return answeredEarly()
          if (won.by === 'time') {
            return {
              result: { questions: e.questions, answers: Object.fromEntries(asked.map(t => [t.question, NO_ANSWER])) } as never,
              context: asked.map(t => `cairn: ${t.slug} ${t.kind} not approved: nobody answered for ${ASK_MS / 60_000} minutes, so the question was closed. The pane's Approve button still works.`),
            }
          }
          return { result: { questions: e.questions, answers: { [(rb as CairnReadBack).question]: won.label } } as never }
        }
        ran = won
      }
    } finally {
      openDialogs--
      closing?.cancel()
      stopWatching()
      if (rb !== undefined) {
        if (pressReadBack === mine) pressReadBack = undefined
        await update($, readBack, cur => (cur?.question === rb.question ? null : cur))
      }
    }
    // A dismissed or failed dialog answered nothing; a subagent's is not the user's menu.
    if (ran.deny !== undefined || ran.isError || e.agentId !== undefined) return ran
    const tags = parseTags(e.questions)
    if (tags.length === 0) return ran
    const result = ran.result as { answers?: Record<string, unknown>; afkTimeoutMs?: number } | undefined
    const answers = result?.answers ?? {}
    const notes: string[] = []
    const judged = new Set<string>()
    const skips = new Map<string, string>()
    for (const tag of tags) {
      if (tag.milestone) {
        // A brief approval is the user's answer only: the same checks as a PRD approval.
        if (judged.has(`milestone ${tag.slug}`)) continue
        const why = tag.question in prefilled
          ? 'the answer came from the model\'s call, not from you'
          : result?.afkTimeoutMs !== undefined
            ? 'the dialog answered itself while you were away'
            : !isApproval(answers[tag.question], (e.questions as readonly Asked[]).find(q => q.question === tag.question))
              ? 'the answer was not "Approve"'
              : undefined
        if (why !== undefined) {
          notes.push(`cairn: ${tag.slug} brief not approved: ${why}.`)
          continue
        }
        judged.add(`milestone ${tag.slug}`)
        const outcome = await milestoneAs($, tag.slug)
        $.ui.toast(outcome)
        notes.push(outcome)
        continue
      }
      if (tag.level) {
        // A level menu is the user's answer only: the same checks as an approval, and only the three labels.
        const asked = (e.questions as readonly Asked[]).find(q => q.question === tag.question)
        const level = levelOfAnswer(answers[tag.question])
        const why = tag.question in prefilled
          ? 'the answer came from the model\'s call, not from you'
          : result?.afkTimeoutMs !== undefined
            ? 'the dialog answered itself while you were away'
            : asked?.multiSelect === true
              ? 'it was a multi-select question'
              : undefined
        if (level === undefined || judged.has(`level ${tag.slug}`)) continue
        if (why !== undefined) {
          notes.push(`cairn: level of ${tag.slug} not changed: ${why}.`)
          continue
        }
        judged.add(`level ${tag.slug}`)
        const outcome = await levelAs($, tag.slug, level)
        $.ui.toast(outcome)
        notes.push(outcome)
        continue
      }
      if (tag.kind === undefined) continue
      // One stop is approved once per dialog, however many questions carry its tag (FR-15).
      if (judged.has(`${tag.kind} ${tag.slug}`)) continue
      const skipped = (why: string) => {
        if (!skips.has(`${tag.kind} ${tag.slug}`)) skips.set(`${tag.kind} ${tag.slug}`, why)
      }
      if (tag.question in prefilled) skipped('the answer came from the model\'s call, not from you')
      else if (result?.afkTimeoutMs !== undefined) skipped('the dialog answered itself while you were away')
      else if (!isApproval(answers[tag.question], (e.questions as readonly Asked[]).find(q => q.question === tag.question))) {
        skipped('the answer was not "Approve"')
      }
      else {
        // Judged only once an approval is attempted, so a Revise on one tag does not block an Approve on another.
        judged.add(`${tag.kind} ${tag.slug}`)
        const outcome = await approveAs($, tag.slug, tag.kind)
        if (outcome === undefined) continue
        $.ui.toast(outcome)
        notes.push(outcome)
      }
    }
    // One note per stop that never reached an approval attempt, however many of its questions were skipped (FR-11).
    for (const [key, why] of skips) if (!judged.has(key)) notes.push(`cairn: ${key.split(' ')[1]} ${key.split(' ')[0]} not approved: ${why}.`)
    return notes.length === 0 ? ran : { ...ran, context: [...(ran.context ?? []), ...notes] }
  })
}

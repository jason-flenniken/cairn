// The approval card (FR-11..FR-14): shown only while the CLI says the document is ready, with
// Read all and Approve. A press is the approval; only a /cairn-approve nobody typed is confirmed first.
// Also the read-back card, shown while the read-back question is open in the chat.
import type { EngineInterface } from 'claude-code'
import type { CairnPlanRow, CairnReadBack, CairnReady } from '../../types/index.d.ts'
import { answerReadBack, approveAs, isAskedInChat, isRecorded, LABEL_OF, levelAs, LEVEL_OF_LABEL, LEVELS, readApproveNote, SLUG, type Kind, type Level } from './approve.ts'
import { openDoc } from './doc.tsx'
import { isAsking, type Ui } from './header.tsx'
import { act, clean, viewPress } from './util.ts'

export const DOC_NAME = { prd: 'PRD' } as const

const APPROVE = 'Approve'

const confirmQuestion = (kind: Kind, slug: string) => `Approve the ${DOC_NAME[kind]} of plan ${slug}?`

/** For an approval the person did not start themselves: confirms with fixed wording, then approves through the shared secret path. */
export async function confirmAndApprove($: EngineInterface, slug: string, kind: Kind, from: string): Promise<string | undefined> {
  // The slug is the only plan text in the question, and only when it is a plain slug: no tag can ride in.
  if (!SLUG.test(slug)) return 'cairn: the plan name is not a plain slug, so nothing was approved.'
  // $.ui.ask answers only a label, so a dialog that answered itself while the user was away can't be told
  // apart here. Cancel comes first, so a dialog that takes its first option approves nothing.
  const answer = await $.ui.ask(confirmQuestion(kind, slug), ['Cancel', APPROVE]).catch(() => undefined)
  if (answer !== APPROVE) return 'cairn: not approved; nothing was recorded.'
  return approveAs($, slug, kind, from)
}

/** The labels the CLI would accept as a target: not the level the plan is at, and none lower once a task has started. */
export function levelChoices(current: Level, hasStarted: boolean): string[] {
  const at = LEVELS.indexOf(current)
  return LEVELS.filter((l, i) => i !== at && !(hasStarted && i < at)).map(l => LABEL_OF[l])
}

/** Asks which level, with fixed wording, then sets it through the shared secret path. */
export async function confirmAndSetLevel($: EngineInterface, slug: string, current: Level, hasStarted: boolean): Promise<string> {
  // The slug is the only plan text in the question, and only when it is a plain slug: no tag can ride in.
  if (!SLUG.test(slug)) return 'cairn: the plan name is not a plain slug, so the level was not changed.'
  const choices = levelChoices(current, hasStarted)
  if (choices.length === 0) return `cairn: ${slug} is at ${LABEL_OF[current]} and nothing else can be chosen now; the level was not changed.`
  // Cancel comes first, so a dialog that takes its first option changes nothing.
  const answer = await $.ui.ask(`Change the depth level of plan ${slug}?`, ['Cancel', ...choices]).catch(() => undefined)
  const level = typeof answer === 'string' && choices.includes(answer) ? LEVEL_OF_LABEL[answer] : undefined
  if (level === undefined) return 'cairn: the level was not changed.'
  return levelAs($, slug, level)
}

// Approvals a press started that have not finished: a second press meanwhile adds nothing.
const pressing = new Set<string>()

/**
 * A pane Approve: the press is the approval. While the agent's question asks for this same stop, that question closes
 * as approved and the chat goes on by itself; otherwise the chat gets a message to carry on.
 * Resolves true when the stop is approved, including one approved already; false for a refusal.
 */
export async function approvePress($: EngineInterface, slug: string, kind: Kind): Promise<boolean> {
  const key = `${kind} ${slug}`
  if (pressing.has(key)) return false
  pressing.add(key)
  try {
    const said = await approveAs($, slug, kind, 'the pane', !isAskedInChat(kind, slug))
    if (said !== undefined) $.ui.toast(said)
    return isRecorded(slug, said)
  } finally {
    pressing.delete(key)
  }
}

/** How the approval of `slug` is going, for its card and the doc viewer. `isSettled` while it is under way or done: no button then. */
export async function approveLine($: EngineInterface, ui: Ui, slug: string) {
  const { Text } = ui
  const note = await readApproveNote($, slug)
  if (note === undefined) return { line: false as const, isSettled: false }
  if (note.state === 'failed') {
    return { line: <Text key="approve:note" color="red" wrap="wrap">{`Not approved: ${clean(note.text ?? '').replace(/^cairn: /, '')}`}</Text>, isSettled: false }
  }
  return { line: <Text key="approve:note" color="green">{note.state === 'recording' ? 'Recording your approval…' : 'Approved'}</Text>, isSettled: true }
}

/** The card for the stop waiting on the person; inline, one row with Approve. Read all opens the doc viewer. */
export async function approvalCard($: EngineInterface, ui: Ui, slug: string, ready: CairnReady, isInline: boolean) {
  const { Box, Button, Markdown, Text } = ui
  const { line, isSettled } = await approveLine($, ui, slug)
  return (
    <Box key="waiting" flexDirection={isInline ? 'row' : 'column'} gap={1} borderStyle={isInline ? undefined : 'round'} borderColor="yellow" paddingX={isInline ? 0 : 1}>
      {isInline
        ? <Text bold color="yellow">{`Waiting on you: ${ready.kind} approval`}</Text>
        : <Button key="approval" plain onPress={() => act($, () => viewPress($))}><Text bold color="yellow">{`Waiting on you: ${ready.kind} approval`}</Text></Button>}
      {!isInline && ready.page !== undefined && <Text key="page" wrap="wrap">{`Visual brief, to open in a browser: ${clean(ready.page)}`}</Text>}
      {!isInline && ready.copy !== undefined && <Text key="copy" wrap="wrap">{`Private copy: ${clean(ready.copy)}`}</Text>}
      {!isInline && <Markdown key="summary" text={ready.summary} />}
      <Box key="approval:buttons" flexDirection="row" gap={1}>
        {!isInline && (
          <Button key="readall" label="Read all" onPress={() => act($, () => openDoc($, 'cairn', { file: ready.file, title: `${DOC_NAME[ready.kind]}: ${slug}`, kind: ready.kind }))} />
        )}
        {!isSettled && <Button key="approve" label="Approve" variant="primary" onPress={() => act($, () => approvePress($, slug, ready.kind))} />}
        {isSettled && line}
      </Box>
      {!isSettled && !isInline && line}
    </Box>
  )
}

/**
 * The read-back question open in the chat: the card and one button per option of the question, each answering
 * it with that label; inline, one row with the buttons.
 */
export function readBackCard(ui: Ui, rb: CairnReadBack, isInline: boolean) {
  const { Box, Button, Text } = ui
  const buttons = (
    <Box key="readback:buttons" flexDirection="row" gap={1}>
      {rb.options.map((label, i) => (
        <Button key={`readback:${i}`} label={label} variant={i === 0 ? 'primary' : undefined} onPress={() => answerReadBack(label)} />
      ))}
    </Box>
  )
  return (
    <Box key="readback" flexDirection={isInline ? 'row' : 'column'} gap={1} borderStyle={isInline ? undefined : 'round'} borderColor="yellow" paddingX={isInline ? 0 : 1}>
      <Text bold color="yellow">Waiting on you: read-back</Text>
      {!isInline && <Text key="card">{rb.card === '' ? 'The card is in the chat question.' : rb.card}</Text>}
      {buttons}
    </Box>
  )
}

/** The most waiting plans the seven-row inline pane lists; the rest are counted in its other-plans line. */
export const INLINE_WAITING = 2

/**
 * The Waiting on you block: one entry per plan in `rows` (other plans that want the person). It never approves:
 * each plan is approved in its own session, so sessions on different plans never act on each other's. A plan with a
 * document ready gets Open (the doc viewer, read only). A plan asking in its own session shows its name and the
 * worktree to go to. Inline, one row per plan, as the viewer is not drawn there.
 */
export function waitingBlock($: EngineInterface, ui: Ui, rows: CairnPlanRow[], isInline: boolean) {
  const { Box, Button, Text } = ui
  if (rows.length === 0) return false
  if (isInline) {
    return rows.slice(0, INLINE_WAITING).map(r => {
      const slug = r.state.slug
      const title = clean(r.state.title ?? slug)
      const ready = r.ready
      return ready === undefined
        ? <Text key={`waiting:${slug}`} color="yellow" wrap="truncate-end">{`${title}: waiting for you in its session`}</Text>
        : <Text key={`waiting:${slug}`} color="yellow" wrap="truncate-end">{`${title} · ${DOC_NAME[ready.kind]} approval, in its session`}</Text>
    })
  }
  return (
    <Box key="waiting:others" flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
      <Text bold color="yellow">Waiting on you</Text>
      {rows.map(r => {
        const slug = r.state.slug
        const title = clean(r.state.title ?? slug)
        const ready = r.ready
        if (ready === undefined) {
          return (
            <Box key={`waiting:${slug}`} flexDirection="column">
              <Text wrap="truncate-end">{isAsking(r) ? `${title}: waiting for you in its session` : title}</Text>
              {r.worktree !== undefined && <Text dimColor wrap="truncate-end">{clean(r.worktree)}</Text>}
            </Box>
          )
        }
        return (
          <Box key={`waiting:${slug}`} flexDirection="column">
            <Text wrap="truncate-end">{`${title} · ${DOC_NAME[ready.kind]} approval, in its session`}</Text>
            <Box flexDirection="row" gap={1}>
              <Button key={`open:${slug}`} label="Open" onPress={() => act($, () => openDoc($, 'cairn', { file: ready.file, title: `${DOC_NAME[ready.kind]}: ${slug}`, kind: ready.kind }))} />
            </Box>
          </Box>
        )
      })}
    </Box>
  )
}

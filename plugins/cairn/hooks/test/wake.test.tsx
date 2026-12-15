import { describe, expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { ASK_MS, NO_ANSWER } from '../mod/approve.ts'
import { IDLE_MS } from '../mod/coldwake.ts'
import { command, drawn, mount, plan, ready, row, start, STATE, task, until, world, WT } from './world.tsx'

const SHIP = row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))
const VERSION = '0.22.1'

/** The prompts sent to the chat. */
function chat(on: On) {
  const w = { sent: [] as string[] }
  on('prompt.submit', (_$, e) => {
    w.sent.push(e.text)
    return { text: e.text }
  })
  return w
}

const WAKE = 'cairn: the PRD approval for shop is recorded (from the pane). Continue the plan: run cairn next in its worktree.'

describe('a pane approval wakes the chat', () => {
  test('sends one message when no turn runs', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [SHIP] })
    const c = chat(on)
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'approve' })
    await until(clock, () => ran('approve').length > 0 && c.sent.length > 0)
    expect(c.sent).toEqual([WAKE])
    await clock.advance(10_000)
    expect(c.sent).toEqual([WAKE])
    expect(w.toasts.join('\n')).toMatch(/prd approved/)
    await ui.unmount()
  })

  test('while a turn runs it waits, and goes out once when that turn completes', async ($, on) => {
    const { ran, clock } = world(on, { rows: [SHIP] })
    const c = chat(on)
    await start($, WT)
    const ui = await mount($, 'terminal')
    await $.turn.start({ text: 'go', turnId: 'turn-1' })
    await ui.press({ key: 'approve' })
    await until(clock, () => ran('approve').length > 0)
    await clock.advance(6_000)
    expect(c.sent).toEqual([])
    await $.turn.complete({ turnId: 'turn-1', reason: 'answer', answer: 'done' } as never)
    await until(clock, () => c.sent.length > 0)
    expect(c.sent).toEqual([WAKE])
    await ui.unmount()
  })

  test('/cairn-approve says where it came from, and sends once the command has returned', async ($, on) => {
    const { ran, clock } = world(on, { rows: [SHIP] })
    const c = chat(on)
    await start($, WT)
    await command($, 'cairn-approve')
    expect(ran('approve')).toEqual([['approve', 'prd']])
    // The engine refuses a submit made from the command's own hook, so it goes out on a later poll, once.
    await clock.advance(6_000)
    expect(c.sent).toEqual([WAKE.replace('the pane', '/cairn-approve')])
  })

  test('the chat\'s own menu answer sends nothing', async ($, on) => {
    const { ran, clock } = world(on, { rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))] })
    const c = chat(on)
    await start($, WT)
    const q = 'Approve the PRD? [cairn:approve prd shop]'
    await $.tool.call({
      tool: 'AskUserQuestion',
      questions: [{ question: q, header: 'cairn', multiSelect: false, options: [{ label: 'Approve', description: 'ok' }, { label: 'Revise', description: 'no' }] }],
    } as never)
    expect(ran('approve')).toEqual([['approve', 'prd']])
    await clock.advance(10_000)
    expect(c.sent).toEqual([])
  })
})

describe('a typed "approve" is the approval', () => {
  const typed = ($: any, text: string, kind = 'composer') => $.prompt.submit({ text, origin: { kind, ...(kind === 'plugin' ? { name: 'other' } : {}) } })

  test('it is recorded before the message goes on, with no dialog and no second message', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [SHIP] })
    const c = chat(on)
    await start($, WT)
    await clock.advance(2_000)
    await typed($, 'Approve.')
    expect(ran('approve')).toEqual([['approve', 'prd']])
    expect(w.asked).toEqual([])
    await clock.advance(6_000)
    expect(c.sent).toEqual(['Approve.'])
  })

  test('a longer message, or one from anything but the person, approves nothing', async ($, on) => {
    const { ran, clock } = world(on, { rows: [SHIP] })
    const c = chat(on)
    await start($, WT)
    await clock.advance(2_000)
    await typed($, 'approve, but change the freeze wording')
    await typed($, 'yes')
    await typed($, 'approve', 'plugin')
    await typed($, 'approve', 'peer')
    await $.prompt.submit({ text: 'approve' })
    expect(ran('approve')).toEqual([])
    expect(c.sent).toHaveLength(5)
  })

  test('with nothing waiting it is only a message', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [row(plan({ stage: 'execute' }), WT)] })
    const c = chat(on)
    await start($, WT)
    await clock.advance(2_000)
    await typed($, 'approve')
    expect(ran('approve')).toEqual([])
    expect(w.toasts).toEqual([])
    expect(c.sent).toEqual(['approve'])
  })
})

describe('the PRD question closes by itself', () => {
  const q = 'Approve the PRD? [cairn:approve prd shop]'
  const ask = ($: any, question = q) => $.tool.call({
    tool: 'AskUserQuestion',
    questions: [{ question, header: 'cairn', multiSelect: false, options: [{ label: 'Approve (Recommended)', description: 'ok' }, { label: 'Revise', description: 'no' }] }],
  } as never) as Promise<{ result: { answers: Record<string, string> }; context?: string[] }>

  // The fake clock replays every poll in between, which takes real seconds over 50 minutes: that one wait is cut to this.
  const SHORT = 8_000

  test('the wait ends before the prompt cache does', () => {
    expect(ASK_MS).toBe(50 * 60_000)
    expect(ASK_MS).toBeLessThan(IDLE_MS)
  })

  test('after 50 minutes with nothing approved; a pane press then still approves and wakes the chat', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [SHIP], waits: { [ASK_MS]: SHORT } })
    const c = chat(on)
    w.holdAsks = true
    let isOpen = true
    const open = ask($).finally(() => { isOpen = false })
    await until(clock, () => w.asked.length > 0)
    await clock.advance(SHORT - 1_000)
    expect(isOpen).toBe(true)
    await clock.advance(1_000)
    const got = await open
    expect(got.result.answers[q]).toBe(NO_ANSWER)
    expect(got.context?.join()).toContain('shop prd not approved: nobody answered for 50 minutes')
    expect(ran('approve')).toEqual([])
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'approve' })
    await until(clock, () => c.sent.length > 0)
    expect(ran('approve')).toEqual([['approve', 'prd']])
    expect(c.sent).toEqual([WAKE])
    await ui.unmount()
  })

  test('not once it was answered, and never a question that asks something else', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [SHIP], waits: { [ASK_MS]: SHORT } })
    expect((await ask($)).context?.join()).toMatch(/prd approved/)
    await clock.advance(2 * SHORT)
    expect(w.toasts.join()).not.toContain('closed with no answer')
    w.holdAsks = true
    let isOpen = true
    const other = ask($, 'Which template?').finally(() => { isOpen = false })
    await until(clock, () => w.asked.length > 1)
    await clock.advance(2 * SHORT)
    expect(isOpen).toBe(true)
    w.release.forEach(r => r())
    await other
    expect(ran('approve')).toHaveLength(1)
  })
})

describe('a merged plan wakes the chat once', () => {
  const merged = (over: Record<string, unknown> = {}) => ({ ...row(plan({ stage: 'learn' }), WT), ticketsDue: 'merged', prLabel: 'Merged · checking tickets', ...over })

  test('the session\'s own plan sends one message, however many polls follow', async ($, on) => {
    const { w, clock } = world(on, { rows: [merged()] })
    const c = chat(on)
    await start($, WT)
    await until(clock, () => c.sent.length > 0)
    expect(c.sent).toEqual(["cairn: Acme Storefront's pull request is merged. Run cairn next in its worktree to check that its Linear tickets are Done."])
    w.mtimes.set(STATE, 2)
    await clock.advance(70_000)
    expect(c.sent).toHaveLength(1)
  })

  test('a plan that closed before its pull request merged still wakes the session that ran it', async ($, on) => {
    // The session works from the main checkout, as in an Orca workspace: its plan is the stored one, not its folder's.
    const open = { ...row(plan({ stage: 'learn' }), WT), prOpen: true }
    const { w, clock } = world(on, { rows: [open], cwd: '/repo' })
    const c = chat(on)
    on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: 'ok', stderr: '', interrupted: false } }))
    await start($, '/repo')
    // Running cairn in the plan's worktree makes it the session's plan.
    await $.tool.call({ tool: 'Bash', command: `cd ${WT} && cairn status` })
    await clock.advance(5_000)
    expect(c.sent).toEqual([])
    // Merged on GitHub: no watched file changes, so only the periodic look for an open pull request can see it.
    w.rows = [{ ...row(plan({ stage: 'closed' }), WT), prLabel: 'Merged · checking tickets', ticketsDue: 'merged' }]
    await clock.advance(35_000)
    await until(clock, () => c.sent.length > 0)
    expect(c.sent).toEqual(["cairn: Acme Storefront's pull request is merged. Run cairn next in its worktree to check that its Linear tickets are Done."])
  })

  test('closed without merging is told too, and a merge after that is told again', async ($, on) => {
    const { w, clock } = world(on, { rows: [merged({ ticketsDue: 'closed', prLabel: 'PR closed, not merged' })] })
    const c = chat(on)
    await start($, WT)
    await until(clock, () => c.sent.length > 0)
    expect(c.sent).toEqual(["cairn: Acme Storefront's pull request was closed without merging. Run cairn next in its worktree to put its Linear tickets back to Todo."])
    w.rows = [merged()]
    w.mtimes.set(STATE, 2)
    await clock.advance(10_000)
    await until(clock, () => c.sent.length > 1)
    expect(c.sent[1]).toContain("'s pull request is merged.")
  })

  test('a session with no plan of its own is not told about another session\'s merged plan', async ($, on) => {
    // The only plan open is shown as a guess, but this session never worked on it.
    const { clock } = world(on, { rows: [merged()], cwd: '/repo' })
    const c = chat(on)
    await start($, '/repo')
    await clock.advance(40_000)
    expect(c.sent).toEqual([])
  })

  test('another plan\'s merge, or a plan not merged, sends nothing', async ($, on) => {
    const other = '/repo/.claude/worktrees/sdlc-other'
    const { clock } = world(on, {
      rows: [merged({ ticketsDue: undefined }), { ...row(plan({ slug: 'other', title: 'Other', stage: 'learn' }), other), ticketsDue: 'merged' }],
    })
    const c = chat(on)
    await start($, WT)
    await clock.advance(10_000)
    expect(c.sent).toEqual([])
  })
})

describe('the running version', () => {
  test('shows in the docked bar when plugin.json names it', async ($, on) => {
    const { w } = world(on, { rows: [row(plan(), WT)] })
    w.pluginJson = JSON.stringify({ version: VERSION })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).toContain(`cairn ${VERSION}`)
    await ui.unmount()
  })

  test('is left out when plugin.json cannot be read', async ($, on) => {
    world(on, { rows: [row(plan(), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).not.toMatch(/cairn \d/)
    await ui.unmount()
  })
})

describe('the Build header shows the step', () => {
  const build = (stepText?: string) => ({
    ...row(plan({ phases: [{ id: 'p1', name: 'A', status: 'in_progress', tasks: [task('a', 'A', { status: 'done' })] }, { id: 'p2', name: 'B', status: 'pending', tasks: [task('b', 'B')] }, { id: 'p3', name: 'C', status: 'pending', tasks: [task('c', 'C')] }] }), WT),
    stepText,
  })

  test('after the stage', async ($, on) => {
    world(on, { rows: [build('wrapping up phase')] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).toContain('Build · wrapping up phase')
    await ui.unmount()
  })

  test('without a step the header is as before', async ($, on) => {
    world(on, { rows: [build()] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    const text = await drawn(ui)
    expect(text).toContain('Acme Storefront · Build')
    expect(text).not.toContain('wrapping')
    await ui.unmount()
  })
})

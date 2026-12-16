import { describe, expect, test } from 'claude-code/testing'
import { drawn, MAIN, PANE_PROPS, screen, mount, mountAs, NOW, plan, row, start, task, world, WT, type Row } from './world.tsx'

// A run of three plans: checkout building (two tickets, one built), receipts waiting on it, profile landed.
const CHECKOUT_WT = '/repo/.claude/worktrees/feature-sav-100-checkout'
const checkout = () => ({
  ...row(plan({
    slug: 'sav-100-checkout', title: 'Checkout', stage: 'execute', milestone: 'm1',
    phases: [{ name: 'Build', status: 'in_progress', tasks: [task('t1', 'card form', { status: 'done' }), task('t2', 'pay button', { status: 'in_progress' })] }],
  }), CHECKOUT_WT),
  epic: 'SAV-100',
  taskIssues: { 'card form': ['SAV-101'], 'pay button': ['SAV-102'] },
})
const RUN = {
  slug: 'm1', milestone: 'M1 Payments', approved: true,
  lanes: [
    { slug: 'sav-100-checkout', title: 'Checkout', key: 'SAV-100', issues: ['SAV-101', 'SAV-102'], where: 'running', stage: 'execute', worktree: CHECKOUT_WT },
    { slug: 'sav-110-receipts', title: 'Receipts', key: 'SAV-110', issues: ['SAV-111'], where: 'waiting', on: ['sav-100-checkout'] },
    { slug: 'sav-90-profile', title: 'Profile', key: 'SAV-90', issues: ['SAV-90'], where: 'landed', url: 'https://github.com/o/r/pull/41' },
    { slug: 'search', title: 'Search', issues: [], where: 'held', why: 'its session ended twice with no pull request' },
  ],
}

async function driving($: any, on: any) {
  const made = world(on, { cwd: MAIN, rows: [checkout() as Row] })
  made.w.milestone = RUN
  await start($, MAIN)
  await $.tool.call({ tool: 'Bash', command: 'cairn milestone next --json' })
  await made.clock.advance(2_000)
  return made
}

describe('a session that drives a milestone run', () => {
  test('a first read of its run that fails is tried again', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [checkout() as Row] })
    w.milestone = RUN
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next --json' })
    // The session knows its run by now; the CLI then fails to read it.
    w.milestone = undefined
    await clock.advance(2_000)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).not.toContain('M1 Payments')
    w.milestone = RUN
    await clock.advance(12_000)
    expect(await drawn(ui)).toContain('M1 Payments')
    await ui.unmount()
  })

  test('its run is read again while the list of plans cannot be, and the pane says the plans are out of date', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [] })
    // Nothing runs yet, so only a change of file has the run read again.
    const idle = { ...RUN, approved: false, lanes: RUN.lanes.map(l => ({ ...l, where: 'canStart' })) }
    w.milestone = idle
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next --json' })
    await clock.advance(2_000)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).toContain('brief not approved')
    w.isCut = true
    w.milestone = { ...idle, approved: true }
    w.mtimes.set('/repo/.git/cairn/milestones/m1.json', 2)
    await clock.advance(2_000)
    await clock.advance(2_000)
    const text = await drawn(ui)
    expect(text).not.toContain('brief not approved')
    expect(text).toContain('Out of date: ')
    await ui.unmount()
  })

  test('opens on Plans: the run\'s progress, then its plans, each led by its Linear key, none taken as its own', async ($, on) => {
    await driving($, on)
    const ui = await mount($, 'terminal')
    const text = await drawn(ui)
    // Two of four tickets: the landed plan's, and the one whose only task has merged.
    expect(text).toMatch(/M1 Payments\n█+░+ 2 of 4 tickets · 1 of 4 plans landed/)
    expect(text).toContain('╭ SAV-100 Checkout ─')
    expect(await screen(ui)).toContain('✓ plan ── ● build 1/2 ── ○ check ── ○ review ── ○ PR')
    expect(text).toContain('WAITING ON SAV-100')
    expect(text).toContain('▸ SAV-110 Receipts')
    expect(text).toContain('✓ landed  SAV-90 #41')
    expect(await screen(ui)).toMatch(/╭ Search ─+╮ .*✗ plan .* held .*its session ended twice/)
    expect(text).toContain('its session ended twice with no pull request')
    // The only open plan is the run's: the session does not take it as its own.
    expect(text).not.toContain('Pause')
    expect(text).not.toContain('other active plan')
    expect(text).not.toContain('NOT IN A MILESTONE')
  })

  test('lanes are grouped: what needs the person first, then building, then waiting, then landed', async ($, on) => {
    await driving($, on)
    const text = await drawn(await mount($, 'terminal'))
    const at = (s: string) => text.indexOf(s)
    expect(at('NEEDS YOU')).toBeLessThan(at('╭ Search'))
    expect(at('╭ Search')).toBeLessThan(at('BUILDING'))
    expect(at('BUILDING')).toBeLessThan(at('SAV-100 Checkout'))
    expect(at('SAV-100 Checkout')).toBeLessThan(at('SAV-110 Receipts'))
    expect(at('SAV-110 Receipts')).toBeLessThan(at('✓ landed'))
  })

  test('inline keeps the same order, one line each, the held reason on its line', async ($, on) => {
    await driving($, on)
    const text = await drawn(await mountAs($, { placement: 'inline' }))
    expect(text.indexOf('▸ Search  held: its session ended twice')).toBeLessThan(text.indexOf('SAV-100 Checkout'))
    expect(text).toContain('▸ SAV-110 Receipts  waits on SAV-100')
  })

  test('a cairn command in a plan worktree afterwards does not make that plan its own', async ($, on) => {
    const { clock } = await driving($, on)
    await $.tool.call({ tool: 'Bash', command: `cd ${CHECKOUT_WT} && cairn status` })
    await clock.advance(2_000)
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('1 of 4 plans landed')
    expect(text).not.toContain('Pause')
  })

  for (const command of ['cairn milestone launch sav-100-checkout', 'cairn milestone wait m1']) {
    test(`\`${command}\` binds the run: the loop's own commands`, async ($, on) => {
      const { w, clock } = world(on, { cwd: MAIN, rows: [checkout() as Row] })
      w.milestone = RUN
      await start($, MAIN)
      await $.tool.call({ tool: 'Bash', command })
      await clock.advance(2_000)
      expect(await drawn(await mount($, 'terminal'))).toContain('1 of 4 plans landed')
    })
  }

  test('the brief approval question binds the run too', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [checkout() as Row], answer: 'Approve' })
    w.milestone = RUN
    await start($, MAIN)
    await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Approve the brief? [cairn:approve milestone m1]', header: 'Brief', options: [{ label: 'Approve', description: 'Approve the brief' }, { label: 'Not yet', description: 'Not yet' }], multiSelect: false }] })
    await clock.advance(2_000)
    expect(await drawn(await mount($, 'terminal'))).toContain('1 of 4 plans landed')
  })

  test('inline: the head, then as many lanes as fit, the rest counted, within 7 rows', async ($, on) => {
    await driving($, on)
    const ui = await mountAs($, { placement: 'inline' })
    const lines = (await drawn(ui)).split('\n').filter(l => l.trim() !== '')
    expect(lines[0]).toBe('M1 Payments · 1/4 landed')
    expect(lines.length).toBeLessThanOrEqual(7)
    expect(lines.join('\n')).toContain('▸ SAV-100 Checkout  Build 1/2')
  })

  test('pressing a lane shows its plan in full: a card for the running task with its ticket, a line for the merged one; Back shows the lanes again', async ($, on) => {
    await driving($, on)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'lane:sav-100-checkout' })
    const text = await screen(ui)
    expect(text).toMatch(/╭ pay button ─+ SAV-102 ─╮ │ ● build ── ○ review ── ○ merge/)
    expect(text).toContain('✓ card form')
    expect(text).not.toContain('WAITING ON')
    // No session of it is known, so nothing is said of one.
    expect(text).not.toContain('Main session')
    expect(text).not.toContain('no agent working')
    await ui.press({ key: 'lane:back' })
    expect(await drawn(ui)).toContain('WAITING ON SAV-100')
  })

  test('in full, a plan held for another reason says why', async ($, on) => {
    await driving($, on)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'lane:search' })
    const text = await drawn(ui)
    expect(text).toContain('WHY HELD')
    expect(text).toContain('its session ended twice with no pull request')
  })

  test('docked at 48 columns, a long title is cut in the border and every line of the card fits', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [checkout() as Row] })
    w.milestone = { ...RUN, lanes: [{ ...RUN.lanes[0], title: 'Checkout with saved cards and the three wallet providers' }] }
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next' })
    await clock.advance(2_000)
    const ui = await mountAs($, { bodyColumns: 48 })
    const lines = (await ui.findAll({ type: 'Button' })).filter((b: any) => b.key.startsWith('lane:')).map((b: any) => b.label ?? b.text) as string[]
    expect(lines[0]).toMatch(/^╭ SAV-100 Checkout with saved cards.*… ─+╮$/)
    expect(lines[1]).toContain('✓ plan ● build 1/2 ○ check ○ review ○ PR')
    expect(lines.map(l => [...l].length)).toEqual(lines.map(() => 46))
  })

  test('any line of a plan\'s card is a press on it', async ($, on) => {
    await driving($, on)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'lane:sav-100-checkout:0' })
    expect(await drawn(ui)).toContain('╭ pay button')
  })

  test('from the plan in full, Open plan opens its plan document', async ($, on) => {
    await driving($, on)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'lane:sav-100-checkout' })
    await ui.press({ key: 'lane:plan' })
    expect(await drawn(ui)).toContain('Plan: Checkout')
  })

  test('a tab press leaves the plan in full', async ($, on) => {
    await driving($, on)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'lane:sav-100-checkout' })
    await ui.press({ key: 'tab:now' })
    // Now has the run's progress and what this session does; its plans are the Plans tab's.
    expect(await drawn(ui)).toContain('1 of 4 plans landed')
    expect(await drawn(ui)).toContain('Main session')
    expect(await drawn(ui)).not.toContain('SAV-100 Checkout')
    await ui.press({ key: 'tab:plans' })
    expect(await drawn(ui)).toContain('WAITING ON SAV-100')
  })

  test('a plan gone from the run and no longer under way shows the list again', async ($, on) => {
    const { w, clock } = await driving($, on)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'lane:sav-100-checkout' })
    w.milestone = { ...RUN, lanes: RUN.lanes.filter(l => l.slug !== 'sav-100-checkout') }
    w.rows = [{ ...checkout(), state: { ...checkout().state, stage: 'closed' } } as Row]
    w.mtimes.set('/repo/.git/refs/heads/feature', 2)
    await clock.advance(10_000)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next' })
    await clock.advance(2_000)
    const text = await drawn(ui)
    expect(text).not.toContain('╭ pay button')
    expect(text).toContain('M1 Payments')
  })
})

type El = { type: string; props: Record<string, unknown>; children: (El | string)[] }
const rowsOf = (n: El): number =>
  n.type === 'Box' && n.props.flexDirection === 'column' ? n.children.reduce((k: number, c) => k + (typeof c === 'string' ? 1 : rowsOf(c)), 0) : 1

describe('a run with more plans than fit inline', () => {
  test('seven plans: the head, the lanes that fit, "+N more", and the buttons, all within 7 rows', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [checkout() as Row] })
    w.milestone = { ...RUN, lanes: Array.from({ length: 7 }, (_, i) => ({ slug: `p${i}`, title: `Plan ${i}`, issues: [], where: 'canStart' })) }
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next' })
    await clock.advance(2_000)
    const ui = await mountAs($, { placement: 'inline' })
    expect(rowsOf((await ui.findAll({ type: 'Box' }))[0] as El)).toBeLessThanOrEqual(7)
    expect(await drawn(ui)).toMatch(/\+\d more/)
  })
})

describe('the run binding', () => {
  const CART_WT = '/repo/.claude/worktrees/feature-cart'
  const cart = () => row(plan({ slug: 'cart', title: 'Cart', stage: 'prd' }), CART_WT)

  test('a PRD question for a plan outside the run ends the drive: that plan becomes the session\'s own', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [checkout() as Row, cart()], answer: 'Not yet' })
    w.milestone = RUN
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next' })
    await clock.advance(2_000)
    await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Approve the PRD? [cairn:approve prd cart]', header: 'PRD', options: [{ label: 'Approve', description: 'Approve it' }, { label: 'Not yet', description: 'Not yet' }], multiSelect: false }] })
    await clock.advance(2_000)
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('Cart')
    expect(text).not.toContain('plans landed')
  })

  test('a cairn command naming a plan outside the run ends the drive too', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [checkout() as Row, cart()] })
    w.milestone = RUN
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next' })
    await clock.advance(2_000)
    await $.tool.call({ tool: 'Bash', command: `cd ${CART_WT} && cairn next` })
    await clock.advance(2_000)
    expect(await drawn(await mount($, 'terminal'))).not.toContain('plans landed')
  })

  test("a plan's own session looking at its run keeps its plan", async ($, on) => {
    const { w, clock } = world(on, { cwd: CHECKOUT_WT, rows: [checkout() as Row] })
    w.milestone = RUN
    await start($, CHECKOUT_WT)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone status' })
    await clock.advance(2_000)
    const text = await drawn(await mount($, 'terminal'))
    expect(text).not.toContain('plans landed')
    expect(text).toContain('Checkout')
  })
})

describe('a run with sessions the CLI launched', () => {
  const session = (over: Record<string, unknown> = {}) => ({
    attempt: 1, log: '/x/1.log', alive: true, lastSeenSec: 4, activity: 'Bash npm test', isBusy: true,
    agents: [
      { description: 'Build card form', model: 'sonnet', finished: false, activity: 'Edit card.ts' },
      { description: 'Review pay button', finished: true },
    ],
    usd: 2.1,
    ...over,
  })
  const withSession = (over: Record<string, unknown> = {}) => ({
    ...RUN, costUsd: 9.8, budgetTotalUsd: 60,
    lanes: RUN.lanes.map(l => (l.where === 'running' ? { ...l, usd: 2.1, session: session(over) } : l)),
  })
  async function live($: any, on: any, run: Record<string, unknown>) {
    const made = world(on, { cwd: MAIN, rows: [checkout() as Row] })
    made.w.milestone = run
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next' })
    await made.clock.advance(2_000)
    return made
  }

  test('the head carries the cost; docked, a running lane carries its own cost', async ($, on) => {
    await live($, on, withSession())
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('\n$9.80 of $60\n')
    expect(text).toContain('\n$2.10\n')
  })

  test('inline, a running lane says what its session does and how long ago', async ($, on) => {
    await live($, on, withSession())
    expect(await drawn(await mountAs($, { placement: 'inline' }))).toContain('▸ SAV-100 Checkout  Build 1/2 · Bash npm test · 4s')
  })

  test('docked, the working agent gets a line under its plan; a finished one does not', async ($, on) => {
    await live($, on, withSession())
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('● Build card form · Edit card.ts')
    expect(text).not.toContain('Review pay button')
  })

  test('docked, two agents at work: the first, then how many more', async ($, on) => {
    await live($, on, withSession({ agents: [
      { description: 'Build card form', finished: false, activity: 'Edit card.ts' },
      { description: 'Build pay button', finished: false },
    ] }))
    expect(await drawn(await mount($, 'terminal'))).toContain('● Build card form · Edit card.ts · +1 agents')
  })

  test('in full, until its agents are read, the main session as the run has it and no word on agents', async ($, on) => {
    await live($, on, withSession({ attempt: 2 }))
    const ui = await mountAs($, { bodyColumns: 90 })
    await ui.press({ key: 'lane:sav-100-checkout' })
    const text = await screen(ui)
    expect(text).toMatch(/Main session · ● working \d+:\d\d · Bash npm test · attempt 2 · \$2\.10/)
    expect(text).toContain('╭ pay button')
    expect(text).not.toContain('no agent working')
  })

  test('inline, the agents are left out: one line per plan', async ($, on) => {
    await live($, on, withSession())
    const text = await drawn(await mountAs($, { placement: 'inline' }))
    expect(text).not.toContain('Build card form')
  })

  test('a session quiet for minutes with nothing running reads quiet, over its agents; one waiting on a long test run does not', async ($, on) => {
    await live($, on, withSession({ lastSeenSec: 420, isBusy: false }))
    const inline = await mountAs($, { placement: 'inline' })
    expect(await drawn(inline)).toContain('Build 1/2 · quiet 7m')
    await inline.unmount()
    const docked = await drawn(await mount($, 'terminal'))
    expect(docked).toContain('↳ quiet 7m')
    expect(docked).not.toContain('● Build card form')
  })

  test('a long tool call is busy, not quiet', async ($, on) => {
    await live($, on, withSession({ lastSeenSec: 420, isBusy: true }))
    const text = await drawn(await mountAs($, { placement: 'inline' }))
    expect(text).toContain('Build 1/2 · Bash npm test · 7m')
    expect(text).not.toContain('quiet')
  })

  test('an ended session says it runs again next', async ($, on) => {
    await live($, on, withSession({ alive: false }))
    const inline = await mountAs($, { placement: 'inline' })
    expect(await drawn(inline)).toContain('Build 1/2 · session ended · runs again next')
    await inline.unmount()
    expect(await drawn(await mount($, 'terminal'))).toContain('↳ session ended · runs again next')
  })

  test('a session in an Orca terminal: the head says so, and in full, a press brings its terminal to the front', async ($, on) => {
    const { w } = await live($, on, withSession({ host: 'orca' }))
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).toContain('$9.80 of $60 · in Orca')
    await ui.press({ key: 'lane:sav-100-checkout' })
    expect(await ui.find({ type: 'Button', key: 'lane:orca' })).toBeTruthy()
    await ui.press({ key: 'lane:orca' })
    expect(w.runs.some(a => a.join(' ') === 'milestone open sav-100-checkout --run m1')).toBe(true)
  })

  test('inline, there is no Orca line', async ($, on) => {
    await live($, on, withSession({ host: 'orca' }))
    expect(await drawn(await mountAs($, { placement: 'inline' }))).not.toContain('Orca terminal')
  })

  test('an ended Orca session has no Orca button', async ($, on) => {
    await live($, on, withSession({ host: 'orca', alive: false }))
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'lane:sav-100-checkout' })
    expect(await screen(ui)).toContain('Main session · ○ session ended · runs again next')
    expect(await ui.find({ type: 'Button', key: 'lane:orca' })).toBeFalsy()
  })

  test('under the bar: how long the run has gone, what it cost, and its spend per hour', async ($, on) => {
    await live($, on, { ...withSession(), startedAt: new Date(NOW - 2 * 3_600_000).toISOString() })
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('2h 00m · $9.80 of $60 · ~$5/h')
  })

  test('a run under ten minutes old shows no spend rate', async ($, on) => {
    await live($, on, { ...withSession(), startedAt: new Date(NOW - 5 * 60_000).toISOString() })
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('5m · $9.80 of $60')
    expect(text).not.toContain('/h')
  })

  test('while a plan builds, the run is read again every 10 s with no file changing', async ($, on) => {
    const { w, clock } = await live($, on, withSession())
    const reads = () => w.runs.filter(a => a[0] === 'milestone' && a[1] === 'status').length
    const before = reads()
    await clock.advance(10_000)
    expect(reads()).toBeGreaterThan(before)
  })

  test('with nothing building, the run is not read again on its own', async ($, on) => {
    const { w, clock } = await live($, on, { ...RUN, lanes: RUN.lanes.filter(l => l.where !== 'running') })
    const reads = () => w.runs.filter(a => a[0] === 'milestone' && a[1] === 'status').length
    const before = reads()
    await clock.advance(20_000)
    expect(reads()).toBe(before)
  })
})

describe('a plan held with a draft pull request', () => {
  const HELD_WT = '/repo/.claude/worktrees/feature-sav-39-topics'
  const held = () => ({
    ...row(plan({
      slug: 'sav-39-topics', title: 'Topics', stage: 'ship', milestone: 'm1',
      pullRequest: { url: 'https://github.com/o/r/pull/47', draft: true, notDone: 2 },
      notDone: [{ what: 'topic page loads under 1s', why: 'proof red on CI' }, { what: 'empty state copy' }],
      phases: [{ name: 'Build', status: 'in_progress', tasks: [
        task('t1', 'topic list', { status: 'in_progress', substep: 'fixing', fixRound: 2 }),
        task('t2', 'topic page', { status: 'in_progress', substep: 'blocked' }),
      ] }],
    }), HELD_WT),
    taskIssues: { 'topic list': ['SAV-240'], 'topic page': ['SAV-241'] },
  })
  const run = {
    slug: 'm1', milestone: 'M5 Topics', approved: true,
    lanes: [{ slug: 'sav-39-topics', title: 'Topics', key: 'SAV-39', issues: ['SAV-240', 'SAV-241'], where: 'held', worktree: HELD_WT, url: 'https://github.com/o/r/pull/47', why: 'its pull request is a draft with 2 not done (https://github.com/o/r/pull/47)', blocks: ['sav-40-detail'] },
      { slug: 'sav-40-detail', title: 'Detail', key: 'SAV-40', issues: [], where: 'waiting', on: ['sav-39-topics'] }],
  }
  async function heldRun($: any, on: any) {
    const made = world(on, { cwd: MAIN, rows: [held() as Row] })
    made.w.milestone = run
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next' })
    await made.clock.advance(2_000)
    return made
  }

  test('its card names the draft and the first thing not done', async ($, on) => {
    await heldRun($, on)
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('╭ SAV-39 Topics ─')
    expect(text).toContain('held · draft PR')
    expect(text).toContain('2 not done · first: topic page loads under 1s')
    expect(text).toContain('0 of 2 tickets · 0 of 2 plans landed')
    expect(text).toContain('WAITING ON SAV-39')
  })

  test('in full: why held, every not-done item with its reason, the tasks, and what it blocks', async ($, on) => {
    await heldRun($, on)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'lane:sav-39-topics' })
    const text = await drawn(ui)
    // The draft is said by the header's PR line and the list: no WHY HELD repeating it.
    expect(text).toContain('PR draft · 2 not done: https://github.com/o/r/pull/47')
    expect(text).not.toContain('WHY HELD')
    expect(text).toContain('NOT DONE (2)')
    expect(text).toContain('✗ topic page loads under 1s · proof red on CI')
    expect(text).toContain('✗ empty state copy')
    expect(await screen(ui)).toMatch(/╭ topic list ─+ SAV-240 ─╮ │ ✓ build ── ● fix, round 2 ── ○ merge/)
    expect(await screen(ui)).toMatch(/✗ topic page +set aside/)
    expect(text).toContain('BLOCKS')
    expect(text).toContain('SAV-40')
  })

  test('inline ignores a pressed lane: the lanes stay, one line each', async ($, on) => {
    await heldRun($, on)
    const docked = await mount($, 'terminal')
    await docked.press({ key: 'lane:sav-39-topics' })
    await docked.unmount()
    const text = await drawn(await mountAs($, { placement: 'inline' }))
    expect(text).toContain('▸ SAV-39 Topics  held · draft PR · 2 not done')
    expect(text).not.toContain('NOT DONE')
  })
})

// What `cairn milestone session` reads from a plan's own session, drawn as that session draws it.
describe('a plan in full, with its session read', () => {
  const MIN = 60_000
  const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString()
  const agent = (n: number, over: Record<string, unknown> = {}) => ({
    agentId: `a${n}`, number: n, title: 'Build · pay button', type: 'cairn:implementer', model: 'claude-sonnet-5-5', startedAt: NOW - 5 * MIN,
    steps: 14, status: 'working', brief: 't2-build', call: 'Edit src/pay.ts', tokensLive: 41_000, usd: 0.42, ...over,
  })
  const read = (over: Record<string, unknown> = {}) => ({ attempt: 1, startedAt: iso(20 * MIN), alive: true, lastSeenSec: 4, activity: 'Bash npm test', isBusy: true, agents: [agent(1)], ...over })
  const building = () => {
    const r = checkout() as any
    r.state.phases[0].tasks[0] = task('t1', 'card form', { status: 'done', startedAt: iso(18 * MIN), doneAt: iso(8 * MIN) })
    r.state.phases[0].tasks[1] = task('t2', 'pay button', { status: 'in_progress', substep: 'implementing', startedAt: iso(6 * MIN) })
    return r as Row
  }
  const reviewing = () => {
    const r = building() as any
    r.state.stage = 'review'
    r.state.phases[0].status = 'done'
    r.state.phases[0].tasks[1] = task('t2', 'pay button', { status: 'done', startedAt: iso(12 * MIN), doneAt: iso(6 * MIN) })
    return r as Row
  }
  const launched = (host?: string) => ({
    ...RUN, lanes: RUN.lanes.map(l => (l.where === 'running' ? { ...l, usd: 2.1, session: { attempt: 1, log: '/x/1.log', alive: true, isBusy: true, lastSeenSec: 4, activity: 'Bash npm test', agents: [], ...(host === undefined ? {} : { host }) } } : l)),
  })
  async function opened($: any, on: any, r: Row, session: Record<string, unknown>, run: Record<string, unknown> = launched()) {
    const made = world(on, { cwd: MAIN, rows: [r] })
    made.w.milestone = run
    made.w.sessions['sav-100-checkout'] = session
    made.w.pane = 'shown'
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next' })
    await made.clock.advance(2_000)
    const ui = await mountAs($, { bodyColumns: 90 })
    await ui.press({ key: 'lane:sav-100-checkout' })
    await made.clock.settle()
    return { ...made, ui }
  }
  const keys = async (ui: any): Promise<string[]> => (await ui.findAll({ type: 'Button' })).map((b: { key: string }) => b.key)

  test('in Build: the main session on a line, and the running task as a card with its agent', async ($, on) => {
    const { ui } = await opened($, on, building(), read())
    const text = await screen(ui)
    expect(text).toMatch(/Main session · ● working 20:0\d · Bash npm test · \$2\.10/)
    expect(text).toMatch(/╭ pay button ─+ SAV-102 ─╮ .* 14 steps · \$0\.42 · Edit src\/pay\.ts/)
    expect(text).toMatch(/✓ card form +10m/)
    // The bar steps are this plan's.
    expect(text).toContain('● Build 1/1')
    expect(await keys(ui)).not.toContain('pause')
    expect(await keys(ui)).not.toContain('stop')
    expect((await keys(ui)).some(k => /approve/i.test(k))).toBe(false)
    await ui.unmount()
  })

  test('a task opens in place with its agents, and each Back goes one step out', async ($, on) => {
    const { ui } = await opened($, on, building(), read())
    await ui.press({ key: 'task:t2' })
    const text = await screen(ui)
    expect(text).toContain('SAV-100 Checkout · Build')
    expect(text).toMatch(/╭ 1 · SAV-102 Pay button ─/)
    expect(await keys(ui)).not.toContain('lane:back')
    await ui.press({ key: 'task:back' })
    expect(await screen(ui)).toContain('✓ card form')
    await ui.press({ key: 'lane:back' })
    expect(await screen(ui)).toContain('WAITING ON SAV-100')
    await ui.unmount()
  })

  test('a task left open does not open in the next plan pressed, though its id is the same', async ($, on) => {
    const { ui, w, clock } = await opened($, on, building(), read())
    await ui.press({ key: 'task:t2' })
    // The plan goes while its task is open: the list is back, and the plan pressed next shows whole.
    w.milestone = { ...launched(), lanes: [] }
    w.rows = []
    w.mtimes.set('/repo/.git/refs/heads/feature', 2)
    await clock.advance(12_000)
    expect(await keys(ui)).not.toContain('task:back')
    w.milestone = launched()
    w.rows = [building()]
    w.mtimes.set('/repo/.git/refs/heads/feature', 3)
    w.mtimes.set('/repo/.git/cairn/milestones/m1.json', 3)
    await clock.advance(12_000)
    await ui.press({ key: 'lane:sav-100-checkout' })
    expect(await keys(ui)).toContain('lane:back')
    await ui.unmount()
  })

  test('in Review: cards for the main session and the agent at work, the tasks under them, nothing from an hour ago', async ($, on) => {
    const { ui } = await opened($, on, reviewing(), read({ agents: [
      agent(1, { title: 'Review · whole branch', type: 'cairn:branch-reviewer', brief: undefined, status: 'done', call: undefined, startedAt: NOW - 70 * MIN, endedAt: NOW - 60 * MIN, durationMs: 10 * MIN }),
      agent(2, { title: 'Fix · whole branch', brief: 'branch-fix-1' }),
    ] }))
    const text = await screen(ui)
    expect(text).toMatch(/╭ Main session ─.*● working 20:0\d.*\$2\.10.*╭ 2 · Whole branch ─.*Review · fixing.*Edit src\/pay\.ts.*✓ card form.*✓ pay button/)
    expect(text).not.toContain('╭ 1 · Whole branch')
    await ui.unmount()
  })

  test('an agent whose session died did not finish, and the main session says it runs again', async ($, on) => {
    const { ui } = await opened($, on, reviewing(), read({ alive: false, isBusy: false, agents: [agent(1, { title: 'Fix · whole branch', status: 'failed', call: undefined, endedAt: NOW, durationMs: 5 * MIN })] }))
    const text = await screen(ui)
    expect(text).toMatch(/○ session ended.*runs again next/)
    expect(text).toContain('✗ failed 5:00')
    await ui.unmount()
  })

  test('a question waiting in its session shows as one, answered there', async ($, on) => {
    const r = reviewing() as any
    r.state.step = { stage: 'review', name: 'asking', at: iso(3 * MIN) }
    const { ui } = await opened($, on, r, read())
    expect(await screen(ui)).toMatch(/◷ waiting for you 3:0\d.*answer in its session/)
    await ui.unmount()
  })

  test('a press on a card shows its Orca terminal, never this session\'s conversation', async ($, on) => {
    const { ui, w, clock } = await opened($, on, reviewing(), read(), launched('orca'))
    await ui.press({ key: 'main' })
    await ui.press({ key: 'agent:a1:activity' })
    await clock.settle()
    expect(w.runs.filter(a => a.join(' ') === 'milestone open sav-100-checkout --run m1').length).toBe(2)
    expect(w.views).toEqual([])
    await ui.unmount()
  })

  test('outside Orca, a press says where its output is', async ($, on) => {
    const { ui, w, clock } = await opened($, on, reviewing(), read())
    await ui.press({ key: 'main' })
    await clock.settle()
    expect(w.toasts.some(t => t.includes('/x/1.log'))).toBe(true)
    expect(w.views).toEqual([])
    await ui.unmount()
  })

  test('it is read again every few seconds while it shows, and not once Back is pressed; a failed read keeps the last', async ($, on) => {
    const { ui, w, clock } = await opened($, on, building(), read())
    const reads = () => w.runs.filter(a => a[1] === 'session').length
    expect(reads()).toBe(1)
    w.sessions['sav-100-checkout'] = read({ agents: [agent(1, { call: 'Bash npm test' })] })
    await clock.advance(4_000)
    expect(reads()).toBe(2)
    expect(await screen(ui)).toContain('$0.42 · Bash npm test')
    delete w.sessions['sav-100-checkout']
    await clock.advance(4_000)
    expect(await screen(ui)).toContain('$0.42 · Bash npm test')
    await ui.press({ key: 'lane:back' })
    const before = reads()
    await clock.advance(12_000)
    expect(reads()).toBe(before)
    await ui.unmount()
  })

  test('the pane behind another reads nothing', async ($, on) => {
    const { ui, w, clock } = await opened($, on, building(), read())
    const reads = () => w.runs.filter(a => a[1] === 'session').length
    w.pane = 'behind'
    await clock.advance(12_000)
    expect(reads()).toBe(1)
    w.pane = 'shown'
    await clock.advance(2_000)
    expect(reads()).toBe(2)
    await ui.unmount()
  })

  test('its tasks read the same as on the Now tab of the session that works on it', async ($, on) => {
    const { w, clock } = world(on, { cwd: CHECKOUT_WT, rows: [building()] })
    w.milestone = launched()
    await start($, CHECKOUT_WT)
    await clock.advance(2_000)
    const own = await mountAs($, { bodyColumns: 90 })
    const tasks = async (ui: any) => (await ui.findAll({ type: 'Button' })).filter((b: { key: string }) => /^task:t\d/.test(b.key) && !b.key.includes(':agent')).map((b: any) => b.label ?? b.text)
    const onNow = await tasks(own)
    expect(onNow.length).toBeGreaterThan(3)
    await own.press({ key: 'tab:plans' })
    await clock.settle()
    await own.press({ key: 'lane:sav-100-checkout' })
    await clock.settle()
    expect(await tasks(own)).toEqual(onNow)
    await own.unmount()
  })

  test('off a grid of cells, the cards are drawn with the engine\'s own border', async ($, on) => {
    const { ui, clock } = await opened($, on, reviewing(), read())
    await ui.unmount()
    const desk = await $.ui.mount({ plugin: 'cairn', surface: 'desktop', component: 'Pane', requestId: 'cairn', props: PANE_PROPS })
    await clock.settle()
    const text = await drawn(desk)
    expect(text).toContain('Main session')
    expect(text).not.toContain('╭')
    await desk.unmount()
  })
})

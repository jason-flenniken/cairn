import { describe, expect, test } from 'claude-code/testing'
import { drawn, MAIN, screen, mount, mountAs, NOW, plan, row, start, task, world, WT, type Row } from './world.tsx'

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

  test('pressing a lane shows its plan in full: every task, its ticket and where it is; Back shows the lanes again', async ($, on) => {
    await driving($, on)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'lane:sav-100-checkout' })
    const text = await drawn(ui)
    expect(text).toContain('TASKS')
    expect(text).toContain('✓ card form  SAV-101')
    expect(text).toContain('◐ pay button  SAV-102 · build')
    expect(text).not.toContain('WAITING ON')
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
    expect(await drawn(ui)).toContain('TASKS')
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
    expect(text).not.toContain('TASKS')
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

  test('in full, the session line and every working agent with its model', async ($, on) => {
    await live($, on, withSession())
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'lane:sav-100-checkout' })
    const text = await drawn(ui)
    expect(text).toContain('attempt 1 · running · last call 4s ago · $2.10')
    expect(text).toContain('↳ Bash npm test · 4s')
    expect(text).toContain('● Build card form (sonnet) · Edit card.ts')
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
    expect(await drawn(ui)).toContain('SESSION')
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
    expect(text).toContain('◐ topic list  SAV-240 · fixing r2')
    expect(text).toContain('◐ topic page  SAV-241 · blocked')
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

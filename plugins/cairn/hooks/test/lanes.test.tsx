import { describe, expect, test } from 'claude-code/testing'
import { drawn, MAIN, mount, mountAs, plan, row, start, task, world, WT, type Row } from './world.tsx'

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
  test('shows the run as lanes, each led by its Linear key, not the one plan open as its own', async ($, on) => {
    await driving($, on)
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('M1 Payments · 1/4 landed')
    expect(text).toContain('▸ SAV-100 Checkout  Build 1/2')
    expect(text).toContain('SAV-101 ◉  SAV-102 ◐')
    expect(text).toContain('▸ SAV-110 Receipts  waits on sav-100-checkout')
    expect(text).toContain('✓ SAV-90 Profile  landed #41')
    expect(text).toContain('▸ Search  held: its session ended twice with no pull request')
    // The only open plan is the run's: the session does not take it as its own.
    expect(text).not.toContain('Pause')
    expect(text).not.toContain('Other active plans')
  })

  test('lanes keep the order the run gives them', async ($, on) => {
    await driving($, on)
    const text = await drawn(await mount($, 'terminal'))
    const at = (s: string) => text.indexOf(s)
    expect(at('SAV-100 Checkout')).toBeLessThan(at('SAV-110 Receipts'))
    expect(at('SAV-110 Receipts')).toBeLessThan(at('SAV-90 Profile'))
  })

  test('a cairn command in a plan worktree afterwards does not make that plan its own', async ($, on) => {
    const { clock } = await driving($, on)
    await $.tool.call({ tool: 'Bash', command: `cd ${CHECKOUT_WT} && cairn status` })
    await clock.advance(2_000)
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('M1 Payments · 1/4 landed')
    expect(text).not.toContain('Pause')
  })

  for (const command of ['cairn milestone launch sav-100-checkout', 'cairn milestone wait m1']) {
    test(`\`${command}\` binds the run: the loop's own commands`, async ($, on) => {
      const { w, clock } = world(on, { cwd: MAIN, rows: [checkout() as Row] })
      w.milestone = RUN
      await start($, MAIN)
      await $.tool.call({ tool: 'Bash', command })
      await clock.advance(2_000)
      expect(await drawn(await mount($, 'terminal'))).toContain('M1 Payments · 1/4 landed')
    })
  }

  test('the brief approval question binds the run too', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [checkout() as Row], answer: 'Approve' })
    w.milestone = RUN
    await start($, MAIN)
    await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Approve the brief? [cairn:approve milestone m1]', header: 'Brief', options: [{ label: 'Approve', description: 'Approve the brief' }, { label: 'Not yet', description: 'Not yet' }], multiSelect: false }] })
    await clock.advance(2_000)
    expect(await drawn(await mount($, 'terminal'))).toContain('M1 Payments · 1/4 landed')
  })

  test('inline: the head, then as many lanes as fit, the rest counted, within 7 rows', async ($, on) => {
    await driving($, on)
    const ui = await mountAs($, { placement: 'inline' })
    const lines = (await drawn(ui)).split('\n').filter(l => l.trim() !== '')
    expect(lines[0]).toBe('M1 Payments · 1/4 landed')
    expect(lines.length).toBeLessThanOrEqual(7)
    expect(lines.join('\n')).toContain('▸ SAV-100 Checkout  Build 1/2')
  })

  test('pressing a lane opens its plan', async ($, on) => {
    await driving($, on)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'lane:sav-100-checkout' })
    expect(await drawn(ui)).toContain('Plan: Checkout')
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
    expect(text).not.toContain('M1 Payments · 1/4 landed')
  })

  test('a cairn command naming a plan outside the run ends the drive too', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [checkout() as Row, cart()] })
    w.milestone = RUN
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next' })
    await clock.advance(2_000)
    await $.tool.call({ tool: 'Bash', command: `cd ${CART_WT} && cairn next` })
    await clock.advance(2_000)
    expect(await drawn(await mount($, 'terminal'))).not.toContain('M1 Payments · 1/4 landed')
  })

  test("a plan's own session looking at its run keeps its plan", async ($, on) => {
    const { w, clock } = world(on, { cwd: CHECKOUT_WT, rows: [checkout() as Row] })
    w.milestone = RUN
    await start($, CHECKOUT_WT)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone status' })
    await clock.advance(2_000)
    const text = await drawn(await mount($, 'terminal'))
    expect(text).not.toContain('M1 Payments · 1/4 landed')
    expect(text).toContain('Checkout')
  })
})

describe('other active plans', () => {
  test('a plan built from Linear leads its line with the epic key', async ($, on) => {
    world(on, { rows: [row(plan(), WT), { ...row(plan({ slug: 'cart', title: 'Cart', stage: 'plan' }), '/repo/.claude/worktrees/sdlc-cart'), epic: 'SAV-7' } as Row] })
    await start($, WT)
    expect(await drawn(await mount($, 'terminal'))).toContain('SAV-7 Cart · Plan · next step for cart')
  })

  test('a plan with no Linear key keeps its title alone', async ($, on) => {
    world(on, { rows: [row(plan(), WT), row(plan({ slug: 'cart', title: 'Cart', stage: 'plan' }), '/repo/.claude/worktrees/sdlc-cart')] })
    await start($, WT)
    expect(await drawn(await mount($, 'terminal'))).toContain('\nCart · Plan · next step for cart')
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
    lanes: RUN.lanes.map(l => (l.where === 'running' ? { ...l, session: session(over) } : l)),
  })
  async function live($: any, on: any, run: Record<string, unknown>) {
    const made = world(on, { cwd: MAIN, rows: [checkout() as Row] })
    made.w.milestone = run
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: 'cairn milestone next' })
    await made.clock.advance(2_000)
    return made
  }

  test('the head carries the cost; a running lane says what its session does and how long ago', async ($, on) => {
    await live($, on, withSession())
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('M1 Payments · 1/4 landed · $9.80 of $60')
    expect(text).toContain('▸ SAV-100 Checkout  Build 1/2 · Bash npm test · 4s')
  })

  test('docked, each working agent gets a line under its plan; a finished one does not', async ($, on) => {
    await live($, on, withSession())
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('● Build card form · Edit card.ts')
    expect(text).not.toContain('Review pay button')
  })

  test('inline, the agents are left out: one line per plan', async ($, on) => {
    await live($, on, withSession())
    const text = await drawn(await mountAs($, { placement: 'inline' }))
    expect(text).not.toContain('Build card form')
  })

  test('a session quiet for minutes with nothing running reads quiet; one waiting on a long test run does not', async ($, on) => {
    await live($, on, withSession({ lastSeenSec: 420, isBusy: false }))
    expect(await drawn(await mount($, 'terminal'))).toContain('Build 1/2 · quiet 7m')
  })

  test('a long tool call is busy, not quiet', async ($, on) => {
    await live($, on, withSession({ lastSeenSec: 420, isBusy: true }))
    const text = await drawn(await mount($, 'terminal'))
    expect(text).toContain('Build 1/2 · Bash npm test · 7m')
    expect(text).not.toContain('quiet')
  })

  test('an ended session says it runs again next', async ($, on) => {
    await live($, on, withSession({ alive: false }))
    expect(await drawn(await mount($, 'terminal'))).toContain('Build 1/2 · session ended · runs again next')
  })

  test('a session in an Orca terminal: the head says so, and docked, a press brings its terminal to the front', async ($, on) => {
    const { w } = await live($, on, withSession({ host: 'orca' }))
    const ui = await mount($, 'terminal')
    const text = await drawn(ui)
    expect(text).toContain('M1 Payments · 1/4 landed · $9.80 of $60 · in Orca')
    expect(text).toContain('open in Orca')
    await ui.press({ key: 'lane:sav-100-checkout:orca' })
    expect(w.runs.some(a => a.join(' ') === 'milestone open sav-100-checkout --run m1')).toBe(true)
  })

  test('inline, there is no Orca line', async ($, on) => {
    await live($, on, withSession({ host: 'orca' }))
    expect(await drawn(await mountAs($, { placement: 'inline' }))).not.toContain('open in Orca')
  })

  test('an ended Orca session has no Orca line', async ($, on) => {
    await live($, on, withSession({ host: 'orca', alive: false }))
    expect(await drawn(await mount($, 'terminal'))).not.toContain('open in Orca')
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

import { describe, expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { phrase } from '../mod/activity.ts'
import { fmtDuration } from '../mod/util.ts'
import {
  claim, command, drawn, MAIN, mount, mountAs, plan, ready, row, SURFACES, shellOk, start, STATE, task, until, withLevel, world, WT, type Row, screen } from './world.tsx'

const isCardPress = (key: string) => key === 'approval' || key.startsWith('main') || key.startsWith('agent:') || key.startsWith('task:')
const isTab = (key: string) => key.startsWith('tab:')

/** The controls drawn; the presses on the cards themselves are listed apart by cardKeys. */
async function buttonKeys(ui: any): Promise<string[]> {
  return (await ui.findAll({ type: 'Button' })).map((b: { key: string }) => b.key).filter((k: string) => !isCardPress(k) && !isTab(k))
}

async function cardKeys(ui: any): Promise<string[]> {
  return (await ui.findAll({ type: 'Button' })).map((b: { key: string }) => b.key).filter((k: string) => isCardPress(k) && !/:(status|model|activity|end|steps|time|agent\d)$/.test(k))
}

// The fixtures of FR-09 and FR-12: what each draws and exactly which buttons it shows.
const EXECUTE = plan({
  phases: [
    {
      id: 'p1', name: 'Core', status: 'in_progress',
      tasks: [
        task('cart', 'Cart', { status: 'in_progress', substep: 'fixing', fixRound: 2 }),
        task('pay', 'Payments', { blockedBy: ['cart'] }),
        task('auth', 'Auth', { status: 'done' }),
      ],
    },
    { id: 'p2', name: 'Polish', status: 'pending', tasks: [task('docs', 'Docs')] },
  ],
})

describe('pane content and buttons (FR-09, FR-12)', () => {
  for (const surface of SURFACES) {
    test(`discover: header with stage, nothing waiting, Pause and Status (${surface})`, async ($, on) => {
      world(on, { rows: [row(plan({ stage: 'discover' }), WT)] })
      await start($, WT)
      const ui = await mount($, surface)
      const text = await drawn(ui)
      expect(text).toContain('Acme Storefront')
      expect(text).toContain('Discover')
      expect(text).not.toContain('Waiting on you')
      expect(await buttonKeys(ui)).toEqual(['pause', 'status'])
      await ui.unmount()
    })

    test(`a fix plan in repro: the header reads Repro (${surface})`, async ($, on) => {
      world(on, { rows: [row(plan({ track: 'fix', stage: 'repro' }), WT)] })
      await start($, WT)
      const ui = await mount($, surface)
      const text = await drawn(ui)
      expect(text).toContain('Repro')
      expect(text).not.toContain('repro')
      await ui.unmount()
    })

    test(`execute: progress, every task and where it is, no timeline (${surface})`, async ($, on) => {
      world(on, { rows: [row(EXECUTE, WT)] })
      await start($, WT)
      const ui = await mount($, surface)
      const text = await drawn(ui)
      expect(text).toContain('Build')
      expect(text).toContain('1 of 4 tasks merged')
      // No finished plans to learn from: no time is given.
      expect(text).not.toMatch(/left|PR in/)
      expect(text).toContain('Main session')
      expect(text).toMatch(/Cart/)
      expect(text).toContain('fix, round 2')
      expect(text).toMatch(/waits on Cart/)
      expect(text).toMatch(/Docs/)
      expect(text).toMatch(/Auth/)
      for (const gone of ['phase 1 of 2', 'UP NEXT', '◐ 1 Core', '○ 2 Polish', 'suggestion', 'fix attempt']) expect(text).not.toContain(gone)
      expect(await buttonKeys(ui)).toEqual(['pause', 'stop', 'status'])
      await ui.unmount()
    })

    test(`the epic key leads the title and a running task's card has its tickets (${surface})`, async ($, on) => {
      world(on, { rows: [{ ...row(EXECUTE, WT), epic: 'SAV-16', taskIssues: { Cart: ['SAV-80', 'SAV-81'] } }] })
      await start($, WT)
      const ui = await mount($, surface)
      const text = await drawn(ui)
      expect(text).toContain('SAV-16 Acme Storefront')
      expect(text).toMatch(/SAV-80 \+1/)
      expect(text).not.toContain('Linear update')
      await ui.unmount()
    })

    test(`queued Linear updates show as one dim line (${surface})`, async ($, on) => {
      world(on, { rows: [{ ...row(EXECUTE, WT), linearDue: 3 }] })
      await start($, WT)
      const ui = await mount($, surface)
      expect(await drawn(ui)).toContain('↑ 3 Linear updates waiting to be sent')
      await ui.unmount()
    })

    test(`six drift entries: the count and only the first five paths (${surface})`, async ($, on) => {
      const drift = [1, 2, 3, 4, 5, 6].map(n => ({ path: `src/stray${n}.ts`, at: 'x', reason: 'outside scope' }))
      world(on, { rows: [row(plan({ stage: 'verify', drift: [...drift, { path: 'src/acked.ts', at: 'x', reason: 'r', acked: { at: 'y' } }] }), WT)] })
      await start($, WT)
      const ui = await mount($, surface)
      const text = await drawn(ui)
      expect(text).toMatch(/6 out-of-scope edits/)
      for (const n of [1, 2, 3, 4, 5]) expect(text).toContain(`src/stray${n}.ts`)
      expect(text).not.toContain('src/stray6.ts')
      expect(text).not.toContain('src/acked.ts')
      expect(await buttonKeys(ui)).toEqual(['pause', 'status'])
      await ui.unmount()
    })

    test(`a pending stop: Waiting on you names it above the cards, and Approve appears (${surface})`, async ($, on) => {
      world(on, { rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))] })
      await start($, WT)
      const ui = await mount($, surface)
      const text = await drawn(ui)
      expect(text).toMatch(/Waiting on you: prd approval/)
      expect(text.indexOf('Waiting on you')).toBeLessThan(text.indexOf('Main session'))
      expect(await buttonKeys(ui)).toEqual(['readall', 'approve', 'pause', 'status'])
      expect((await ui.findAll({ type: 'Markdown' }))[0]?.text).toContain('FR-01')
      await ui.unmount()
    })

    test(`a PRD with a visual brief: the page and its private copy are named on the card (${surface})`, async ($, on) => {
      world(on, { rows: [row(plan({ stage: 'prd' }), WT, undefined, { ...ready('prd'), page: '/wt/visual.html', copy: 'https://claude.ai/artifact/abc' })] })
      await start($, WT)
      const ui = await mount($, surface)
      const text = (await drawn(ui)).replace(/\s+/g, '')
      expect(text).toContain('/wt/visual.html')
      expect(text).toContain('https://claude.ai/artifact/abc')
      await ui.unmount()
    })

    test(`the PRD stage with ready absent: no Approve, no Waiting on you (${surface})`, async ($, on) => {
      world(on, { rows: [row(plan({ stage: 'prd' }), WT)] })
      await start($, WT)
      const ui = await mount($, surface)
      expect(await drawn(ui)).not.toContain('Waiting on you')
      expect(await buttonKeys(ui)).toEqual(['pause', 'status'])
      expect(await cardKeys(ui)).not.toContain('approval')
      await ui.unmount()
    })

    test(`a learn plan whose branch is not merged reads PR open (${surface})`, async ($, on) => {
      world(on, { rows: [{ ...row(plan({ stage: 'learn' }), WT), prOpen: true }] })
      await start($, WT)
      const ui = await mount($, surface)
      expect(await drawn(ui)).toContain('Learn · PR open')
      await ui.unmount()
    })

    test(`a merged or closed pull request reads as the CLI words it (${surface})`, async ($, on) => {
      const { w, clock } = world(on, { rows: [{ ...row(plan({ stage: 'learn' }), WT), prLabel: 'Merged · checking tickets' }] })
      await start($, WT)
      const ui = await mount($, surface)
      expect(await drawn(ui)).toContain('Learn · Merged · checking tickets')
      w.rows = [{ ...row(plan({ stage: 'learn' }), WT), prLabel: 'PR closed, not merged' }]
      w.mtimes.set(STATE, 2)
      await clock.advance(10_000)
      expect(await drawn(ui)).toContain('Learn · PR closed, not merged')
      await ui.unmount()
    })

    test(`a paused plan: Resume and Status, no Pause (${surface})`, async ($, on) => {
      world(on, { rows: [row(plan({ paused: { at: '2026-03-01T11:00:00.000Z', mode: 'drain' } }), WT)] })
      await start($, WT)
      const ui = await mount($, surface)
      expect(await drawn(ui)).toMatch(/Paused/)
      expect(await buttonKeys(ui)).toEqual(['resume', 'status'])
      await ui.unmount()
    })

    test(`two other plans: one line counts them, and a press shows them on the Plans tab (${surface})`, async ($, on) => {
      world(on, {
        rows: [
          row(plan({ stage: 'discover' }), WT),
          row(plan({ slug: 'alpha', title: 'Alpha Billing', stage: 'prd' }), undefined, 'Draft the PRD.'),
          row(plan({ slug: 'beta', title: 'Beta Search', stage: 'review' }), '/repo/.claude/worktrees/sdlc-beta', 'Review the branch.'),
          row(plan({ slug: 'old', title: 'Old Closed', stage: 'closed' }), undefined),
        ],
      })
      await start($, WT)
      const ui = await mount($, surface)
      expect(await drawn(ui)).toContain('2 other active plans: see Plans')
      expect(await drawn(ui)).not.toContain('Alpha Billing')
      expect(await buttonKeys(ui)).toEqual(['pause', 'status', 'others'])
      await ui.press({ key: 'others' })
      const text = await screen(ui)
      expect(text).toMatch(/Alpha Billing .*● plan .*Draft the PRD\./)
      expect(text).toMatch(/Beta Search .*● review .*Review the branch\./)
      expect(text).not.toContain('Old Closed')
      await ui.unmount()
    })
  }
})

const BETA_WT = '/repo/.claude/worktrees/sdlc-beta'
const betaReady = (kind: 'prd') => ({ kind, file: `${BETA_WT}/docs/cairn/plans/beta/${kind}.md`, summary: `beta ${kind} summary` })
const betaRow = (kind: 'prd' = 'prd') => row(plan({ slug: 'beta', title: 'Beta Search', stage: kind }), BETA_WT, 'Approve.', betaReady(kind))
const askingRow = () => row(plan({ slug: 'gamma', title: 'Gamma Pay', stage: 'execute', step: { stage: 'execute', name: 'asking', at: 'x' } }), '/repo/.claude/worktrees/sdlc-gamma', 'Waiting.')

describe('Waiting on you for other plans', () => {
  for (const surface of SURFACES) {
    test(`another plan's approval: its title and what waits, in its session, with Open and no Approve (${surface})`, async ($, on) => {
      world(on, { rows: [row(plan({ stage: 'discover' }), WT), betaRow('prd')] })
      await start($, WT)
      const ui = await mount($, surface)
      const text = await drawn(ui)
      expect(text).toContain('Waiting on you')
      expect(text).toContain('Beta Search · PRD approval, in its session')
      expect(await buttonKeys(ui)).toContain('open:beta')
      expect(await buttonKeys(ui)).not.toContain('approve:beta')
      await ui.unmount()
    })

    test(`a plan asking in its own session: the line and its worktree, no buttons (${surface})`, async ($, on) => {
      world(on, { rows: [row(plan({ stage: 'discover' }), WT), askingRow()] })
      await start($, WT)
      const ui = await mount($, surface)
      const text = await drawn(ui)
      expect(text).toContain('Gamma Pay: waiting for you in its session')
      expect(text).toContain('/repo/.claude/worktrees/sdlc-gamma')
      expect(await buttonKeys(ui)).toEqual(['pause', 'status'])
      await ui.unmount()
    })

    test(`nothing waiting keeps the other-plans line (${surface})`, async ($, on) => {
      world(on, { rows: [row(plan({ stage: 'discover' }), WT), row(plan({ slug: 'alpha', title: 'Alpha Billing', stage: 'prd' }), undefined, 'Draft the PRD.')] })
      await start($, WT)
      const ui = await mount($, surface)
      const text = await drawn(ui)
      expect(text).not.toContain('Waiting on you')
      expect(text).toContain('1 other active plan: see Plans')
      await ui.unmount()
    })
  }

  test('inline: a waiting plan gets a line that says its session approves, with no button, and leaves the other-plans count', async ($, on) => {
    world(on, { rows: [row(plan({ stage: 'discover' }), WT), betaRow(), askingRow(), row(plan({ slug: 'alpha', title: 'Alpha Billing', stage: 'prd' }), undefined)] })
    await start($, WT)
    const ui = await mountAs($, { placement: 'inline' })
    const text = await drawn(ui)
    expect(text).toContain('Beta Search · PRD approval, in its session')
    expect(text).toContain('Gamma Pay: waiting for you in its session')
    expect(text).toMatch(/\+1 other (active )?plan/)
    expect(await buttonKeys(ui)).toEqual(['pause', 'status'])
    await ui.unmount()
  })

  test("there is no way to approve another plan from the pane: no Approve button, and Open's viewer shows none either", async ($, on) => {
    const { w, ran } = world(on, { rows: [row(plan({ stage: 'discover' }), WT), betaRow('prd')] })
    w.files.set(betaReady('prd').file, '# Beta plan\n\nbody')
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(await buttonKeys(ui)).not.toContain('approve:beta')
    expect(await buttonKeys(ui)).not.toContain('approve')
    await ui.press({ key: 'open:beta' })
    expect(await buttonKeys(ui)).not.toContain('approve')
    expect(await buttonKeys(ui).then(k => k.some(x => x.startsWith('approve')))).toBe(false)
    expect(w.asked).toEqual([])
    expect(ran('approve')).toEqual([])
    await ui.unmount()
  })

  test("Open shows that plan's document in the viewer, read-only: no Approve for that plan", async ($, on) => {
    const { w, ran } = world(on, { rows: [row(plan({ stage: 'discover' }), WT), betaRow('prd')] })
    w.files.set(betaReady('prd').file, '# Beta PRD\n\nbody')
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'open:beta' })
    const text = await drawn(ui)
    expect(text).toContain('PRD: beta')
    expect((await ui.findAll({ type: 'Markdown' })).map((m: { text: string }) => m.text)).toEqual(['# Beta PRD\n\nbody'])
    expect((await buttonKeys(ui)).some(k => k.startsWith('approve'))).toBe(false)
    expect(ran('approve')).toEqual([])
    expect(w.approveCwds).toEqual([])
    await ui.unmount()
  })

  test('the status line names how many other plans wait on you', async ($, on) => {
    const { w } = world(on, { rows: [row(plan({ stage: 'discover' }), WT), betaRow(), askingRow()] })
    await start($, WT)
    expect(w.statuses.at(-1)).toMatch(/cairn · Discover · 2 plans wait on you$/)
  })

  test('one waiting plan reads "1 plan waits on you"; none adds nothing', async ($, on) => {
    const { w } = world(on, { rows: [row(plan({ stage: 'discover' }), WT), betaRow()] })
    await start($, WT)
    expect(w.statuses.at(-1)).toMatch(/1 plan waits on you$/)
  })
})

test('Stop now shows within one poll of a main-loop turn starting, and goes when it completes; a subagent turn is not one', async ($, on) => {
  const { clock } = world(on, { rows: [row(plan({ stage: 'discover' }), WT)] })
  await start($, WT)
  const ui = await mount($, 'terminal')
  await $.turn.start({ text: 'sub', turnId: 'turn-sub', agentId: 'agent-1' })
  await clock.advance(2_000)
  expect(await buttonKeys(ui)).toEqual(['pause', 'status'])
  await $.turn.start({ text: 'go', turnId: 'turn-1' })
  await clock.advance(2_000)
  expect(await buttonKeys(ui)).toEqual(['pause', 'stop', 'status'])
  await $.turn.complete({ turnId: 'turn-1', reason: 'answer', answer: 'done' } as never)
  await clock.advance(2_000)
  expect(await buttonKeys(ui)).toEqual(['pause', 'status'])
  await ui.unmount()
})

// `cairn status --all --json` as the CLI printed it for a learn plan on a feature branch that is not in main
// (cairn new shop, the stage set to learn, one code commit). Only the worktree paths are rebased to this test's WT.
const REAL_STATUS = {
  ok: true,
  message: '',
  plans: [{
    state: {
      schema: 1, slug: 'shop', title: 'Shop', track: 'feature', branch: 'feature/shop', base: 'main',
      created: '2026-10-21T23:03:11.084Z', updated: '2026-10-21T23:03:11.084Z', stage: 'learn', paused: null,
      approvals: {}, phases: [], evidence: {}, drift: [], log: [{ at: '2026-10-21T23:03:11.084Z', event: 'created' }],
    },
    live: true,
    worktree: WT,
    dir: `${WT}/docs/sdlc/plans/2026-10-21-shop`,
    prOpen: true,
    next: { procedure: 'learn', text: 'Capture anything worth keeping, then close the plan.' },
    openSuggestions: 0,
  }],
  modActive: false,
  openSuggestions: 0,
}

test('the pane reads PR open from a real status --all row', async ($, on) => {
  const { w } = world(on, { rows: [] })
  w.raw = JSON.stringify(REAL_STATUS)
  await start($, WT)
  const ui = await mount($, 'terminal')
  expect(await drawn(ui)).toContain('Learn · PR open')
  await ui.unmount()
})

describe('status line (FR-11)', () => {
  test('in a plan worktree it shows the plan summary', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    await start($, WT)
    expect(w.statuses.at(-1)).toBe('cairn · Build 1/4 tasks · 1 fixing')
  })

  test('tasks under way show where they are, so 0 done with work moving does not read as stuck', async ($, on) => {
    const busy = plan({
      phases: [{
        id: 'p1', name: 'Core', status: 'in_progress',
        tasks: [
          task('cart', 'Cart', { status: 'in_progress', substep: 'fixing' }),
          task('pay', 'Payments', { status: 'in_progress', substep: 'reviewing' }),
          task('auth', 'Auth', { status: 'in_progress', substep: 'reviewing' }),
          task('docs', 'Docs'),
        ],
      }],
    })
    const { w } = world(on, { rows: [row(busy, WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).toContain('0 of 4 tasks merged')
    expect(w.statuses.at(-1)).toMatch(/^cairn · Build 0\/4 tasks · 1 fixing · 2 in review/)
    await ui.unmount()
  })

  test('in a task worktree it shows its plan summary too', async ($, on) => {
    const inTask = plan({ phases: [{ id: 'p1', name: 'Core', status: 'in_progress', tasks: [task('cart', 'Cart', { status: 'in_progress', worktree: '/repo/.claude/worktrees/sdlc-shop--cart' })] }] })
    const { w } = world(on, { rows: [row(inTask, WT)], cwd: '/repo/.claude/worktrees/sdlc-shop--cart' })
    await start($, '/repo/.claude/worktrees/sdlc-shop--cart')
    expect(w.statuses.at(-1)).toMatch(/^cairn · Build/)
  })

  test('a plan kept in the main checkout does not claim the other plans\' worktrees under it', async ($, on) => {
    const rows = [row(plan({ slug: 'inplace', title: 'In Place' }), MAIN), row(plan(), WT)]
    const { w } = world(on, { rows })
    await start($, WT)
    expect(w.statuses.at(-1)).toMatch(/^cairn · Build/)
  })

  test('on main with two active plans, neither bound to the session, it shows "2 active plans"', async ($, on) => {
    const { w } = world(on, {
      cwd: MAIN,
      rows: [row(plan(), WT), row(plan({ slug: 'beta', title: 'Beta' }), '/repo/.claude/worktrees/sdlc-beta'), row(plan({ slug: 'old', stage: 'closed' }), undefined)],
    })
    await start($, MAIN)
    expect(w.statuses.at(-1)).toBe('2 active plans')
  })

  test('with no active plans it is cleared', async ($, on) => {
    const { w } = world(on, { cwd: MAIN, rows: [row(plan({ stage: 'closed' }), undefined)] })
    await start($, MAIN)
    expect(w.statuses).toEqual([undefined])
  })
})

describe('polling (FR-10, NFR-01)', () => {
  test('a poll whose state read fails outside its own catches is not an unhandled rejection, and the next tick still polls', async ($, on) => {
    // Hooks register before $ is first used. Once the state read is down, the poll's first read rejects.
    let isStateDown = false
    on('state.get', ($, e, next) => (isStateDown ? { deny: 'state is unavailable' } : next(e)))
    const { w, clock } = world(on, { rows: [row(EXECUTE, WT)] })
    let spawned = 0
    on('agent.spawn', () => ({ model: 'sonnet', agentId: `agent-${++spawned}` }))
    await start($, WT)
    isStateDown = true
    await clock.advance(2_000)
    isStateDown = false
    await $.agent.spawn({ prompt: 'p', description: 'Build · Cart', subagentType: 'cairn:implementer' })
    w.rows = [row(plan({ stage: 'review' }), WT)]
    w.mtimes.set(STATE, 2)
    await clock.advance(2_000)
    expect(w.statuses.at(-1)).toMatch(/1 running/)
  })

  test('ten idle polls stat files and start no process', async ($, on) => {
    const { w, clock } = world(on, { rows: [row(EXECUTE, WT)] })
    await start($, WT)
    const before = w.runs.length
    for (let i = 0; i < 10; i++) await clock.advance(2_000)
    expect(w.runs.length).toBe(before)
  })

  test('a changed state.json is shown within one poll, with one CLI read', async ($, on) => {
    const { w, clock, statusReads } = world(on, { rows: [row(plan({ stage: 'discover' }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    const reads = statusReads()
    w.rows = [row(plan({ stage: 'prd' }), WT)]
    w.mtimes.set(STATE, 2)
    await clock.advance(2_000)
    expect(statusReads()).toBe(reads + 1)
    expect(await drawn(ui)).toContain('PRD')
    expect(w.statuses.at(-1)).toBe('cairn · PRD')
    await clock.advance(2_000)
    expect(statusReads()).toBe(reads + 1)
    await ui.unmount()
  })

  test('a document written with no state.json change is noticed: the PRD card shows within one poll', async ($, on) => {
    const { w, clock } = world(on, { rows: [row(plan({ stage: 'prd' }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).not.toContain('Waiting on you')
    // The agent writes prd.md; nothing in the plan's state changes until the approval.
    w.rows = [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))]
    w.mtimes.set(`${WT}/docs/cairn/plans/shop/prd.md`, 1)
    await clock.advance(2_000)
    expect(await drawn(ui)).toContain('Waiting on you: prd approval')
    expect((await buttonKeys(ui)).filter(k => k === 'readall' || k === 'approve')).toEqual(['readall', 'approve'])
    await ui.unmount()
  })

  test('a partial state.json keeps the last good view and is read again on the next poll (Review focus 3)', async ($, on) => {
    const { w, clock, statusReads } = world(on, { rows: [row(plan({ stage: 'discover' }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    // Mid-write the CLI cannot parse the file, so it leaves the plan out of its list.
    w.rows = []
    w.mtimes.set(STATE, 2)
    await clock.advance(2_000)
    expect(await drawn(ui)).toContain('Discover')
    expect(await buttonKeys(ui)).toEqual(['pause', 'status'])
    // The write finished: the next poll reads again, though the mtime did not move.
    w.rows = [row(plan({ stage: 'prd' }), WT)]
    const reads = statusReads()
    await clock.advance(2_000)
    expect(statusReads()).toBe(reads + 1)
    expect(await drawn(ui)).toContain('PRD')
    await ui.unmount()
  })

  test('output that is not JSON keeps the last good view, and a second failure waits for the next change', async ($, on) => {
    const { w, clock, statusReads } = world(on, { rows: [row(plan({ stage: 'discover' }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    w.raw = '{"ok": tr'
    w.mtimes.set(STATE, 2)
    await clock.advance(2_000)
    await clock.advance(2_000)
    const reads = statusReads()
    await clock.advance(2_000)
    await clock.advance(2_000)
    expect(statusReads()).toBe(reads)
    expect(await drawn(ui)).toContain('Discover')
    w.raw = undefined
    w.rows = [row(plan({ stage: 'plan' }), WT)]
    w.mtimes.set(STATE, 3)
    await clock.advance(2_000)
    expect(await drawn(ui)).toContain('Plan')
    await ui.unmount()
  })

  test('a list cut short says the pane is out of date, once, and the next good read clears it', async ($, on) => {
    const { w, clock } = world(on, { rows: [row(plan({ stage: 'discover' }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    w.isCut = true
    w.mtimes.set(STATE, 2)
    await clock.advance(2_000)
    expect(await drawn(ui)).not.toContain('Out of date')
    await clock.advance(2_000)
    expect(await drawn(ui)).toContain('Out of date: the list of plans is too long to read. Showing ')
    w.mtimes.set(STATE, 3)
    await clock.advance(2_000)
    await clock.advance(2_000)
    expect(w.toasts.filter(x => x.includes('out of date'))).toHaveLength(1)
    w.isCut = false
    w.mtimes.set(STATE, 4)
    await clock.advance(2_000)
    expect(await drawn(ui)).not.toContain('Out of date')
    await ui.unmount()
  })

  test('a new plan worktree is noticed through the worktrees folder', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [row(plan(), WT)] })
    w.mtimes.set('/repo/.git/worktrees', 1)
    await start($, MAIN)
    w.rows = [...w.rows, row(plan({ slug: 'beta', title: 'Beta' }), '/repo/.claude/worktrees/sdlc-beta')]
    w.mtimes.set('/repo/.git/worktrees', 2)
    await clock.advance(2_000)
    expect(w.statuses.at(-1)).toBe('2 active plans')
  })

  test('a new plan on a feature or fix branch is noticed through its refs folder, and a missing folder does not stop the poll', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [row(plan(), WT)] })
    w.mtimes.set('/repo/.git/refs/heads/feature', 1)
    await start($, MAIN)
    w.rows = [...w.rows, row(plan({ slug: 'gamma', title: 'Gamma' }), '/repo/.claude/worktrees/sdlc-gamma')]
    w.mtimes.set('/repo/.git/refs/heads/feature', 2)
    await clock.advance(2_000)
    expect(w.statuses.at(-1)).toBe('2 active plans')
  })
})

describe('only the session\'s own plan is shown as its own', () => {
  const OTHER = '/repo/.claude/worktrees/sdlc-other'

  test('from the repo root, the only open plan is not taken as the session\'s own', async ($, on) => {
    const { w } = world(on, { cwd: MAIN, rows: [row(plan({ stage: 'review' }), WT)] })
    await start($, MAIN)
    const ui = await mount($, 'terminal')
    expect(w.statuses.at(-1)).toBe('1 active plan')
    const text = await drawn(ui)
    expect(text).toContain('This session is not in a plan.')
    expect(text).toContain('1 other active plan: see Plans')
    expect(text).not.toContain('Acme Storefront')
    await ui.unmount()
  })

  test('a session whose plan closed does not take the one plan left open in the repo', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [row(EXECUTE, WT)] })
    await start($, MAIN)
    // A cairn command naming the plan's worktree links the plan to this session.
    await claim($)
    w.mtimes.set(STATE, 2)
    await clock.advance(2_000)
    expect(w.statuses.at(-1)).toMatch(/^cairn · Build/)
    // The plan ships and closes; another session's plan is now the only one open.
    w.rows = [row(plan({ stage: 'closed' }), WT), row(plan({ slug: 'other', title: 'Other', stage: 'review' }), OTHER)]
    w.mtimes.set(STATE, 3)
    await clock.advance(2_000)
    const ui = await mount($, 'terminal')
    const text = await drawn(ui)
    // The other session's plan is only counted: not this pane's header, approvals or status line.
    expect(text).toContain('1 other active plan: see Plans')
    expect(text).not.toMatch(/^cairn\nOther · Review/)
    expect(w.statuses.at(-1)).not.toMatch(/Review/)
    await ui.unmount()
  })
})

describe('opening the pane (FR-08)', () => {
  test('in a plan worktree the pane opens at session start', async ($, on) => {
    const { w } = world(on, { rows: [row(plan(), WT)] })
    await start($, WT)
    expect(w.opens).toEqual(['cairn'])
    expect(w.toasts).toEqual([])
  })

  test('on main it opens for exactly one active plan', async ($, on) => {
    const { w } = world(on, { cwd: MAIN, rows: [row(plan(), WT)] })
    await start($, MAIN)
    expect(w.opens).toEqual(['cairn'])
  })

  test('on main with several active plans it still opens', async ($, on) => {
    const { w } = world(on, { cwd: MAIN, rows: [row(plan(), WT), row(plan({ slug: 'beta' }), '/repo/.claude/worktrees/sdlc-beta')] })
    await start($, MAIN)
    expect(w.opens).toEqual(['cairn'])
  })

  test('when the pane is not placed, the reason is a toast', async ($, on) => {
    const reason = 'an unrequested pane needs 144 columns; the terminal has 100'
    const { w } = world(on, { rows: [row(plan(), WT)], placed: reason })
    await start($, WT)
    expect(w.toasts.join('\n')).toContain(reason)
  })

  test('/cairn-pane opens it, and says why when it cannot be placed', async ($, on) => {
    const { w } = world(on, { cwd: MAIN, rows: [row(plan(), WT), row(plan({ slug: 'beta' }), undefined)] })
    await start($, MAIN)
    expect((await command($, 'cairn-pane')).text).toMatch(/open/)
    expect(w.opens).toEqual(['cairn', 'cairn'])
    w.placed = 'the terminal is 100 columns; a pane needs 110'
    const out = await command($, 'cairn-pane')
    expect(out.text).toContain('the terminal is 100 columns; a pane needs 110')
    expect(w.toasts.join('\n')).toContain('the terminal is 100 columns; a pane needs 110')
  })

  test('outside a git repo it opens with no plan reads', async ($, on) => {
    const { w } = world(on, { rows: [row(plan(), WT)], cwd: '/tmp', isGitRepo: false })
    await start($, '/tmp')
    expect(w.registered).toEqual(expect.arrayContaining(['cairn-pane', 'cairn-approve', 'cairn-level']))
    expect(w.runs).toEqual([])
    expect(w.opens).toEqual(['cairn'])
  })

  test('a repo made after the session started is found on a later poll, and its approval shows', async ($, on) => {
    const init = { rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))], cwd: WT, isGitRepo: false }
    const { w, clock } = world(on, init)
    await start($, WT)
    await clock.advance(2_000)
    expect(w.runs).toEqual([])

    // `git init` ran in the session's folder.
    init.isGitRepo = true
    await clock.advance(2_000)
    await until(clock, () => w.runs.length > 0)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).toContain('Waiting on you: prd approval')
    await ui.unmount()
  })
})

const SHIP_STOP = plan({ stage: 'execute', approvals: { prd: { via: 'human' } } })
const shipRow = () => row(SHIP_STOP, WT, undefined, ready('prd'))

describe('pane buttons (FR-05, FR-12, FR-17)', () => {
  test('Approve approves once through the secret path, with no dialog', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [shipRow()] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'approve' })
    await until(clock, () => ran('approve').length > 0 && w.toasts.length > 0)
    expect(w.asked).toEqual([])
    expect(ran('approve')).toEqual([['approve', 'prd']])
    expect(w.secrets).toHaveLength(1)
    expect(w.toasts.join('\n')).toMatch(/prd approved/)
    // Until the plans are read again the card says so, with no button left to press.
    expect(await drawn(ui)).toContain('Approved')
    expect(await ui.find({ key: 'approve' })).toBeUndefined()
    await ui.unmount()
  })

  test('two presses in a row run one approval', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [shipRow()] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await Promise.all([ui.press({ key: 'approve' }), ui.press({ key: 'approve' }).catch(() => undefined)])
    await until(clock, () => w.toasts.length > 0)
    await clock.settle()
    expect(ran('approve')).toEqual([['approve', 'prd']])
    await ui.unmount()
  })

  test('a PRD edited after its approval shows its approval again, and Approve runs it', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [row(plan({ stage: 'execute' }), WT, undefined, ready('prd'))] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).not.toContain('This session is not in a plan')
    await ui.press({ key: 'approve' })
    await until(clock, () => ran('approve').length > 0 && w.toasts.length > 0)
    expect(ran('approve')).toEqual([['approve', 'prd']])
    await ui.unmount()
  })

  test('an approval that is refused says why on the card, with the button still there', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    w.rows = [row(plan({ stage: 'prd' }), WT)]
    await ui.press({ key: 'approve' })
    await until(clock, () => w.toasts.length > 0)
    expect(ran('approve')).toEqual([])
    expect(await drawn(ui)).toContain('Not approved: plan "shop" is not waiting for prd approval')
    expect(await ui.find({ key: 'approve' })).toBeDefined()
    await ui.unmount()
  })

  test('with the list of plans cut short, Approve still approves: the plan is read by itself', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [shipRow()] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    w.isCut = true
    await ui.press({ key: 'approve' })
    await until(clock, () => w.toasts.length > 0)
    expect(ran('approve')).toEqual([['approve', 'prd']])
    expect(w.toasts.join('\n')).toMatch(/prd approved/)
    await ui.unmount()
  })

  test('with neither the list nor the plan readable, Approve says the read failed, not that there is no plan', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [shipRow()] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    w.isCut = true
    w.rows = []
    await ui.press({ key: 'approve' })
    await until(clock, () => w.toasts.length > 0)
    expect(ran('approve')).toEqual([])
    expect(w.toasts.join('\n')).toContain('the list of plans is too long to read, so nothing was approved')
    expect(w.toasts.join('\n')).not.toMatch(/no plan/)
    await ui.unmount()
  })

  test('a menu approval and a button approval back to back, on the session\'s one plan, each use their own secret, and both land (Review focus 2)', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    const q = 'Approve the PRD? [cairn:approve prd shop]'
    const menu = await $.tool.call({
      tool: 'AskUserQuestion',
      questions: [{ question: q, header: 'cairn', multiSelect: false, options: [{ label: 'Approve', description: 'ok' }, { label: 'Revise', description: 'no' }] }],
    } as never)
    // The PRD is edited after that approval; the pane reads the waiting plan on its next poll.
    w.rows = [shipRow()]
    w.mtimes.set(STATE, 2)
    await clock.advance(2_000)
    await ui.press({ key: 'approve' })
    await until(clock, () => ran('approve').length > 1 && w.toasts.some(t => /prd approved/.test(t)))
    expect(ran('approve')).toEqual([['approve', 'prd'], ['approve', 'prd']])
    expect(new Set(w.secrets).size).toBe(2)
    expect(menu.context?.join()).toMatch(/prd approved/)
    expect(w.toasts.join('\n')).toMatch(/prd approved/)
    await ui.unmount()
  })

  test('Approve while the chat asks for this same stop approves with no second dialog, and the chat question closes', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [shipRow()] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    w.holdAsks = true
    const q = 'Approve the record? [cairn:approve prd shop]'
    const menu = $.tool.call({
      tool: 'AskUserQuestion',
      questions: [{ question: q, header: 'cairn', multiSelect: false, options: [{ label: 'Approve', description: 'ok' }, { label: 'Revise', description: 'no' }] }],
    } as never)
    await until(clock, () => w.asked.length > 0)
    await ui.press({ key: 'approve' })
    await until(clock, () => ran('approve').length > 0 && w.toasts.some(t => /prd approved/.test(t)))
    expect(w.asked.map(a => a.question)).toEqual([q])
    expect(ran('approve')).toEqual([['approve', 'prd']])
    expect(((await menu).result as { answers: Record<string, string> }).answers[q]).toBe('Already approved from the pane')
    await ui.unmount()
  })

  test('Approve while the chat asks something else approves, and leaves that question open', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [shipRow()] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    w.holdAsks = true
    let isAnswered = false
    const other = $.tool.call({
      tool: 'AskUserQuestion',
      questions: [{ question: 'Which template first?', header: 'Pick', multiSelect: false, options: [{ label: 'Clinical', description: 'a' }, { label: 'Modern', description: 'b' }] }],
    } as never).then(() => { isAnswered = true })
    await until(clock, () => w.asked.length > 0)
    await ui.press({ key: 'approve' })
    await until(clock, () => w.toasts.length > 0)
    expect(w.asked).toHaveLength(1)
    expect(ran('approve')).toEqual([['approve', 'prd']])
    expect(isAnswered).toBe(false)
    w.release.forEach(r => r())
    await other
    await ui.unmount()
  })

  test('Pause writes the handoff and runs cairn pause', async ($, on) => {
    const { ran } = world(on, { rows: [row(EXECUTE, WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'pause' })
    expect(ran('pause')).toEqual([['pause']])
    await ui.unmount()
  })

  test('Stop now with no turn running pauses with mode now', async ($, on) => {
    const { ran } = world(on, { rows: [row(EXECUTE, WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'stop' })
    expect(ran('pause')).toEqual([['pause', '--now']])
    await ui.unmount()
  })

  test('Stop now with a running turn aborts that turn', async ($, on) => {
    const { w, clock } = world(on, { rows: [row(plan({ stage: 'discover' }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await $.turn.start({ text: 'go', turnId: 'turn-1' })
    await clock.advance(2_000)
    await ui.press({ key: 'stop' })
    expect(w.aborts).toEqual(['turn-1'])
    await ui.unmount()
  })

  test('Resume on the paused plan runs cairn resume', async ($, on) => {
    const { ran } = world(on, { rows: [row(plan({ paused: { at: '2026-03-01T11:50:00.000Z', mode: 'drain' } }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'resume' })
    expect(ran('resume')).toEqual([['resume']])
    await ui.unmount()
  })

  test('Status runs /cairn:status', async ($, on) => {
    const { w } = world(on, { rows: [row(plan(), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'status' })
    expect(w.commands).toEqual(['cairn:status'])
    await ui.unmount()
  })

  test('Resume on another plan runs cairn resume <slug> and shows its worktree and open command (FR-17)', async ($, on) => {
    const { w, ran } = world(on, { cwd: MAIN, rows: [row(plan({ slug: 'alpha', title: 'Alpha', stage: 'prd' }), undefined)] })
    await start($, MAIN)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:plans' })
    await ui.press({ key: 'lane:alpha' })
    await ui.press({ key: 'resume:alpha' })
    expect(ran('resume')).toEqual([['resume', 'alpha']])
    expect(w.toasts.join('\n')).toContain('/repo/.claude/worktrees/sdlc-alpha')
    expect(w.toasts.join('\n')).toContain('cd /repo/.claude/worktrees/sdlc-alpha && claude')
    await ui.unmount()
  })

  test('Resume on a plan whose branch is gone toasts why and reads the list again', async ($, on) => {
    const { w, statusReads } = world(on, { cwd: MAIN, rows: [row(plan({ slug: 'alpha', title: 'Alpha', stage: 'prd' }), undefined)], branchGone: true })
    await start($, MAIN)
    const ui = await mount($, 'terminal')
    const reads = statusReads()
    w.rows = []
    await ui.press({ key: 'tab:plans' })
    await ui.press({ key: 'lane:alpha' })
    await ui.press({ key: 'resume:alpha' })
    expect(w.toasts.join('\n')).toMatch(/branch sdlc\/alpha is gone/)
    expect(statusReads()).toBe(reads + 1)
    expect(await drawn(ui)).toContain('No plan in progress.')
    await ui.unmount()
  })
})

describe('/cairn-approve (FR-05)', () => {
  test('with nothing waiting it refuses with "nothing is waiting" and asks nothing', async ($, on) => {
    const { w, ran } = world(on, { rows: [row(EXECUTE, WT)] })
    await start($, WT)
    const out = await command($, 'cairn-approve')
    expect(out.text).toMatch(/nothing is ready/)
    expect(w.asked).toEqual([])
    expect(ran('approve')).toEqual([])
  })

  test('typed by the person, it approves the stop waiting on this plan with no dialog', async ($, on) => {
    const { w, ran } = world(on, { rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))] })
    await start($, WT)
    const out = await command($, 'cairn-approve')
    expect(w.asked).toEqual([])
    expect(ran('approve')).toEqual([['approve', 'prd']])
    expect(out.text).toMatch(/prd approved/)
  })

  test('run by anything but the person, it confirms first, Cancel on top', async ($, on) => {
    const { w, ran } = world(on, { rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))], answer: 'Cancel' })
    await start($, WT)
    const run = () => $.command.run({ command: 'cairn-approve', args: '', origin: { kind: 'plugin', name: 'other' } } as never) as Promise<{ text?: string }>
    expect((await run()).text).toMatch(/not approved/)
    expect(w.asked).toEqual([{ question: 'Approve the PRD of plan shop?', options: ['Cancel', 'Approve'] }])
    expect(ran('approve')).toEqual([])
    w.answer = 'Approve'
    expect((await run()).text).toMatch(/prd approved/)
  })

  test('from a folder that is not the plan\'s, with the list cut short, it finds the plan by its branch', async ($, on) => {
    const { w, ran } = world(on, { cwd: MAIN, rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))] })
    shellOk(on)
    await claim($)
    w.isCut = true
    w.worktrees = `worktree /repo\nHEAD a\nbranch refs/heads/main\n\nworktree ${WT}\nHEAD b\nbranch refs/heads/feature/shop\n\n`
    const out = await command($, 'cairn-approve')
    expect(out.text).toMatch(/prd approved/)
    expect(ran('approve')).toEqual([['approve', 'prd']])
    expect(w.approveCwds).toEqual([WT])
  })

  test('with nothing readable it says the read failed', async ($, on) => {
    const { w, ran } = world(on, { cwd: MAIN, rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))] })
    await start($, MAIN)
    w.isCut = true
    const out = await command($, 'cairn-approve')
    expect(out.text).toContain('the list of plans is too long to read; nothing was approved')
    expect(ran('approve')).toEqual([])
  })

  test('a kind other than prd refuses: the PRD is the only approval', async ($, on) => {
    const { ran } = world(on, { rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))] })
    await start($, WT)
    const out = await command($, 'cairn-approve', 'plan')
    expect(out.text).toMatch(/"plan" is not an approval/)
    expect(ran('approve')).toEqual([])
  })

  test('a word that is not a stop kind refuses', async ($, on) => {
    const { ran } = world(on, { rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))] })
    await start($, WT)
    const out = await command($, 'cairn-approve', 'everything')
    expect(out.text).toMatch(/not an approval/)
    expect(ran('approve')).toEqual([])
  })

  test('with no active plan it refuses', async ($, on) => {
    const { ran } = world(on, { cwd: MAIN, rows: [row(plan({ stage: 'closed' }), WT)] })
    await start($, MAIN)
    const out = await command($, 'cairn-approve')
    expect(out.text).toMatch(/no plan of this session's own here/)
    expect(ran('approve')).toEqual([])
  })
})

describe('approval card and pressable cards (FR-11..FR-14)', () => {
  const PRD_FILE = `${WT}/docs/cairn/plans/shop/prd.md`

  test('Approve on a ready card approves once through the secret path', async ($, on) => {
    const { w, ran, clock } = world(on, { rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'approve' })
    await until(clock, () => ran('approve').length > 0)
    expect(ran('approve')).toEqual([['approve', 'prd']])
    expect(w.secrets).toHaveLength(1)
    await ui.unmount()
  })

  test('pressing an agent card views that agent; the Main and approval cards view the main conversation', async ($, on) => {
    const { w, clock } = world(on, { rows: [row(plan({ stage: 'prd' }), WT, undefined, ready('prd'))] })
    on('agent.spawn', () => ({ model: 'sonnet', agentId: 'agent-1' }))
    await start($, WT)
    const ui = await mount($, 'terminal')
    await $.agent.spawn({ prompt: 'p', description: 'Draft the PRD', subagentType: 'cairn:implementer' })
    await clock.advance(1_000)
    expect(await cardKeys(ui)).toEqual(['approval', 'main', 'agent:agent-1'])
    await ui.press({ key: 'agent:agent-1' })
    await ui.press({ key: 'main' })
    await ui.press({ key: 'approval' })
    expect(w.views).toEqual([{ agentId: 'agent-1' }, {}, {}])
    await ui.unmount()
  })

  test('a refused view is a toast, not a throw', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.viewDeny = 'no agent holds that id'
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'main' })
    expect(w.toasts.join()).toContain('no agent holds that id')
    await ui.unmount()
  })
})

describe('History tab (FR-07)', () => {
  test('shows every plan log entry, newest first, in the stage color', async ($, on) => {
    const log = Array.from({ length: 12 }, (_, i) => ({ at: `2026-03-01T12:${String(i).padStart(2, '0')}:00.000Z`, event: 'task done', detail: `t-${String(i + 1).padStart(2, '0')}` }))
    world(on, { rows: [row(plan({ ...EXECUTE, log }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:history' })
    const text = await drawn(ui)
    for (let i = 1; i <= 12; i++) expect(text).toContain(`Task done: t-${String(i).padStart(2, '0')}`)
    expect(text.indexOf('Task done: t-12')).toBeLessThan(text.indexOf('Task done: t-01'))
    expect(text.indexOf('Task done: t-12')).toBeLessThan(text.indexOf('Task done: t-11'))
    // The timeline's own lines: the bar below it draws the active step in the stage color too.
    const timeline = (await ui.find({ type: 'Box', key: 'timeline' }))!.children as { props: { color?: string }; children: string[] }[]
    const inStage = timeline.filter(n => n.props.color === 'yellowBright').map(n => n.children.join(''))
    expect(inStage.some((t: string) => t.endsWith('Task done: t-12'))).toBe(true)
    expect(inStage.length).toBe(12)
    await ui.unmount()
  })

  test('an agent finish appears in the timeline with its time', async ($, on) => {
    world(on, { rows: [row(EXECUTE, WT)] })
    on('agent.spawn', () => ({ model: 'sonnet', agentId: 'agent-1' }))
    await start($, WT)
    const ui = await mount($, 'terminal')
    await $.agent.spawn({ prompt: 'p', description: 'Build · Pane cards', subagentType: 'cairn:implementer' })
    await $.turn.start({ text: 'p', turnId: 't1', agentId: 'agent-1' })
    await $.turn.complete({ turnId: 't1', agentId: 'agent-1', reason: 'answer', answer: 'done', durationMs: 372_000, usage: { input_tokens: 40_000, output_tokens: 2_000 } } as never)
    await ui.press({ key: 'tab:history' })
    expect(await drawn(ui)).toMatch(/\d{2}:\d{2} Finished /)
    await ui.unmount()
  })
})

describe('agent cards', () => {
  test('a spawned agent gets a card with its steps and action; it finishes green, lingers, then drops off', async ($, on) => {
    const { clock } = world(on, { rows: [row(EXECUTE, WT)] })
    on('agent.spawn', () => ({ model: 'sonnet', agentId: 'agent-1' }))
    await start($, WT)
    const ui = await mount($, 'terminal')
    await $.agent.spawn({ prompt: 'p', description: 'Build · Pane cards', subagentType: 'cairn:implementer' })
    await $.turn.start({ text: 'p', turnId: 't1', agentId: 'agent-1' })
    await $.tool.call({ tool: 'Bash', command: 'npm test', agentId: 'agent-1' } as never)
    await clock.advance(1_000)
    let text = await drawn(ui)
    expect(text).toContain('Pane cards')
    expect(text).not.toContain('Build · Pane cards')
    expect(text).toContain('sonnet')
    expect(text).toContain('Build · building')
    expect(text).toContain(' 1 step ───╯')
    expect(text).not.toContain('1 steps')
    await $.turn.complete({ turnId: 't1', agentId: 'agent-1', reason: 'answer', answer: 'done', durationMs: 372_000, usage: { input_tokens: 40_000, output_tokens: 2_000 } } as never)
    text = await drawn(ui)
    const lines = (await ui.findAll({ type: 'Button' })).map((b: { text: string }) => b.text)
    expect(lines.some((l: string) => l.endsWith('✓ agent done 6:12 │'))).toBe(true)
    expect(text).toContain('42k tokens')
    await clock.advance(61_000)
    expect(await drawn(ui)).not.toContain(' completed ')
    await ui.unmount()
  })

  test('the status line counts tasks by where they are, not their agents', async ($, on) => {
    const { w, clock } = world(on, { rows: [row(EXECUTE, WT)] })
    on('agent.spawn', () => ({ model: 'sonnet', agentId: 'agent-1' }))
    await start($, WT)
    await $.agent.spawn({ prompt: 'p', description: 'Build · Cart', subagentType: 'cairn:implementer' })
    await clock.advance(2_000)
    expect(w.statuses.at(-1)).toBe('cairn · Build 1/4 tasks · 1 fixing')
  })

  test('a closed plan still opens the pane, showing no plan in progress', async ($, on) => {
    const { w } = world(on, { rows: [row(plan({ stage: 'closed' }), WT)] })
    await start($, WT)
    expect(w.opens).toEqual(['cairn'])
  })
})

describe('tool phrases and durations', () => {
  test('phrase names what a tool call does in plain words', () => {
    expect(phrase({ tool: 'Edit', file_path: '/repo/plugins/cairn/hooks/mod/pane.tsx' })).toBe('editing mod/pane.tsx')
    expect(phrase({ tool: 'Read', file_path: 'a.ts' })).toBe('reading a.ts')
    expect(phrase({ tool: 'Grep' })).toBe('searching')
    expect(phrase({ tool: 'Bash', command: 'npm test -- --watch' })).toBe('running tests')
    expect(phrase({ tool: 'Bash', command: 'git merge sdlc/x' })).toBe('merging')
    expect(phrase({ tool: 'Bash', command: 'cairn status --json' })).toBe('updating the plan')
    expect(phrase({ tool: 'Bash', command: 'ls -la /a/very/long/path/that/goes/on/and/on/and/on' })).toBe('ls')
    expect(phrase({ tool: 'Agent' })).toBe('starting an agent')
    expect(phrase({ tool: 'WebFetch' })).toBe('webfetch')
  })

  test('fmtDuration reads 6m 12s, 45s and 1h 05m', () => {
    expect(fmtDuration(372_000)).toBe('6m 12s')
    expect(fmtDuration(45_000)).toBe('45s')
    expect(fmtDuration(3_900_000)).toBe('1h 05m')
    expect(fmtDuration(2_400_000, true)).toBe('40m')
  })
})

test('tool calls run while the session state is unreadable (NFR-07)', async ($, on) => {
  world(on, { rows: [row(plan(), WT)] })
  // Once the session is up, every state read fails. The engine itself skips a ui.render hook that throws (and the
  // test kit fails any test where one does), so this checks cairn's own tool-call hooks under the same fault.
  let isStateDown = false
  on('state.get', ($, e, next) => (isStateDown ? { deny: 'state is unavailable' } : next(e)))
  await start($, WT)
  isStateDown = true
  const got = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(got.deny).toBeUndefined()
  expect(got.result).toEqual({ stdout: 'shell ran it', stderr: '', interrupted: false })
})

describe('tabs and the Now view (FR-01..FR-06, FR-19)', () => {
  /** Registers the spawn answer; call before the first use of $. */
  const ids = (on: On, list: string[]) => {
    let n = 0
    on('agent.spawn', () => ({ model: 'sonnet', agentId: list[n++] ?? 'x' }))
  }
  const spawn = async ($: any, ids: string[]) => {
    for (const id of ids) await $.agent.spawn({ prompt: 'p', description: `Build · ${id}`, subagentType: 'cairn:implementer' })
  }

  test('the pane opens on Now with a tab row; each tab shows its content', async ($, on) => {
    world(on, { rows: [row(EXECUTE, WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect((await ui.findAll({ type: 'Button' })).map((b: { key: string }) => b.key).filter(isTab)).toEqual(['tab:now', 'tab:plans', 'tab:history', 'tab:records', 'tab:changelog'])
    expect(await drawn(ui)).toContain('Main session')
    await ui.press({ key: 'tab:history' })
    expect(await drawn(ui)).not.toContain('History is coming')
    expect(await drawn(ui)).not.toContain('Main session')
    await ui.press({ key: 'tab:records' })
    expect(await drawn(ui)).toContain('No finished plans yet.')
    await ui.press({ key: 'tab:now' })
    expect(await drawn(ui)).toContain('Main session')
    await ui.unmount()
  })

  test('Main session is the first card, above both working agents', async ($, on) => {
    const { clock } = world(on, { rows: [row(EXECUTE, WT)] })
    ids(on, ['agent-1', 'agent-2'])
    await start($, WT)
    const ui = await mount($, 'terminal')
    await spawn($, ['agent-1', 'agent-2'])
    await clock.advance(1_000)
    expect((await cardKeys(ui)).filter(k => !k.startsWith('task:'))).toEqual(['main', 'agent:agent-1', 'agent:agent-2'])
    await ui.unmount()
  })

  test('an agent card is 5 lines before, during and after a tool call, and every line views that agent', async ($, on) => {
    const { w, clock } = world(on, { rows: [row(EXECUTE, WT)] })
    ids(on, ['agent-1'])
    await start($, WT)
    const ui = await mount($, 'terminal')
    await spawn($, ['agent-1'])
    await clock.advance(1_000)
    const cardLines = async () => (await ui.findAll({ type: 'Button' })).map((b: { key: string }) => b.key).filter((k: string) => k.startsWith('agent:agent-1'))
    const expected = ['agent:agent-1', 'agent:agent-1:status', 'agent:agent-1:model', 'agent:agent-1:activity', 'agent:agent-1:end']
    expect(await cardLines()).toEqual(expected)
    await $.turn.start({ text: 'p', turnId: 't1', agentId: 'agent-1' })
    await $.tool.call({ tool: 'Bash', command: 'npm test', agentId: 'agent-1' } as never)
    await clock.advance(1_000)
    expect(await cardLines()).toEqual(expected)
    for (const key of expected) await ui.press({ key })
    expect(w.views).toEqual(expected.map(() => ({ agentId: 'agent-1' })))
    await ui.unmount()
  })

  const COLORS: [string, string][] = [
    ['discover', 'cyan'], ['repro', 'red'], ['prd', 'magenta'], ['plan', 'blue'], ['execute', 'yellowBright'],
    ['verify', 'greenBright'], ['review', 'magentaBright'], ['ship', 'cyanBright'], ['learn', 'blueBright'],
  ]
  for (const [stage, color] of COLORS) {
    test(`${stage}: the header and bar use ${color}; a working card's border stays orange`, async ($, on) => {
      const done = task('a', 'A', { status: 'done' })
      const { clock } = world(on, { rows: [row(plan({ stage, phases: [{ id: 'p1', name: 'Core', status: 'in_progress', tasks: [done] }] }), WT)] })
    ids(on, ['agent-1'])
      await start($, WT)
      const ui = await mount($, 'terminal')
      await spawn($, ['agent-1'])
      await clock.advance(1_000)
      const inColor = (await ui.findAll({ type: 'Text' })).filter((n: { props: { color?: string } }) => n.props.color === color).map((t: { text: string }) => t.text)
      expect(inColor.some((t: string) => t.includes('Acme Storefront'))).toBe(true)
      expect(inColor.some((t: string) => t.includes(stage === 'execute' ? '1 of 1 tasks merged' : '1/1 tasks'))).toBe(true)
      expect(inColor.some((t: string) => t.startsWith('╭ 1 · '))).toBe(false)
      const border = (await ui.findAll({ type: 'Text' })).find((n: { text: string }) => n.text.startsWith('╭ 1 · '))
      expect(border.props.color).toBe('#ff8700')
      await ui.unmount()
    })
  }

  test('Now shows neither the timeline nor a follow-up count', async ($, on) => {
    const { clock } = world(on, { rows: [{ ...row(EXECUTE, WT), openSuggestions: 3 } as Row] })
    ids(on, ['agent-1'])
    await start($, WT)
    const ui = await mount($, 'terminal')
    await spawn($, ['agent-1'])
    await clock.advance(1_000)
    expect(await drawn(ui)).not.toMatch(/suggestion|follow-up|Polish/)
    await ui.unmount()
  })

  test('with no ready value there is no stop card and no waiting text', async ($, on) => {
    world(on, { rows: [row(plan({ stage: 'prd' }), WT, 'Draft the PRD.')] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).not.toMatch(/Waiting on you/i)
    expect(await cardKeys(ui)).not.toContain('approval')
    await ui.unmount()
  })
})

describe('Records tab (FR-08, FR-09)', () => {
  const rec = (slug: string, date: string, over: Record<string, unknown> = {}) => ({
    slug, title: `Plan ${slug}`, date, stage: 'closed', why: `why ${slug}`, record: `/repo/docs/sdlc/plans/${slug}/RECORD.md`, followUps: [], ...over,
  })

  test('lists the plans as given, in progress first, each with date, name and why; none before a press', async ($, on) => {
    const { w, statusReads, ran } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('live', '2026-10-21', { stage: 'execute', record: undefined }), rec('newer', '2026-10-20'), rec('older', '2026-09-03')]
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(ran('records')).toEqual([])
    await ui.press({ key: 'tab:records' })
    expect(ran('records')).toHaveLength(1)
    const text = await drawn(ui)
    expect(text.indexOf('In progress · Plan live')).toBeGreaterThanOrEqual(0)
    expect(text.indexOf('In progress · Plan live')).toBeLessThan(text.indexOf('Oct 20 · Plan newer'))
    expect(text.indexOf('Oct 20 · Plan newer')).toBeLessThan(text.indexOf('Sep 3 · Plan older'))
    expect(text).toContain('why older')
    expect(statusReads()).toBeGreaterThan(0)
    await ui.unmount()
  })

  test('with no records it says so', async ($, on) => {
    world(on, { rows: [row(EXECUTE, WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:records' })
    expect(await drawn(ui)).toContain('No finished plans yet.')
    await ui.unmount()
  })

  test('with only in-progress plans it still says there are no finished plans, below the in-progress row', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('live', '2026-10-21', { stage: 'execute', record: undefined })]
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:records' })
    const text = await drawn(ui)
    expect(text).toContain('In progress · Plan live')
    expect(text.indexOf('In progress · Plan live')).toBeLessThan(text.indexOf('No finished plans yet.'))
    await ui.unmount()
  })

  test('opening a record shows its text and open follow-ups; Back returns to the list', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('a', '2026-10-20', { followUps: [{ text: 'tidy the cache', area: 'quality', status: 'open' }, { text: 'old thing', area: 'docs', status: 'done' }] }), rec('b', '2026-09-03')]
    w.files.set('/repo/docs/sdlc/plans/a/RECORD.md', '# Record A\n\nit shipped')
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:records' })
    await ui.press({ key: 'record:a' })
    const md = (await ui.findAll({ type: 'Markdown' })).map((m: { text: string }) => m.text)
    expect(md[0]).toBe('# Record A\n\nit shipped')
    expect(md[1]).toContain('tidy the cache')
    expect(md[1]).not.toContain('old thing')
    await ui.press({ key: 'back' })
    expect(await drawn(ui)).toContain('Plan b')
    expect(await ui.findAll({ type: 'Markdown' })).toHaveLength(0)
    await ui.unmount()
  })

  test('a closed plan without a record says so', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('gone', '2026-10-20', { record: undefined })]
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:records' })
    await ui.press({ key: 'record:gone' })
    expect(await drawn(ui)).toContain('No record for this plan.')
    await ui.unmount()
  })

  test('a dated plan folder is watched through dir', async ($, on) => {
    const { w } = world(on, { rows: [{ ...row(EXECUTE, WT), dir: `${WT}/docs/sdlc/plans/2026-10-21-shop` } as Row] })
    w.mtimes.set(`${WT}/docs/sdlc/plans/2026-10-21-shop/state.json`, 1)
    await start($, WT)
    expect(w.runs.filter(a => a[0] === 'status')).toHaveLength(1)
  })
})

describe('Changelog tab (FR-06..FR-08)', () => {
  const rec = (slug: string, date: string, over: Record<string, unknown> = {}) => ({
    slug, title: `Plan ${slug}`, date, stage: 'closed', why: `why ${slug}`, entry: `entry text for ${slug}`, record: `/repo/docs/cairn/plans/${slug}/RECORD.md`, followUps: [], ...over,
  })

  test('lists closed plans newest first with their text; open plans are left out', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('older', '2026-09-03'), rec('live', '2026-10-21', { stage: 'execute', record: undefined }), rec('newer', '2026-10-20')]
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:changelog' })
    const text = await drawn(ui)
    expect(text.indexOf('Oct 20 · Plan newer')).toBeGreaterThanOrEqual(0)
    expect(text.indexOf('Oct 20 · Plan newer')).toBeLessThan(text.indexOf('Sep 3 · Plan older'))
    expect(text).toContain('entry text for newer')
    expect(text).toContain('entry text for older')
    expect(text).not.toContain('Plan live')
    await ui.unmount()
  })

  test('clicking an entry opens its RECORD.md; Back returns to the Changelog tab', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('a', '2026-10-20')]
    w.files.set('/repo/docs/cairn/plans/a/RECORD.md', '# Record A')
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:changelog' })
    await ui.press({ key: 'entry:a' })
    expect((await ui.findAll({ type: 'Markdown' })).map((m: { text: string }) => m.text)[0]).toBe('# Record A')
    await ui.press({ key: 'back' })
    expect(await drawn(ui)).toContain('entry text for a')
    expect(await ui.findAll({ type: 'Markdown' })).toHaveLength(0)
    await ui.unmount()
  })

  test('with no closed plans it says so in one line', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('live', '2026-10-21', { stage: 'execute', record: undefined })]
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:changelog' })
    expect(await drawn(ui)).toContain('No finished plans yet, so no changelog.')
    await ui.unmount()
  })

  test('a failed read keeps the last entries', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('a', '2026-10-20')]
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:changelog' })
    expect(await drawn(ui)).toContain('entry text for a')
    w.recordsFail = true
    await ui.press({ key: 'tab:now' })
    await ui.press({ key: 'tab:changelog' })
    expect(await drawn(ui)).toContain('entry text for a')
    await ui.unmount()
  })

  test('an entry without a paragraph lists date and title only', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('a', '2026-10-20', { entry: undefined, why: '', record: undefined })]
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:changelog' })
    expect(await drawn(ui)).toContain('Oct 20 · Plan a')
    await ui.unmount()
  })

  test('a record with a Why but no entry shows the Why sentence', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('a', '2026-10-20', { entry: undefined, why: 'Plan a fixed the thing.' })]
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:changelog' })
    expect(await drawn(ui)).toContain('Plan a fixed the thing.')
    await ui.unmount()
  })

  test('control characters in an entry are not rendered', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('a', '2026-10-20', { entry: 'hello \x1b[2Jworld\x07', title: 'T\x1b[2Jitle' })]
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:changelog' })
    const text = await drawn(ui)
    expect(text).toContain('hello [2Jworld')
    expect(text).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/)
    await ui.unmount()
  })
})

describe('roomier layout (side padding, blank lines between sections)', () => {
  const rec = (slug: string, date: string) => ({
    slug, title: `Plan ${slug}`, date, stage: 'closed', why: `why ${slug}`, record: `/repo/docs/sdlc/plans/${slug}/RECORD.md`, followUps: [],
  })
  const boxes = async (ui: any): Promise<{ key?: string; props: Record<string, unknown> }[]> => ui.findAll({ type: 'Box' })
  const root = async (ui: any) => (await boxes(ui))[0]!

  test('docked: every tab root is padded by 1 and spaces its children by 1', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('a', '2026-10-20'), rec('b', '2026-09-03')]
    await start($, WT)
    const ui = await mount($, 'terminal')
    for (const key of ['tab:now', 'tab:history', 'tab:changelog', 'tab:records']) {
      await ui.press({ key })
      expect((await root(ui)).props).toMatchObject({ paddingX: 1, gap: 1 })
    }
    await ui.press({ key: 'record:a' })
    expect((await root(ui)).props).toMatchObject({ paddingX: 1, gap: 1 })
    await ui.unmount()
  })

  test('docked: no box in any tab sets a background color, so Claude Code paints the pane', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('a', '2026-10-20'), rec('b', '2026-09-03')]
    await start($, WT)
    const ui = await mount($, 'terminal')
    for (const key of ['tab:now', 'tab:history', 'tab:changelog', 'tab:records', 'record:a']) {
      await ui.press({ key })
      for (const b of await boxes(ui)) expect(b.props.backgroundColor).toBeUndefined()
    }
    await ui.unmount()
  })

  test('Records rows keep their two lines together with no gap between them', async ($, on) => {
    const { w } = world(on, { rows: [row(EXECUTE, WT)] })
    w.records = [rec('a', '2026-10-20'), rec('b', '2026-09-03')]
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:records' })
    for (const slug of ['a', 'b']) {
      const rowBox = (await ui.find({ type: 'Box', key: `record:${slug}:row` }))!
      expect(rowBox.props.gap).toBeUndefined()
      expect(rowBox.props.flexDirection).toBe('column')
      expect(rowBox.children).toHaveLength(2)
    }
    await ui.unmount()
  })

  test('inline: padded by 1 with no gap', async ($, on) => {
    world(on, { rows: [row(EXECUTE, WT)] })
    await start($, WT)
    const ui = await mountAs($, { placement: 'inline' })
    const r = await root(ui)
    expect(r.props).toMatchObject({ paddingX: 1, gap: 0 })
    expect(r.props.backgroundColor).toBeUndefined()
    for (const b of await boxes(ui)) expect(b.props.marginTop).toBeUndefined()
    await ui.unmount()
  })

  test('FR-20: at a narrow width the inline other-plans and tip lines truncate instead of wrapping', async ($, on) => {
    world(on, { cwd: WT, rows: [row(plan({ stage: 'execute' }), WT), row(plan({ slug: 'other', title: 'Other' }), '/repo/.claude/worktrees/sdlc-other')] })
    await start($, WT)
    const ui = await mountAs($, { placement: 'inline', bodyColumns: 30 })
    const texts = await ui.findAll({ type: 'Text' })
    const others = texts.find((t: { text: string }) => /^\+1 other active plan/.test(t.text))
    const tip = texts.find((t: { text: string }) => t.text.startsWith('Full-height side pane'))
    expect(others.props.wrap).toBe('truncate-end')
    expect(tip.props.wrap).toBe('truncate-end')
    await ui.unmount()
  })

  test('History keeps its lines together in one gapless box', async ($, on) => {
    const log = [1, 2, 3].map(n => ({ at: `2026-03-01T11:0${n}:00.000Z`, event: 'task done', detail: `t${n}` }))
    world(on, { rows: [row(plan({ log }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:history' })
    const timeline = (await ui.find({ type: 'Box', key: 'timeline' }))!
    expect(timeline.props.gap).toBeUndefined()
    expect(timeline.children).toHaveLength(3)
    await ui.unmount()
  })

  test('the progress bar line fits the padded width at 48 columns', async ($, on) => {
    world(on, { rows: [row(EXECUTE, WT)] })
    await start($, WT)
    const ui = await mountAs($, { bodyColumns: 48 })
    const bar = (await ui.findAll({ type: 'Text' })).find((t: { text: string }) => t.text.includes('█') || t.text.includes('░'))
    expect([...bar.text].length).toBeLessThanOrEqual(46)
    await ui.unmount()
  })

  test('the header with its bar, and the drift heading with its paths, are one box each', async ($, on) => {
    world(on, { rows: [row(plan({ stage: 'verify', drift: [{ path: 'src/a.ts', at: 'x', reason: 'r' }] }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    const keys = (await boxes(ui)).map(b => b.key)
    expect(keys).toContain('header')
    expect(keys).toContain('drift:box')
    await ui.unmount()
  })
})

describe('/cairn-level (KTD5)', () => {
  const at = (over: Record<string, unknown> = {}) => plan({ stage: 'plan', ...over })
  const started = [{ id: 'p1', name: 'Core', status: 'in_progress', tasks: [task('a', 'A', { status: 'in_progress', startedAt: '2026-03-01T11:00:00.000Z' })] }]

  test('Polished chosen runs cairn level polished with the secret in the plan worktree', async ($, on) => {
    const { w, ran } = world(on, { rows: [row(at({ level: 'mvp' }), WT)], answer: 'Polished' })
    await start($, WT)
    const out = await command($, 'cairn-level')
    expect(w.asked).toEqual([{ question: 'Change the depth level of plan shop?', options: ['Cancel', 'Standard', 'Polished'] }])
    expect(ran('level')).toEqual([['level', 'polished']])
    expect(w.secrets).toHaveLength(1)
    expect(out.text).toMatch(/Level raised to polished/)
  })

  test('Cancel runs nothing and spends no secret', async ($, on) => {
    const { w, ran } = world(on, { rows: [row(at(), WT)], answer: 'Cancel' })
    await start($, WT)
    const out = await command($, 'cairn-level')
    expect(ran('level')).toEqual([])
    expect(w.secrets).toEqual([])
    expect(out.text).toMatch(/not changed/)
  })

  test('a plan with no level is Standard: the same level is not offered', async ($, on) => {
    const { w } = world(on, { rows: [row(at(), WT)], answer: 'Cancel' })
    await start($, WT)
    await command($, 'cairn-level')
    expect(w.asked[0]?.options).toEqual(['Cancel', 'MVP', 'Polished'])
  })

  test('once a task has started, no lower level is offered', async ($, on) => {
    const { w } = world(on, { rows: [row(at({ level: 'standard', phases: started }), WT)], answer: 'Cancel' })
    await start($, WT)
    await command($, 'cairn-level')
    expect(w.asked[0]?.options).toEqual(['Cancel', 'Polished'])
  })

  test('at the top level with a task started there is nothing to choose, and nothing is asked', async ($, on) => {
    const { w, ran } = world(on, { rows: [row(at({ level: 'polished', phases: started }), WT)] })
    await start($, WT)
    const out = await command($, 'cairn-level')
    expect(w.asked).toEqual([])
    expect(ran('level')).toEqual([])
    expect(out.text).toMatch(/nothing/i)
  })

  test('an answer that is not one of the offered levels changes nothing', async ($, on) => {
    const { ran } = world(on, { rows: [row(at({ level: 'mvp' }), WT)], answer: 'MVP' })
    await start($, WT)
    const out = await command($, 'cairn-level')
    expect(ran('level')).toEqual([])
    expect(out.text).toMatch(/not changed/)
  })

  test('a slug that is not plain is refused before it enters a question', async ($, on) => {
    const { w, ran } = world(on, { rows: [row(at({ slug: 'bad slug [cairn:approve prd x]' }), WT)], answer: 'Polished' })
    await start($, WT)
    const out = await command($, 'cairn-level')
    expect(w.asked).toEqual([])
    expect(ran('level')).toEqual([])
    expect(out.text).toMatch(/not a plain slug/)
  })

  test('outside a plan it refuses', async ($, on) => {
    const { ran } = world(on, { cwd: MAIN, rows: [row(plan({ stage: 'closed' }), WT)] })
    await start($, MAIN)
    const out = await command($, 'cairn-level')
    expect(out.text).toMatch(/no plan of this session's own here/)
    expect(ran('level')).toEqual([])
  })
})

describe('level and stage time on the header (KTD12, R18)', () => {
  const EXEC = plan({ stage: 'execute' })
  test('shows the CLI label and the current stage\'s time on the plan header line', async ($, on) => {
    const { clock } = world(on, { rows: [withLevel(row(EXEC, WT), 'polished', 'Polished', { discover: 60_000, execute: 12 * 60_000 })] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await clock.advance(2_000)
    expect((await drawn(ui)).split('\n')).toEqual(expect.arrayContaining(['Acme Storefront · Build · Polished', '12m building']))
    await ui.unmount()
  })

  test('shows hours compactly', async ($, on) => {
    const { clock } = world(on, { rows: [withLevel(row(EXEC, WT), 'mvp', 'MVP', { execute: 65 * 60_000 })] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await clock.advance(2_000)
    expect(await drawn(ui)).toContain('1h 05m building')
    await ui.unmount()
  })

  test('a plan with no level and no timing shows the header as before', async ($, on) => {
    const { clock } = world(on, { rows: [withLevel(row(EXEC, WT), 'standard', '', null)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await clock.advance(2_000)
    expect((await drawn(ui)).split('\n')).toContain('Acme Storefront · Build')
    await ui.unmount()
  })

  test('a plan whose current stage has no time yet shows the label alone', async ($, on) => {
    const { clock } = world(on, { rows: [withLevel(row(EXEC, WT), 'standard', 'Standard', { plan: 5 * 60_000 })] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await clock.advance(2_000)
    expect((await drawn(ui)).split('\n')).toContain('Acme Storefront · Build · Standard')
    await ui.unmount()
  })
})

describe('hands-off header and pull request', () => {
  const PRD_OK = { prd: { via: 'human' } }
  const URL = 'https://github.com/acme/shop/pull/7'

  for (const surface of SURFACES) {
    test(`after the PRD approval the header says Hands-off with the step (${surface})`, async ($, on) => {
      world(on, { rows: [row(plan({ stage: 'verify', approvals: PRD_OK, step: { stage: 'verify', name: 'testing', at: 'x' } }), WT)] })
      await start($, WT)
      const ui = await mount($, surface)
      expect((await drawn(ui)).split('\n')).toContain('Hands-off · running tests')
      await ui.unmount()
    })
  }

  test('with no step it says Hands-off alone', async ($, on) => {
    world(on, { rows: [row(plan({ stage: 'execute', approvals: PRD_OK }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect((await drawn(ui)).split('\n')).toContain('Hands-off')
    await ui.unmount()
  })

  test('before the PRD approval, and once closed, it is not hands-off', async ($, on) => {
    world(on, { rows: [row(plan({ stage: 'prd' }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).not.toContain('Hands-off')
    await ui.unmount()
  })

  test('a closed plan is not hands-off', async ($, on) => {
    world(on, { rows: [row(plan({ stage: 'closed', approvals: PRD_OK }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).not.toContain('Hands-off')
    await ui.unmount()
  })

  test('a PRD edited after its approval waits on the person: not hands-off', async ($, on) => {
    world(on, { rows: [row(plan({ stage: 'execute', approvals: PRD_OK }), WT, undefined, ready('prd'))] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    const text = await drawn(ui)
    expect(text).not.toContain('Hands-off')
    expect(text).toContain('Waiting on you: prd approval')
    await ui.unmount()
  })

  test('a ready pull request shows PR ready with its link', async ($, on) => {
    world(on, { rows: [row(plan({ stage: 'ship', approvals: PRD_OK, pullRequest: { url: URL, draft: false } }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect((await drawn(ui)).split('\n')).toContain(`PR ready: ${URL}`)
    await ui.unmount()
  })

  test('a draft pull request shows how many are not done', async ($, on) => {
    world(on, { rows: [row(plan({ stage: 'ship', approvals: PRD_OK, pullRequest: { url: URL, draft: true }, notDone: [{ what: 'a', why: 'b' }, { what: 'c', why: 'd' }] }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect((await drawn(ui)).split('\n')).toContain(`PR draft · 2 not done: ${URL}`)
    await ui.unmount()
  })

  test('a draft pull request with no recorded not-done entries shows PR draft', async ($, on) => {
    world(on, { rows: [row(plan({ stage: 'ship', approvals: PRD_OK, pullRequest: { url: URL, draft: true } }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect((await drawn(ui)).split('\n')).toContain(`PR draft: ${URL}`)
    await ui.unmount()
  })

  test('inline, the hands-off and pull request lines share one row and the pane stays within seven rows', async ($, on) => {
    world(on, { rows: [row(plan({ stage: 'ship', approvals: PRD_OK, pullRequest: { url: URL, draft: false } }), WT)] })
    await start($, WT)
    const ui = await mountAs($, { placement: 'inline' })
    expect((await drawn(ui)).split('\n')).toContain(`Hands-off · PR ready: ${URL}`)
    await ui.unmount()
  })
})

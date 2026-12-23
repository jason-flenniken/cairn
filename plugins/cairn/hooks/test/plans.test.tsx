// The Plans tab: every plan under way in the repo, by milestone run and outside one, in any session, read only.
import { describe, expect, test } from 'claude-code/testing'
import { planSteps, ticketsDone } from '../mod/plans.tsx'
import { drawn, MAIN, mount, mountAs, NOW, plan, ready, row, screen, start, STATE, SURFACES, task, world, WT, type Row } from './world.tsx'

const MIN = 60_000
const ago = (m: number) => new Date(NOW - m * MIN).toISOString()
const wt = (slug: string) => `/repo/.claude/worktrees/feature-${slug}`
const building = (slug: string, title: string, over: Record<string, unknown> = {}) => row(plan({
  slug, title, stage: 'execute', stageHistory: [{ stage: 'execute', at: ago(41) }],
  phases: [{ name: 'Core', status: 'in_progress', tasks: [
    task('a', 'A', { status: 'done', startedAt: ago(40), doneAt: ago(20) }),
    task('b', 'B', { status: 'in_progress', substep: 'reviewing', startedAt: ago(20) }),
    task('c', 'C', { blockedBy: ['b'] }),
  ] }], ...over,
}), wt(slug))
const spread = (...mins: number[]) => mins.map(m => m * MIN)
const HISTORY = { standard: {
  plans: 30, tasks: { standard: spread(5, 9, 9, 14, 17, 20, 24, 24, 40) },
  stages: { verify: spread(5, 12, 16, 24, 45), review: spread(6, 11, 17, 26, 39), ship: spread(3, 4, 5, 7, 12) },
  off: { build: { low: 0.9, high: 2 }, late: { low: 0.5, high: 1.6 } },
} }
const M6 = {
  slug: 'm6', milestone: 'M6 Focus areas', approved: true, costUsd: 118, budgetTotalUsd: 800, startedAt: ago(550),
  lanes: [
    { slug: 'insights', title: 'Insights', key: 'SAV-265', issues: ['SAV-266', 'SAV-267'], where: 'running', stage: 'execute' },
    { slug: 'focus-page', title: 'Focus page', key: 'SAV-271', issues: ['SAV-271'], where: 'waiting', on: ['insights'] },
    { slug: 'matching', title: 'Save matching', key: 'SAV-256', issues: ['SAV-257'], where: 'landed', url: 'https://github.com/o/r/pull/58' },
  ],
}
const insights = () => ({ ...building('insights', 'Insights', { milestone: 'm6' }), taskIssues: { A: ['SAV-266'], B: ['SAV-267'], C: ['SAV-267'] } }) as Row
const runReads = (w: { runs: string[][] }) => w.runs.filter(a => a[0] === 'milestone' && a[1] === 'status').length

describe('the Plans tab in a session of its own', () => {
  for (const surface of SURFACES) {
    test(`a run another session drives, then the plans outside it, this session's marked (${surface})`, async ($, on) => {
      const { w } = world(on, { rows: [row(plan({ title: 'Weekly recap', stage: 'review' }), WT), insights(), building('alpha', 'Alpha')] })
      w.otherMilestones = [M6]
      w.history = HISTORY
      await start($, WT)
      const ui = await mount($, surface)
      // A session on a plan opens on Now, and reads no run until the tab shows.
      expect(await drawn(ui)).toContain('Main session')
      expect(runReads(w)).toBe(0)
      await ui.press({ key: 'tab:plans' })
      const text = await screen(ui)
      expect(text).toMatch(/M6 Focus areas █+░+ 2 of 4 tickets · 1 of 3 plans landed 9h 10m · \$118\.00 of \$800 · ~\$13\/h/)
      expect(text).toMatch(/BUILDING .*SAV-265 Insights .*✓ plan ── ● build 1\/3 ── ○ check .*1 in review/)
      expect(text).toMatch(/PR in roughly \d/)
      expect(text).toMatch(/WAITING ON SAV-265 ▸ SAV-271 Focus page/)
      expect(text).toContain('✓ landed SAV-256 #58')
      expect(text).toMatch(/NOT IN A MILESTONE .*Weekly recap .*this session.* Alpha /)
      await ui.unmount()
    })
  }

  test('with no run, the plans need no head; one that wants the person comes first, a paused one is a line', async ($, on) => {
    world(on, { cwd: MAIN, rows: [
      building('alpha', 'Alpha'),
      building('beta', 'Beta', { paused: { at: ago(5) } }),
      row(plan({ slug: 'gamma', title: 'Gamma', stage: 'prd' }), wt('gamma'), 'Approve the PRD.', ready('prd')),
      building('delta', 'Delta', { step: { stage: 'execute', name: 'asking', at: ago(1) } }),
    ] })
    await start($, MAIN)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:plans' })
    const text = await screen(ui)
    expect(text).not.toContain('NOT IN A MILESTONE')
    expect(text).toMatch(/Gamma .*PRD approval, in its session.* Delta .*question waiting in its session.* Alpha .*▸ Beta paused/)
    await ui.unmount()
  })

  test('nothing here approves: a plan waiting on its PRD can only be read', async ($, on) => {
    const { w, ran } = world(on, { cwd: MAIN, rows: [row(plan({ slug: 'gamma', title: 'Gamma', stage: 'prd' }), wt('gamma'), 'Approve the PRD.', ready('prd'))] })
    w.files.set(ready('prd').file, '# The PRD\n\nbody')
    await start($, MAIN)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:plans' })
    await ui.press({ key: 'lane:gamma' })
    const keys = async () => (await ui.findAll({ type: 'Button' })).map((b: { key: string }) => b.key)
    expect(await keys()).toContain('lane:ready')
    expect(await keys()).not.toContain('lane:plan')
    await ui.press({ key: 'lane:ready' })
    expect(await drawn(ui)).toContain('PRD: Gamma')
    expect((await keys()).some((k: string) => /approve/i.test(k))).toBe(false)
    expect(ran('approve')).toEqual([])
    await ui.unmount()
  })

  test('only a plan outside a run, and not this session\'s own, can be resumed from here', async ($, on) => {
    const { w } = world(on, { rows: [row(plan(), WT), insights(), building('alpha', 'Alpha')] })
    w.otherMilestones = [M6]
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:plans' })
    for (const [slug, isOffered] of [['alpha', true], ['shop', false], ['insights', false]] as const) {
      await ui.press({ key: `lane:${slug}` })
      expect((await ui.findAll({ type: 'Button' })).some((b: { key: string }) => b.key === `resume:${slug}`)).toBe(isOffered)
      await ui.press({ key: 'lane:back' })
    }
    await ui.unmount()
  })

  test('a plan whose run has no record is listed outside a milestone', async ($, on) => {
    world(on, { cwd: MAIN, rows: [insights()] })
    await start($, MAIN)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:plans' })
    expect(await screen(ui)).toMatch(/Insights .*● build 1\/3/)
    await ui.unmount()
  })

  test('the runs are read every 10 s while the tab shows, and no longer once it does not', async ($, on) => {
    const { w, clock } = world(on, { rows: [row(plan(), WT), insights()] })
    w.otherMilestones = [M6]
    await start($, WT)
    w.pane = 'shown'
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:plans' })
    const first = runReads(w)
    await clock.advance(10_000)
    expect(runReads(w)).toBe(first + 1)
    await ui.press({ key: 'tab:now' })
    const last = runReads(w)
    await clock.advance(30_000)
    expect(runReads(w)).toBe(last)
    await ui.unmount()
  })

  test('no run is read for a tab nobody can see: the pane closed, behind another, or above the prompt', async ($, on) => {
    const { w, clock } = world(on, { rows: [row(plan(), WT), insights()] })
    w.otherMilestones = [M6]
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:plans' })
    for (const at of ['closed', 'behind'] as const) {
      w.pane = at
      const before = runReads(w)
      await clock.advance(30_000)
      w.mtimes.set(STATE, (w.mtimes.get(STATE) ?? 0) + 1)
      await clock.advance(2_000)
      expect(runReads(w)).toBe(before)
    }
    await ui.unmount()
    w.pane = 'shown'
    const inline = await mountAs($, { placement: 'inline' })
    const before = runReads(w)
    await clock.advance(30_000)
    expect(runReads(w)).toBe(before)
    await inline.unmount()
  })

  test('a plan of a run that cannot be read offers no Resume', async ($, on) => {
    const { w } = world(on, { rows: [row(plan(), WT), insights()] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:plans' })
    await ui.press({ key: 'lane:insights' })
    expect((await ui.findAll({ type: 'Button' })).some((b: { key: string }) => b.key === 'resume:insights')).toBe(false)
    expect(w.runs.some(a => a[0] === 'resume')).toBe(false)
    await ui.unmount()
  })

  test('a plan two runs list shows once, under the run it was started by', async ($, on) => {
    const { w } = world(on, { cwd: MAIN, rows: [insights(), building('alpha', 'Alpha', { milestone: 'm7' })] })
    w.otherMilestones = [M6, { ...M6, slug: 'm7', milestone: 'M7 Again', lanes: [M6.lanes[0], M6.lanes[1], { slug: 'alpha', title: 'Alpha', issues: [], where: 'running', stage: 'execute' }] }]
    await start($, MAIN)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:plans' })
    const keys = (await ui.findAll({ type: 'Button' })).map((b: { key: string }) => b.key).filter((k: string) => k.startsWith('lane:'))
    expect(keys.filter((k: string) => k === 'lane:focus-page').length).toBe(1)
    expect(keys.filter((k: string) => k === 'lane:insights').length).toBe(1)
    expect(keys).toContain('lane:alpha')
    await ui.unmount()
  })

  test('escapes in a plan\'s or a milestone\'s name never reach the screen', async ($, on) => {
    const { w } = world(on, { cwd: MAIN, rows: [insights(), building('alpha', 'Al\u001b[31mpha‮')] })
    w.otherMilestones = [{ ...M6, milestone: 'M6\u001b[2J', lanes: [{ ...M6.lanes[0], title: 'In\u001b[31msights' }] }]
    await start($, MAIN)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'tab:plans' })
    expect(await drawn(ui)).not.toMatch(/[\u001b‮]/)
    await ui.press({ key: 'lane:alpha' })
    expect(await drawn(ui)).not.toMatch(/[\u001b‮]/)
    await ui.unmount()
  })
})

describe('the parts of the tab', () => {
  const text = (...a: Parameters<typeof planSteps>) => planSteps(...a).map(s => s.text).join('')

  test('the steps draw closer where the card is narrow, and never wider than it', () => {
    expect(text('execute', { done: 3, of: 5 }, 60)).toBe('✓ plan ── ● build 3/5 ── ○ check ── ○ review ── ○ PR')
    expect(text('execute', { done: 3, of: 5 }, 48)).toBe('✓ plan ─ ● build 3/5 ─ ○ check ─ ○ review ─ ○ PR')
    expect(text('execute', { done: 12, of: 19 }, 42).length).toBeLessThanOrEqual(42)
    expect(text('ship', { done: 5, of: 5 }, 60)).toBe('✓ plan ── ✓ build ── ✓ check ── ✓ review ── ● PR')
    expect(text('review', { done: 5, of: 5 }, 60, false, 'batch')).toBe('✓ plan ── ✓ build ── ● review ── ○ PR')
  })

  test('a ticket is done once every task building it merged in every plan that has it, or its plan landed', () => {
    const rows = [insights()] as never[]
    expect(ticketsDone(M6 as never, rows)).toEqual({ done: 2, of: 4 })
    expect(ticketsDone(M6 as never, [])).toEqual({ done: 1, of: 4 })
    const both = { ...M6, lanes: [...M6.lanes, { slug: 'other', title: 'Other', issues: ['SAV-257'], where: 'canStart' }] }
    expect(ticketsDone(both as never, rows)).toEqual({ done: 1, of: 4 })
  })

  test('a narrow pane keeps the whole progress line on the docked width', async ($, on) => {
    const { w } = world(on, { cwd: MAIN, rows: [insights()] })
    w.otherMilestones = [{ ...M6, lanes: [...M6.lanes, { slug: 'x', title: 'X', issues: Array.from({ length: 10 }, (_, i) => `SAV-${i}`), where: 'canStart' }] }]
    await start($, MAIN)
    const ui = await mountAs($, { bodyColumns: 48 })
    await ui.press({ key: 'tab:plans' })
    const line = (await drawn(ui)).split('\n').find(l => l.includes('tickets')) ?? ''
    expect(line).toContain('2 of 14 tickets · 1 of 4 plans landed')
    expect([...line].length).toBeLessThanOrEqual(46)
    await ui.unmount()
  })
})

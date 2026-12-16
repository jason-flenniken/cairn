// The Now tab while tasks run: a card per running task with its steps, time and agents, a line for every other task,
// the time to the pull request, and one task in full after a press.
import { describe, expect, test } from 'claude-code/testing'
import { briefOf } from '../mod/call.ts'
import { topBorder } from '../mod/cards.tsx'
import { taskOfAgent } from '../mod/tasks.tsx'
import { cells } from '../mod/util.ts'
import { drawn, mount, mountAs, NOW, plan, row, start, SURFACES, task, world, WT } from './world.tsx'

const MIN = 60_000
const ago = (m: number) => new Date(NOW - m * MIN).toISOString()
const brief = (stem: string) => `Brief: ${WT}/.cairn/work/shop/briefs/${stem}.md. Plugin root: /p`
const spread = (...mins: number[]) => mins.map(m => m * MIN)

// What the repository's finished plans say: a complex task usually takes 9–24m.
const HISTORY = {
  standard: {
    plans: 30,
    tasks: { complex: spread(5, 9, 9, 14, 17, 20, 24, 24, 40) },
    stages: { verify: spread(5, 12, 16, 24, 45), review: spread(6, 11, 17, 26, 39), ship: spread(3, 4, 5, 7, 12) },
    off: { build: { low: 0.9, high: 2 }, late: { low: 0.5, high: 1.6 } },
  },
}

const complex = (id: string, name: string, over: Record<string, unknown>) => task(id, name, { complexity: 'complex', ...over })
const TASKS = [
  complex('try-routes', 'Try and practice state routes', { status: 'in_progress', substep: 'implementing', startedAt: ago(27) }),
  complex('insight-pick', 'Nightly insight pick', { status: 'done', startedAt: ago(26), doneAt: ago(0) }),
  complex('today-data', 'Server-only time zone and Try rows', { status: 'done', fixRound: 1, startedAt: ago(25), doneAt: ago(10) }),
  complex('app-state', 'App state and version updates', { status: 'in_progress', substep: 'reviewing', startedAt: ago(5) }),
  complex('streak-gap', 'Streak gap', { blockedBy: ['try-routes'] }),
]
const building = (tasks: Record<string, unknown>[] = TASKS, over: Record<string, unknown> = {}) =>
  plan({ stage: 'execute', stageHistory: [{ stage: 'execute', at: ago(27) }], phases: [{ id: 'p1', name: 'Core', status: 'in_progress', tasks }], ...over })
const ROW = {
  ...row(building(), WT), levelLabel: 'Standard', timing: { execute: 27 * MIN }, maxParallel: 3,
  reviewed: ['try-routes', 'app-state'], taskIssues: { 'Try and practice state routes': ['SAV-538', 'SAV-539', 'SAV-540'] },
}

const label = (b: { label?: string; text?: string }) => b.label ?? b.text ?? ''
const keyed = async (ui: any, start: string): Promise<{ key: string; text: string }[]> =>
  (await ui.findAll({ type: 'Button' })).filter((b: { key: string }) => b.key === start || b.key.startsWith(`${start}:`)).map((b: any) => ({ key: b.key, text: label(b) }))
const oneLine = async (ui: any) => (await drawn(ui)).replace(/\s+/g, ' ')

function spawns(on: any) {
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `agent-${++n}` }))
}

describe('which task an agent works on', () => {
  const tasks = [{ id: 'try', name: 'Try' }, { id: 'try-routes', name: 'Try and practice state routes' }]
  const card = (over: Record<string, unknown>) => ({ agentId: 'a', number: 1, title: 'Look around', type: 'x', model: '', startedAt: 0, steps: 0, status: 'working', ...over }) as never

  test('the brief names it, whatever the agent is called; the longest id wins', () => {
    expect(briefOf(brief('try-routes-review-again'))).toBe('try-routes-review-again')
    expect(briefOf('Look around the repo')).toBeUndefined()
    expect(taskOfAgent(card({ title: 'Build · Try and practice routes', brief: 'try-routes-build' }), tasks)?.id).toBe('try-routes')
    expect(taskOfAgent(card({ brief: 'try-build' }), tasks)?.id).toBe('try')
  })

  test('with no brief the full name does; a branch review is no task\'s', () => {
    expect(taskOfAgent(card({ title: 'Review · Try (security)' }), tasks)?.id).toBe('try')
    expect(taskOfAgent(card({ title: 'Review · whole branch', brief: 'branch-review' }), tasks)).toBeUndefined()
    expect(taskOfAgent(card({}), tasks)).toBeUndefined()
  })
})

describe('the Now tab while building', () => {
  for (const surface of SURFACES) {
    test(`a card per running task, a line for the rest, and a range to the pull request (${surface})`, async ($, on) => {
      const { w, clock } = world(on, { rows: [ROW] })
      w.history = HISTORY
      spawns(on)
      await start($, WT)
      const ui = await mount($, surface)
      await $.agent.spawn({ prompt: brief('try-routes-build'), description: 'Build · Try routes', subagentType: 'cairn:implementer' })
      await clock.advance(1_000)
      const text = await oneLine(ui)
      expect(text).toContain('Acme Storefront · Build · Standard')
      expect(text).toContain('2 of 5 tasks merged')
      expect(text).toMatch(/27m building · PR in roughly \S*\d+[mh]–\d+h?\d*m?/)
      expect(text).toContain('SAV-538 +2')
      expect(text).toContain('27m · usually 9–24m · running long')
      expect(text).toContain('5m · usually 9–24m')
      expect(text).toContain('Sonnet 5.5 · 0 steps · starting')
      expect(text).toContain('waits on Try and practice')
      expect(text).toContain('1 fix 15m')
      // Nobody works on the second task, and the main session is idle.
      expect(text).toContain('no agent working')
      // The agent is on its task's card, not on one of its own.
      expect(await keyed(ui, 'agent:agent-1')).toEqual([])
      await ui.unmount()
    })
  }

  test('running long is yellow; a task inside its usual time is not', async ($, on) => {
    const { w } = world(on, { rows: [ROW] })
    w.history = HISTORY
    await start($, WT)
    const ui = await mount($, 'terminal')
    const times = (await ui.findAll({ type: 'Text' })).filter((t: any) => /usually 9–24m/.test(t.text))
    expect(times.map((t: any) => t.props.color)).toEqual(['yellow', undefined])
    await ui.unmount()
  })

  test('every line of a card is 46 cells at 48 columns, and so is every other task\'s line', async ($, on) => {
    const { w } = world(on, { rows: [ROW] })
    w.history = HISTORY
    await start($, WT)
    const ui = await mountAs($, { bodyColumns: 48 })
    const lines = [...await keyed(ui, 'main'), ...(await Promise.all(TASKS.map(t => keyed(ui, `task:${t.id}`)))).flat()]
    expect(lines.length).toBeGreaterThan(12)
    for (const l of lines) expect([...l.text].length).toBe(46)
    await ui.unmount()
  })

  test('a task\'s two reviewers share its card, each named', async ($, on) => {
    const { clock } = world(on, { rows: [ROW] })
    spawns(on)
    await start($, WT)
    const ui = await mount($, 'terminal')
    await $.agent.spawn({ prompt: brief('app-state-review'), description: 'Review · App state', subagentType: 'cairn:task-reviewer' })
    await $.agent.spawn({ prompt: brief('app-state-security'), description: 'Review · App state (security)', subagentType: 'cairn:security-reviewer' })
    await clock.advance(1_000)
    const lines = (await keyed(ui, 'task:app-state')).map(l => l.text)
    expect(lines).toHaveLength(6)
    expect(lines[1]).toContain('✓ build ── ● review ── ○ merge')
    expect(lines[3]).toContain('Review · Sonnet 5.5')
    expect(lines[4]).toContain('Security · Sonnet 5.5')
    await ui.unmount()
  })

  test('a task with no review of its own shows none; fixing names the round', async ($, on) => {
    const tasks = [
      task('a', 'A', { status: 'in_progress', substep: 'implementing' }),
      task('b', 'B', { status: 'in_progress', substep: 'fixing', fixRound: 2 }),
    ]
    world(on, { rows: [{ ...row(building(tasks), WT), reviewed: ['b'] }] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    const steps = async (id: string) => (await keyed(ui, `task:${id}`)).find(l => l.key.endsWith(':steps'))!.text
    expect(await steps('a')).toContain('● build ── ○ merge')
    expect(await steps('b')).toContain('✓ build ── ● fix, round 2 ── ○ merge')
    await ui.unmount()
  })

  const ASIDE = [
    task('a', 'Cart', { status: 'in_progress', substep: 'implementing', startedAt: ago(5) }),
    task('b', 'Payments', { status: 'in_progress', substep: 'blocked', startedAt: ago(200) }),
    // It waits on the running task too: the one set aside is why it is left out.
    task('c', 'Receipts', { blockedBy: ['a', 'b'] }),
  ]

  test('a task set aside is a line, not a running card, and what waits on it is left out', async ($, on) => {
    world(on, { rows: [row(building(ASIDE), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    const text = await oneLine(ui)
    expect(text).toMatch(/✗ Payments +set aside/)
    expect(text).toMatch(/○ Receipts +left out: needs Paym/)
    expect(text).toContain('╭ Cart ')
    expect(text).not.toContain('╭ Payments')
    await ui.press({ key: 'task:b' })
    expect(await oneLine(ui)).toContain('set aside: this run goes on without it')
    await ui.unmount()
  })

  test('after Build, the main session is a card again and every task is a line under it, one set aside included', async ($, on) => {
    const tasks = [{ ...ASIDE[0], status: 'done', doneAt: ago(1) }, ASIDE[1], ASIDE[2]] as Record<string, unknown>[]
    world(on, { rows: [row(building(tasks, { stage: 'verify' }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    const text = await oneLine(ui)
    expect(text).toMatch(/╭ Main session .*╯ .*✗ Payments +set aside/)
    expect(text).not.toContain('╭ Payments')
    await ui.unmount()
  })

  test('a task in a later phase waits on the phase before it, unless its phase may overlap', async ($, on) => {
    const phases = (overlap: boolean) => [
      { id: 'p1', name: 'Core', status: 'in_progress', tasks: [task('a', 'Cart', { status: 'in_progress' })] },
      { id: 'p2', name: 'Edges', status: 'pending', ...(overlap ? { overlap: true } : {}), tasks: [task('b', 'Docs')] },
    ]
    const { w, clock } = world(on, { rows: [row(building([], { phases: phases(false) }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    expect(await oneLine(ui)).toMatch(/○ Docs +waits on Core/)
    w.rows = [row(building([], { phases: phases(true) }), WT)]
    w.mtimes.set('/repo/.git/refs/heads/feature', 2)
    await clock.advance(2_000)
    expect(await oneLine(ui)).toMatch(/○ Docs +next/)
    await ui.unmount()
  })

  test('a night with nobody at work does not make a task long', async ($, on) => {
    const log = [{ at: ago(845), event: 'task started', detail: 'Cart' }, { at: ago(840), event: 'paused' }, { at: ago(3), event: 'resumed' }]
    const { w } = world(on, { rows: [row(building([complex('a', 'Cart', { status: 'in_progress', substep: 'implementing', startedAt: ago(845) })], { log, stageHistory: [{ stage: 'execute', at: ago(846) }] }), WT)] })
    w.history = HISTORY
    await start($, WT)
    const ui = await mount($, 'terminal')
    const text = await oneLine(ui)
    expect(text).toContain('8m · usually 9–24m')
    expect(text).not.toContain('running long')
    await ui.press({ key: 'task:a' })
    expect(await oneLine(ui)).toContain('build 8m so far')
    await ui.unmount()
  })

  test('a task\'s steps leave out those of one whose name starts the same', async ($, on) => {
    const log = [
      { at: ago(50), event: 'task started', detail: 'Cart (mobile)' }, { at: ago(30), event: 'task reviewing', detail: 'Cart (mobile)' },
      { at: ago(10), event: 'task started', detail: 'Cart' }, { at: ago(4), event: 'task fixing', detail: 'Cart (attempt 1): the total' },
    ]
    world(on, { rows: [row(building([
      task('a', 'Cart', { status: 'in_progress', substep: 'fixing', fixRound: 1, startedAt: ago(10) }), task('b', 'Cart (mobile)', { status: 'in_progress', startedAt: ago(50) }),
    ], { log }), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'task:a' })
    expect(await oneLine(ui)).toContain('STEPS build 6m fix 4m so far')
    await ui.unmount()
  })

  test('an agent asked to go on long after it ended is shown at work on its task again', async ($, on) => {
    const { clock } = world(on, { rows: [row(building([task('a', 'Cart', { status: 'in_progress', startedAt: ago(5) })]), WT)] })
    spawns(on)
    await start($, WT)
    const ui = await mount($, 'terminal')
    await $.agent.spawn({ prompt: brief('a-build'), description: 'Build · Cart', subagentType: 'cairn:implementer' })
    await $.turn.complete({ agentId: 'agent-1', turnId: 't1', reason: 'answer', answer: 'done' } as never)
    expect(await oneLine(ui)).toContain('no agent working')
    await clock.advance(200_000)
    await $.agent.spawn({ prompt: 'Look around', description: 'Look around', subagentType: 'Explore' })
    await $.turn.complete({ agentId: 'agent-2', turnId: 't2', reason: 'answer', answer: 'done' } as never)
    await $.turn.start({ agentId: 'agent-1', text: 'go on', turnId: 't3' } as never)
    await clock.advance(1_000)
    expect(await oneLine(ui)).not.toContain('no agent working')
    await ui.unmount()
  })

  test('twelve tasks: every one shows', async ($, on) => {
    const many = Array.from({ length: 12 }, (_, i) => task(`t${i}`, `Task number ${i}`, i < 3 ? { status: 'done' } : i < 6 ? { status: 'in_progress' } : {}))
    world(on, { rows: [row(building(many), WT)] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    const text = await drawn(ui)
    for (let i = 0; i < 12; i++) expect(text).toContain(`Task number ${i}`)
    expect(text).toContain('3 of 12 tasks merged')
    await ui.unmount()
  })

  test('an agent with no task keeps a card below the tasks', async ($, on) => {
    const { clock } = world(on, { rows: [ROW] })
    spawns(on)
    await start($, WT)
    const ui = await mount($, 'terminal')
    await $.agent.spawn({ prompt: 'p', description: 'Send Linear updates', subagentType: 'cairn:linear-sender' })
    await clock.advance(1_000)
    const keys = (await ui.findAll({ type: 'Button' })).map((b: { key: string }) => b.key)
    expect(keys.indexOf('agent:agent-1')).toBeGreaterThan(keys.indexOf('task:streak-gap'))
    await ui.unmount()
  })

  test('paused: no time to the pull request, and nothing runs long', async ($, on) => {
    const { w } = world(on, { rows: [{ ...ROW, state: building(TASKS, { paused: { at: ago(1) } }) }] })
    w.history = HISTORY
    await start($, WT)
    const ui = await mount($, 'terminal')
    const text = await drawn(ui)
    expect(text).not.toContain('PR in')
    expect(text).not.toContain('running long')
    expect(w.statuses.at(-1)).toBe('cairn · Build 2/5 tasks · 1 building · 1 in review · paused')
    await ui.unmount()
  })

  test('the status line carries the range; the stage time counts on between reads', async ($, on) => {
    const { w, clock } = world(on, { rows: [ROW] })
    w.history = HISTORY
    await start($, WT)
    expect(w.statuses.at(-1)).toMatch(/^cairn · Build 2\/5 tasks · 1 building · 1 in review · PR in ~\S+$/)
    await clock.advance(10 * MIN)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).toContain('37m building')
    await ui.unmount()
  })

  test('inline: a line per running task, within seven rows', async ($, on) => {
    const { w } = world(on, { rows: [ROW] })
    w.history = HISTORY
    await start($, WT)
    const ui = await mountAs($, { placement: 'inline' })
    const text = await drawn(ui)
    expect(text).toContain('● SAV-538 Try and practice state routes · build · 27m · running long')
    expect(text).toContain('● App state and version updates · review · 5m')
    expect(text).toMatch(/2 of 5 tasks merged · PR in ~/)
    await ui.unmount()
  })

  test('inline with more tasks than rows: the rest are counted as tasks', async ($, on) => {
    const many = Array.from({ length: 6 }, (_, i) => task(`t${i}`, `Task ${i}`, { status: 'in_progress' }))
    world(on, { rows: [row(building(many), WT)] })
    await start($, WT)
    const ui = await mountAs($, { placement: 'inline' })
    const text = await drawn(ui)
    expect(text).toMatch(/● \+\d more tasks/)
    // The rows go to the tasks, not to a main session that asks nothing.
    expect(text).toContain('● Task 0')
    expect(text).not.toContain('Main session')
    await ui.unmount()
  })
})

describe('one task in full', () => {
  test('a press shows its steps with times, what it holds up and its agents; Back shows the list again', async ($, on) => {
    const name = 'Try and practice state routes'
    const log = [[27, 'task started', name], [12, 'task reviewing', name], [8, 'task fixing', `${name} (attempt 1): fixing classes: x`], [3, 'task reviewing', name]]
      .map(([m, event, detail]) => ({ at: ago(m as number), event, detail }))
    const { w, clock } = world(on, { rows: [{ ...ROW, state: building(TASKS, { log }) }] })
    w.history = HISTORY
    spawns(on)
    await start($, WT)
    const ui = await mount($, 'terminal')
    await $.agent.spawn({ prompt: brief('try-routes-review-again'), description: 'Review · Try routes', subagentType: 'cairn:task-reviewer' })
    await clock.advance(1_000)
    await ui.press({ key: 'task:try-routes:time' })
    const text = await oneLine(ui)
    expect(text).toContain('SAV-538 SAV-539 SAV-540')
    expect(text).toContain('build 15m')
    expect(text).toContain('review 4m')
    expect(text).toContain('fix 5m')
    expect(text).toContain('review 3m so far')
    expect(text).toContain('HOLDS UP Streak gap')
    expect(text).not.toContain('App state and version updates')
    await ui.press({ key: 'agent:agent-1' })
    expect(w.views).toEqual([{ agentId: 'agent-1' }])
    await ui.press({ key: 'task:back' })
    expect(await drawn(ui)).toContain('App state and version updates')
    await ui.unmount()
  })

  test('a waiting task says what it waits on; a tab press shows the list again', async ($, on) => {
    world(on, { rows: [ROW] })
    await start($, WT)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'task:streak-gap' })
    expect(await oneLine(ui)).toContain('WAITS ON Try and practice state routes')
    await ui.press({ key: 'tab:history' })
    await ui.press({ key: 'tab:now' })
    expect(await drawn(ui)).not.toContain('WAITS ON')
    await ui.unmount()
  })
})

test('a name in wide characters keeps a card to its width', () => {
  expect(cells('日本語')).toBe(6)
  expect(cells(topBorder('日本語のとても長いタスクの名前をここに書きます', 46, 'SAV-1'))).toBe(46)
})

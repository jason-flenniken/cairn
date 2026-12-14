import { describe, expect, test } from 'claude-code/testing'
import { drawn, MAIN, mount, plan, ready, row, start, STATE, task, world, WT } from './world.tsx'

// A session works only on the plan it worked on: never the one other plan open, which is another session's.
const OTHER = '/repo/.claude/worktrees/sdlc-beta'
const BETA = () => row(plan({ slug: 'beta', title: 'Beta Build', phases: [{ id: 'p1', name: 'Core', status: 'in_progress', tasks: [task('a', 'A', { status: 'in_progress' }), task('b', 'B')] }] }), OTHER)
const SHOP = (over: Record<string, unknown> = {}) => row(plan(over), WT)

const buttonKeys = async (ui: any): Promise<string[]> => (await ui.findAll({ type: 'Button' })).map((b: { key: string }) => b.key)

describe('the session keeps its own plan', () => {
  test('its plan closes while one other plan runs: the pane and status line still show its plan, closed', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [SHOP({ stage: 'learn' }), BETA()] })
    await start($, MAIN)
    // Run from a workspace folder, not the plan worktree: a cairn command naming the worktree makes the plan its own.
    await $.tool.call({ tool: 'Bash', command: `cd ${WT} && cairn status` })
    const ui = await mount($, 'terminal')
    w.rows = [SHOP({ stage: 'closed' }), BETA()]
    w.mtimes.set(STATE, 2)
    await clock.advance(5_000)
    const text = await drawn(ui)
    expect(text).toMatch(/Acme Storefront · Closed/)
    expect(text).toContain('Other active plans\nBeta Build · Build 0/2')
    expect(text).not.toContain('This session is not in a plan.')
    expect(w.statuses.at(-1)).not.toMatch(/Build/)
    // A closed plan has nothing to pause and no time left.
    expect(await buttonKeys(ui)).not.toContain('pause')
    expect(text).not.toMatch(/left/)
    await ui.unmount()
  })

  test('after its plan closes, a cairn command in another plan\'s worktree moves the session onto that plan', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [SHOP({ stage: 'closed' }), BETA()] })
    await start($, MAIN)
    await $.tool.call({ tool: 'Bash', command: `cd ${WT} && cairn status` })
    await $.tool.call({ tool: 'Bash', command: `cd ${OTHER} && cairn status --json` })
    w.mtimes.set(STATE, 2)
    await clock.advance(5_000)
    expect(w.statuses.at(-1)).toMatch(/^cairn · Build 0\/2 tasks/)
  })

  test('a session in its closed plan\'s worktree takes another plan by a command naming that plan\'s worktree', async ($, on) => {
    const { w, clock } = world(on, { cwd: WT, rows: [SHOP({ stage: 'closed' }), BETA()] })
    await start($, WT)
    await $.tool.call({ tool: 'Bash', command: `cd ${OTHER} && cairn status --json` })
    await clock.advance(5_000)
    expect(w.statuses.at(-1)).toMatch(/^cairn · Build 0\/2 tasks/)
  })

  test('a new plan started from the repo root shows once its first command names its worktree, with another plan open', async ($, on) => {
    const { w, clock } = world(on, { cwd: MAIN, rows: [BETA()] })
    await start($, MAIN)
    const ui = await mount($, 'terminal')
    expect(await drawn(ui)).toContain('This session is not in a plan.')
    // cairn new made the plan; the procedure's next command runs in its worktree.
    w.rows = [SHOP({ stage: 'discover' }), BETA()]
    w.mtimes.set('/repo/.git/worktrees', 2)
    await clock.advance(5_000)
    expect(await drawn(ui)).toContain('This session is not in a plan.')
    // A status read changes no file: the claim alone redraws the pane.
    await $.tool.call({ tool: 'Bash', command: `cd ${WT} && cairn status --json` })
    await clock.advance(5_000)
    expect(await drawn(ui)).toContain('Acme Storefront')
    expect(w.statuses.at(-1)).toMatch(/^cairn · Discover/)
    await ui.unmount()
  })
})

describe('a session with no plan of its own', () => {
  test('with one other plan open it shows none as its own: the plan is an other-plan line', async ($, on) => {
    const { w } = world(on, { cwd: MAIN, rows: [BETA()] })
    await start($, MAIN)
    const ui = await mount($, 'terminal')
    const text = await drawn(ui)
    expect(text).toContain('This session is not in a plan.')
    expect(text).toContain('Other active plans\nBeta Build · Build 0/2')
    expect(w.statuses.at(-1)).toBe('1 active plan')
    await ui.unmount()
  })

  test('/cairn-approve refuses the one other plan\'s PRD', async ($, on) => {
    const { ran } = world(on, { cwd: MAIN, rows: [row(plan({ slug: 'beta', title: 'Beta Build', stage: 'prd' }), OTHER, undefined, ready('prd'))] })
    await start($, MAIN)
    const out = await $.command.run({ command: 'cairn-approve', args: '' })
    expect(out.text).toMatch(/not in a plan/)
    expect(ran('approve')).toEqual([])
  })
})

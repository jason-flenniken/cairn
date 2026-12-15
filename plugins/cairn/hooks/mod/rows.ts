// Reading the repo's plans. A read that fails says why: an empty list would read as "no such plan", and an approval
// given on it would be lost without a word.
import { atom, read } from 'claude-code'
import type { EngineInterface, ProcessRunInit } from 'claude-code'
import type { CairnPlanRow, CairnView } from '../../types/index.d.ts'
import { cairn } from './cli.ts'
import { lastOwnPlan } from './own.ts'

const quick: ProcessRunInit = { timeoutMs: 60_000 }

// The pane's view atom (same key as pane.tsx's), read for where a plan was last seen.
const view = atom({ plugin: 'cairn', key: 'view' } as const, null as CairnView | null)

/** The plans, or why they could not be read; `json` is the whole answer, for what else it carries. */
export type PlansRead = { rows: CairnPlanRow[]; json?: any; why?: undefined } | { rows?: undefined; why: string }

/** Every plan, from `cairn status --all --json` run where the session is. */
export async function readAll($: EngineInterface): Promise<PlansRead> {
  const r = await cairn($, ['status', '--all', '--json'], quick).catch(() => undefined)
  if (r?.exitCode !== 0 || r.json?.ok !== true || !Array.isArray(r.json.plans)) {
    return { why: r?.isCut === true ? 'the list of plans is too long to read' : 'reading the plans failed' }
  }
  return { rows: (r.json.plans as CairnPlanRow[]).filter(p => typeof p?.state?.slug === 'string'), json: r.json }
}

/** The worktree git has checked out on the plan's branch, under the names cairn gives branches. */
async function worktreeOf($: EngineInterface, slug: string): Promise<string | undefined> {
  const r = await $.process.run(['git', 'worktree', 'list', '--porcelain'], quick).catch(() => undefined)
  if (r?.exitCode !== 0) return undefined
  const branches = ['feature', 'fix', 'sdlc'].map(kind => `branch refs/heads/${kind}/${slug}`)
  for (const block of r.stdout.split('\n\n')) {
    const lines = block.split('\n')
    if (lines.some(l => branches.includes(l))) return lines.find(l => l.startsWith('worktree '))?.slice('worktree '.length)
  }
  return undefined
}

/** One plan as a row, from `cairn status --json` run in its worktree: it does not depend on any other plan. */
async function readOne($: EngineInterface, slug: string): Promise<CairnPlanRow | undefined> {
  const seen = (await read($, view))?.plans.find(p => p.state.slug === slug)?.worktree
  const cwd = seen ?? (await worktreeOf($, slug))
  if (cwd === undefined) return undefined
  const r = await cairn($, ['status', '--json'], { ...quick, cwd }).catch(() => undefined)
  if (r?.exitCode !== 0 || r.json?.state?.slug !== slug) return undefined
  return { state: r.json.state, worktree: r.json.planWorktree ?? cwd, dir: r.json.planDir, ready: r.json.ready } as CairnPlanRow
}

/**
 * Every plan; when the list cannot be read, only `slugs` and the session's own plan, each read by itself. One of those
 * missing too is a failed read: deciding whose plan this is without the session's own could hand it another's.
 */
export async function readFor($: EngineInterface, slugs: readonly string[]): Promise<PlansRead> {
  const all = await readAll($)
  if (all.rows !== undefined) return all
  const own = await lastOwnPlan($)
  const wanted = [...new Set(own === undefined ? slugs : [own, ...slugs])]
  const found = (await Promise.all(wanted.map(slug => readOne($, slug)))).filter(r => r !== undefined)
  return found.length > 0 && found.length === wanted.length ? { rows: found } : all
}

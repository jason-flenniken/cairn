import { loadConfig } from './config.ts';
import { branchName, safeRef, targetBranch, type PrRef } from './git.ts';
import type { Ctx } from './locate.ts';
import type { Config, State } from './types.ts';

/** The branch a plan's work lands in, as recorded: the pull request's own target first, then what `cairn new` worked out. */
export const targetOf = (s: State): string => s.pullRequest?.base ?? s.target ?? branchName(s.base);

/**
 * The branch to open the pull request into. A plan started before targets were recorded may have a workspace branch
 * that was never pushed as its base: that one is worked out again. A stacked or milestone plan's base is its target.
 */
export function planTarget(cwd: string, s: State, cfg: Config): string {
  if (s.pullRequest?.base || s.target || s.stackedOn || s.milestone) return targetOf(s);
  return targetBranch(cwd, s.base, cfg.base);
}

/**
 * The branch work that no plan names a target for goes into: the config's `base`, else the main checkout's branch when
 * it is on origin, else origin's default branch.
 */
export function repoBase(ctx: Ctx): string {
  const cfg = loadConfig(ctx.top, ctx.mainRoot);
  if (typeof cfg.base === 'string' && safeRef(ctx.top, cfg.base)) return branchName(cfg.base);
  return targetBranch(ctx.top, ctx.worktrees[0]?.branch ?? 'main');
}

/** The plan's pull request, for a `gh` lookup. Plans closed before `cairn pr open` existed kept only the link given to Linear. */
export const prRefOf = (s: State): PrRef => ({ url: s.pullRequest?.url ?? s.linear?.pr, branch: s.branch });

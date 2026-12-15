import { existsSync } from 'node:fs';
import { planRelOf, type Ctx } from '../locate.ts';
import { emptySections, missingSections } from '../sections.ts';
import { loadState, log } from '../state.ts';
import type { State } from '../types.ts';
import { CliError, hashText, now, readText, Refusal, writeText } from '../util.ts';
import { parseVisual } from '../visual.ts';
import { renderVisual } from '../visual-page.ts';
import { mutate, planCtx, planFile, type Opts, type PlanCtx, type Result } from '../shared.ts';

/** What the visual-writer agent writes, and the page cairn draws from it. Both live in the plan folder. */
export const VISUAL_DATA = 'visual.yaml';
export const VISUAL_PAGE = 'visual.html';

const USAGE = 'usage: cairn visual [on | off [--note "<why>"] | build]';

const approachMissing = (md: string | undefined): boolean => !md || missingSections(md, ['Approach']).length > 0 || emptySections(md, ['Approach']).length > 0;

/** True when the page was drawn from the current prd.md and visual.yaml. */
export function pageCurrent(pc: PlanCtx, s: State): boolean {
  const v = s.visual?.page;
  if (!v || !existsSync(planFile(pc, VISUAL_PAGE))) return false;
  return v.prd === hashText(readText(planFile(pc, 'prd.md')) ?? '') && v.data === hashText(readText(planFile(pc, VISUAL_DATA)) ?? '');
}

/** The page's path while it matches the PRD, for the approval card and `cairn status`. */
export const visualPage = (pc: PlanCtx, s: State): string | undefined => (s.visual?.on && pageCurrent(pc, s) ? planFile(pc, VISUAL_PAGE) : undefined);

/**
 * Why a plan with visuals on cannot have its PRD approved yet: the approach is not settled, or the page does not show
 * this PRD. None with visuals off, and none once the PRD was approved: the page is there to approve from.
 */
export function visualProblems(pc: PlanCtx, s: State, md: string | undefined): string[] {
  if (!s.visual?.on || s.approvals.prd) return [];
  if (approachMissing(md)) return ['prd.md has no ## Approach, which a plan with a visual brief settles before the approval'];
  return pageCurrent(pc, s) ? [] : [s.visual.page ? `${VISUAL_PAGE} was drawn from an older prd.md or ${VISUAL_DATA}` : `${VISUAL_PAGE} has not been built`];
}

export const VISUAL_FIX = 'have the visual-writer agent write visual.yaml, then run cairn visual build (or cairn visual off --note "<why>")';

export function cmdVisual(ctx: Ctx, action: string | undefined, opts: Opts): Result {
  if (action !== undefined && !['on', 'off', 'build'].includes(action)) throw new CliError(USAGE);
  const pc = planCtx(ctx);
  if (action === undefined) return show(pc);
  if (action === 'build') return build(pc);
  return mutate(pc, `visual brief ${action}`, (s) => {
    if (action === 'off') {
      const why = typeof opts.note === 'string' ? opts.note.trim() : '';
      s.visual = { ...s.visual, on: false };
      log(s, 'visual off', why || undefined);
      return { message: 'Visual brief off: the PRD is approved from its text.', data: { visual: false } };
    }
    if (s.track !== 'feature') throw new Refusal(`a ${s.track} plan has no PRD to draw`);
    if (s.milestone) throw new Refusal('a plan of a milestone run is approved with the milestone brief, so it has no visual brief');
    if (s.approvals.prd) throw new Refusal('the PRD is already approved; the visual brief is for approving it');
    s.visual = { ...s.visual, on: true };
    log(s, 'visual on');
    return { message: `Visual brief on. Before the approval: prd.md needs ## Approach, then ${VISUAL_FIX}.`, data: { visual: true } };
  });
}

/** Check visual.yaml against prd.md and draw the page. Nothing is written unless every check passes. */
function build(pc: PlanCtx): Result {
  const before = loadState(pc.plan.dir);
  if (!before.visual?.on) throw new Refusal('the visual brief is off for this plan', ['turn it on first: cairn visual on']);
  const md = readText(planFile(pc, 'prd.md'));
  const data = readText(planFile(pc, VISUAL_DATA));
  if (!md) throw new Refusal('there is no prd.md to draw yet', ['write prd.md first']);
  if (approachMissing(md)) throw new Refusal('prd.md has no ## Approach', ['the prd-writer adds it: the components, how data flows, and each choice with what lost']);
  if (data === undefined) throw new Refusal(`there is no ${VISUAL_DATA} in the plan folder`, ['the visual-writer agent writes it (agents/visual-writer.md has the format)']);
  const { visual, problems } = parseVisual(data, md);
  if (problems.length) throw new Refusal(`${VISUAL_DATA} has ${problems.length} problem${problems.length === 1 ? '' : 's'}`, problems);
  const { html, items } = renderVisual(visual, md);
  return mutate(pc, 'visual brief', (s) => {
    writeText(planFile(pc, VISUAL_PAGE), html);
    s.visual = { on: true, page: { at: now(), prd: hashText(md), data: hashText(data) } };
    log(s, 'visual brief built', `${items.length} items`);
    return { message: `Built ${planRelOf(pc.plan)}/${VISUAL_PAGE}: ${visual.drawings.length} drawing${visual.drawings.length === 1 ? '' : 's'}, ${items.length} numbered items.`, data: { page: planFile(pc, VISUAL_PAGE), items } };
  });
}

/** Whether it is on, where the page is, and what each number on it stands for, so "12: not like this" can be looked up. */
function show(pc: PlanCtx): Result {
  const s = loadState(pc.plan.dir);
  const on = !!s.visual?.on;
  const current = pageCurrent(pc, s);
  if (!on || !current) return { message: on ? `Visual brief on; ${s.visual?.page ? 'the page is older than prd.md or visual.yaml: run cairn visual build' : 'no page yet'}.` : 'Visual brief off.', data: { visual: on, current, page: null, items: [] } };
  const md = readText(planFile(pc, 'prd.md')) ?? '';
  const { visual, problems } = parseVisual(readText(planFile(pc, VISUAL_DATA)) ?? '', md);
  const items = problems.length ? [] : renderVisual(visual, md).items;
  const lines = items.map((i) => `  ${i.n}. ${i.title} (${i.where}${i.covers.length ? `; ${i.covers.join(', ')}` : ''})`);
  return { message: [`Visual brief: ${planFile(pc, VISUAL_PAGE)}`, ...lines].join('\n'), data: { visual: on, current, page: planFile(pc, VISUAL_PAGE), items } };
}

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { commitPaths, fileVersions } from '../git.ts';
import { planRelOf, type Ctx } from '../locate.ts';
import { emptySections, missingSections } from '../sections.ts';
import { loadState, log } from '../state.ts';
import type { Config, State } from '../types.ts';
import { CliError, hashText, localDay, now, pluginRoot, readText, Refusal, writeText } from '../util.ts';
import { parseVisual, requirementIds } from '../visual.ts';
import { parseBuilt } from '../visual-built.ts';
import { renderVisual, type Item } from '../visual-page.ts';
import { allTasks } from '../ready.ts';
import { prReport } from './pr.ts';
import { mutate, planCtx, planFile, type Opts, type PlanCtx, type Result } from '../shared.ts';

/** What the visual-writer agent writes, and the page cairn draws from it. Both live in the plan folder. */
export const VISUAL_DATA = 'visual.yaml';
export const VISUAL_PAGE = 'visual.html';
/** After the build: what the visual-writer found of each numbered item. */
export const VISUAL_BUILT = 'visual-built.yaml';

const USAGE = 'usage: cairn visual [on | off [--note "<why>"] | build [--as-built] | link <url>]';

/** How a session makes and updates the private copy: it has the claude.ai tools, the CLI does not. */
const copyGuide = () => join(pluginRoot(), 'references', 'visual-copy.md');
export const keepsCopy = (cfg: Config): boolean => cfg.visual?.publish === 'claude';

/** The address of a page on claude.ai, as the publishing tools print it. Anything else is not a private copy. */
export function copyUrl(url: string | undefined, cfg: Config): string {
  if (!keepsCopy(cfg)) throw new Refusal('this repo does not keep copies on claude.ai', ['the user turns it on in .cairn/config.json: "visual": { "publish": "claude" }']);
  if (!url || !/^https:\/\/claude\.ai\/[\w./-]+$/.test(url)) throw new CliError(`"${url ?? ''}" is not the address of a claude.ai page`);
  return url;
}

/** Whether a page has a copy, and whether the copy is missing or older than the file. Undefined when the repo keeps none. */
export function copyStanding(cfg: Config, page: string | undefined, copy: { url: string; html: string } | undefined): { url: string | null; due: boolean; guide: string } | undefined {
  if (!keepsCopy(cfg) || !page) return undefined;
  const html = readText(page);
  return html === undefined ? undefined : { url: copy?.url ?? null, due: copy?.html !== hashText(html), guide: copyGuide() };
}

/** The page the PRD was approved from, at any later time: still there after prd.md changed or the build updated it. */
export const approvedPage = (pc: PlanCtx, s: State): string | undefined => (s.visual?.on && s.visual.page && s.approvals.prd && existsSync(planFile(pc, VISUAL_PAGE)) ? planFile(pc, VISUAL_PAGE) : undefined);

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

export function cmdVisual(ctx: Ctx, action: string | undefined, opts: Opts, url?: string): Result {
  if (action !== undefined && !['on', 'off', 'build', 'link'].includes(action)) throw new CliError(USAGE);
  const pc = planCtx(ctx);
  if (action === undefined) return show(pc);
  if (action === 'build') return opts['as-built'] ? buildAfter(pc) : build(pc);
  if (action === 'link') return link(pc, url);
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
  if (before.approvals.prd) throw new Refusal('the PRD was approved from this page, so it stays as it was', ['after the build: cairn visual build --as-built']);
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
    s.visual = { ...s.visual, on: true, page: { at: now(), prd: hashText(md), data: hashText(data) } };
    log(s, 'visual brief built', `${items.length} items`);
    const copy = copyData(pc, s);
    return { message: `Built ${planRelOf(pc.plan)}/${VISUAL_PAGE}: ${visual.drawings.length} drawing${visual.drawings.length === 1 ? '' : 's'}, ${items.length} numbered items.${copy.copy?.due ? ` This repo keeps a private copy on claude.ai: follow ${copy.copy.guide} now.` : ''}`, data: { page: planFile(pc, VISUAL_PAGE), items, ...copy } };
  });
}

const copyData = (pc: PlanCtx, s: State): { copy?: { url: string | null; due: boolean; guide: string } } => {
  const copy = copyStanding(pc.cfg, planFile(pc, VISUAL_PAGE), s.visual?.copy);
  return copy ? { copy } : {};
};

/** Remember where the private copy is, and which file it was made from. */
function link(pc: PlanCtx, url: string | undefined): Result {
  const at = copyUrl(url, pc.cfg);
  const html = readText(planFile(pc, VISUAL_PAGE));
  if (html === undefined) throw new Refusal('there is no visual brief to have a copy of', ['cairn visual build']);
  return mutate(pc, 'private copy of the visual brief', (s) => {
    s.visual = { ...s.visual, on: !!s.visual?.on, copy: { at: now(), url: at, html: hashText(html) } };
    log(s, 'private copy', at);
    return { message: `Recorded the private copy: ${at}`, data: { url: at } };
  });
}

/**
 * The PRD and the drawings as the page showed them when it was approved. prd.md may have been edited since, so its
 * approved text comes from the plan branch's history; when that does not hold it, the current text is the closest there is.
 */
function approvedText(pc: PlanCtx, s: State): { md: string; data: string; edited?: 'approved' | 'current' } {
  const page = s.visual!.page!;
  const data = readText(planFile(pc, VISUAL_DATA)) ?? '';
  if (hashText(data) !== page.data) throw new Refusal(`${VISUAL_DATA} changed after the page was approved from it`, [`put it back as it was approved (git log -- ${planRelOf(pc.plan)}/${VISUAL_DATA})`]);
  const md = readText(planFile(pc, 'prd.md')) ?? '';
  if (hashText(md) === page.prd) return { md, data };
  for (const text of fileVersions(pc.plan.worktree, `${planRelOf(pc.plan)}/prd.md`)) if (hashText(text) === page.prd) return { md: text, data, edited: 'approved' };
  return { md, data, edited: 'current' };
}

/** The approved page with what was built of it, drawn from visual-built.yaml and what cairn recorded. */
function drawAfter(pc: PlanCtx, s: State, at: string): { html: string; items: Item[]; counts: { changed: number; missing: number } } {
  const { md, data, edited } = approvedText(pc, s);
  const page = parseVisual(data, md);
  // A PRD the user changed after approving the page is not the page's mistake: what it never showed is listed on it.
  const broken = page.problems.filter((p) => !page.drift.includes(p));
  if (broken.length) throw new Refusal(`${VISUAL_DATA} can no longer be read`, broken);
  const yaml = readText(planFile(pc, VISUAL_BUILT));
  if (yaml === undefined) throw new Refusal(`there is no ${VISUAL_BUILT} in the plan folder`, ['the visual-writer agent writes it (agents/visual-writer.md, "After the build")']);
  const tasks = allTasks(s);
  const before = renderVisual(page.visual, md).items;
  // Put off and dropped requirements count too: nothing finished built them.
  const undone = [...new Set(before.flatMap((i) => i.covers))].filter((id) => !tasks.some((t) => t.covers.includes(id) && t.status === 'done'));
  const { built, problems } = parseBuilt(yaml, before, undone);
  if (problems.length) throw new Refusal(`${VISUAL_BUILT} has ${problems.length} problem${problems.length === 1 ? '' : 's'}`, problems);
  const { calls, notDone } = prReport(pc, s);
  const added = requirementIds(readText(planFile(pc, 'prd.md')) ?? '').filter((id) => !before.some((i) => i.covers.includes(id)));
  const count = (as: string) => [...built.by.values()].filter((o) => o.as === as).length;
  return { ...renderVisual(page.visual, md, { built, ...(s.approvals.prd && !edited ? { approvedAt: localDay(s.approvals.prd.at) } : {}), at: localDay(at), calls, notDone, added, edited }), counts: { changed: count('changed'), missing: count('missing') } };
}

function buildAfter(pc: PlanCtx): Result {
  const before = loadState(pc.plan.dir);
  if (!approvedPage(pc, before)) throw new Refusal('this plan was not approved from a visual brief, so there is none to update');
  if (!['ship', 'learn', 'closed'].includes(before.stage)) throw new Refusal(`the page is updated once the build is over; the plan is in ${before.stage}`, ['cairn next']);
  const at = now();
  const { html, items, counts } = drawAfter(pc, before, at);
  return mutate(pc, 'visual brief, as built', (s) => {
    writeText(planFile(pc, VISUAL_PAGE), html);
    s.visual = { ...s.visual, on: true, built: { at } };
    log(s, 'visual brief, as built', `${counts.changed} built differently, ${counts.missing} not built`);
    return { message: `Updated ${planRelOf(pc.plan)}/${VISUAL_PAGE} to what was built: ${counts.changed} built differently, ${counts.missing} not built.`, data: { page: planFile(pc, VISUAL_PAGE), items, ...counts } };
  });
}

/**
 * Bring the updated page in line with what the pull request is about to say: proofs may have finished since it was
 * drawn. Its own date stays. A page that cannot be drawn never holds up the pull request.
 */
export function refreshAfter(pc: PlanCtx): void {
  try {
    const s = loadState(pc.plan.dir);
    if (!s.visual?.built || !approvedPage(pc, s)) return;
    const { html } = drawAfter(pc, s, s.visual.built.at);
    if (readText(planFile(pc, VISUAL_PAGE)) !== html) mutate(pc, 'visual brief, as built', () => writeText(planFile(pc, VISUAL_PAGE), html));
    // The pull request links to the page, so it has to be in what is pushed, also where cairn leaves committing to the session.
    if (!pc.cfg.autoCommit) commitPaths(pc.plan.worktree, [VISUAL_PAGE, VISUAL_DATA, VISUAL_BUILT].map((f) => `${planRelOf(pc.plan)}/${f}`), `cairn(${pc.plan.slug}): visual brief, as built`);
  } catch {
    // The page as it was last drawn stays.
  }
}

/** Whether it is on, where the page is, and what each number on it stands for, so "12: not like this" can be looked up. */
function show(pc: PlanCtx): Result {
  const s = loadState(pc.plan.dir);
  const on = !!s.visual?.on;
  const current = pageCurrent(pc, s);
  // After the approval the page stays what was approved, whatever happened to prd.md since.
  if (!on || !(current || approvedPage(pc, s))) return { message: on ? `Visual brief on; ${s.visual?.page ? 'the page is older than prd.md or visual.yaml: run cairn visual build' : 'no page yet'}.` : 'Visual brief off.', data: { visual: on, current, page: null, items: [] } };
  const { md, data } = approvedPage(pc, s) ? approvedText(pc, s) : { md: readText(planFile(pc, 'prd.md')) ?? '', data: readText(planFile(pc, VISUAL_DATA)) ?? '' };
  const { visual, problems, drift } = parseVisual(data, md);
  const items = problems.some((p) => !drift.includes(p)) ? [] : renderVisual(visual, md).items;
  const lines = items.map((i) => `  ${i.n}. ${i.title} (${[i.where, ...(i.covers.length ? [i.covers.join(', ')] : []), ...(i.expect ? ['to judge after the build'] : [])].join('; ')})`);
  return { message: [`Visual brief: ${planFile(pc, VISUAL_PAGE)}`, ...(s.visual?.copy ? [`Private copy: ${s.visual.copy.url}`] : []), ...lines].join('\n'), data: { visual: on, current, page: planFile(pc, VISUAL_PAGE), items, ...copyData(pc, s) } };
}

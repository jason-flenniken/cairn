import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { commitOnto, gitTry } from '../git.ts';
import { planDirName, type Ctx } from '../locate.ts';
import { briefHash, howBuilt, planKey, planStart, planTickets, type MilestoneRecord } from '../milestone.ts';
import { renderMilestone } from '../milestone-page.ts';
import { CAIRN_DIR, DOCS_DIR } from '../paths.ts';
import { ensureExcluded } from '../shared.ts';
import { hashText, now, readText, Refusal, writeText } from '../util.ts';
import { parseSummary, type Summary } from '../visual.ts';
import type { Item } from '../visual-page.ts';

/**
 * The files around a milestone brief's page, in the checkout the run is set up from. They stay out of git until the
 * brief is approved; the page then goes onto the run's branch, so the run's pull request carries it.
 */
const dirOf = (ctx: Ctx, slug: string) => join(ctx.top, CAIRN_DIR, 'work', `milestone-${slug}`);
export const pageFile = (ctx: Ctx, slug: string) => join(dirOf(ctx, slug), 'brief.html');
/** What an agent writes to add a summary to the page. */
export const summaryFile = (ctx: Ctx, slug: string) => join(dirOf(ctx, slug), 'summary.yaml');
/** Every ticket's text in one file, for that agent to read. */
export const ticketsFile = (ctx: Ctx, slug: string) => join(dirOf(ctx, slug), 'tickets.md');

/** The page's path while it shows the brief as it stands. */
export const currentPage = (ctx: Ctx, r: MilestoneRecord): string | undefined =>
  r.page?.brief === briefHash(r) && hashText(readText(pageFile(ctx, r.slug)) ?? '') === r.page.html ? pageFile(ctx, r.slug) : undefined;

/** Draws the page, with the summary in summary.yaml when asked to. Sets `r.page`; the caller saves the record. */
export function drawPage(ctx: Ctx, r: MilestoneRecord, withSummary: boolean): Item[] {
  let summary: Summary | undefined;
  if (withSummary) {
    const yaml = readText(summaryFile(ctx, r.slug));
    if (yaml === undefined) throw new Refusal('there is no summary.yaml for this run', [`the visual-writer agent writes ${summaryFile(ctx, r.slug)}`, `or draw the page without one: cairn milestone page ${r.slug} --no-summary`]);
    const read = parseSummary(yaml, r.plans.map(planKey), r.plans.flatMap((p) => [planKey(p), ...planTickets(r, p)]));
    if (read.problems.length) throw new Refusal(`summary.yaml has ${read.problems.length} problem${read.problems.length === 1 ? '' : 's'}`, read.problems);
    summary = read.summary;
  }
  const { html, items } = renderMilestone(r, summary);
  mkdirSync(dirOf(ctx, r.slug), { recursive: true });
  ensureExcluded(ctx.mainRoot, `${CAIRN_DIR}/work/`);
  writeText(pageFile(ctx, r.slug), html);
  r.page = { at: now(), brief: briefHash(r), html: hashText(html), summary: !!summary };
  return items;
}

/** Writes the tickets as the brief read them, plan by plan. */
export function writeTickets(ctx: Ctx, r: MilestoneRecord): void {
  const titleOf = (k: string) => r.issues.find((i) => i.key === k)?.title ?? k;
  const body = r.plans.flatMap((p) => [
    `# Plan ${planKey(p)}: ${p.title}`,
    `It ${planStart(r, p)}.`,
    ...[...new Set([planKey(p), ...planTickets(r, p)])].flatMap((k) => [`<ticket key="${k}" title="${titleOf(k).replace(/"/g, "'")}">`, r.texts[k]?.trim() || '(no description)', '</ticket>']),
  ]);
  mkdirSync(dirOf(ctx, r.slug), { recursive: true });
  ensureExcluded(ctx.mainRoot, `${CAIRN_DIR}/work/`);
  writeText(ticketsFile(ctx, r.slug), `${[`${r.milestone}. ${howBuilt(r)}`, ...body].join('\n\n')}\n`);
}

/** A page of an earlier brief must not be read as this one. */
export const dropPage = (ctx: Ctx, slug: string): void => {
  if (existsSync(pageFile(ctx, slug))) rmSync(pageFile(ctx, slug));
};

/**
 * Keeps the approved brief's page on the run's branch. The file the user read is kept as it is; when it is gone or was
 * changed since, the page is drawn again without its summary. Never stops an approval: returns what went wrong instead.
 */
export function keepPage(ctx: Ctx, r: MilestoneRecord): { path: string } | { problem: string } {
  try {
    const seen = currentPage(ctx, r);
    const html = seen ? readText(seen)! : renderMilestone(r).html;
    const path = r.keptPage ?? `${DOCS_DIR}/milestones/${planDirName(r.slug, new Date())}.html`;
    // A run approved again may have landed plans since: start from the branch as the remote has it.
    gitTry(['fetch', '-q', 'origin', `${r.branch}:${r.branch}`], ctx.mainRoot);
    commitOnto(ctx.mainRoot, r.branch, path, html, `Brief of ${r.milestone}, as approved`);
    if (!seen) r.page = { at: now(), brief: briefHash(r), html: hashText(html), summary: false };
    r.keptPage = path;
    return { path };
  } catch (e) {
    return { problem: (e as Error).message.split('\n')[0] };
  }
}

import { parse } from 'yaml';
import { isRaw, Reader } from './visual.ts';
import type { Item } from './visual-page.ts';

/**
 * The visual brief after the build: `visual-built.yaml`, written by the visual-writer at ship, says for each numbered
 * thing the plan set out to do whether it was built as planned, built differently, or not built. Nothing here reads or
 * writes files.
 */
export interface Outcome {
  as: 'built' | 'changed' | 'missing';
  /** What was built instead (`changed` only). */
  now?: string;
  why?: string;
}
export interface Built {
  summary: string;
  by: Map<number, Outcome>;
}

/**
 * Read visual-built.yaml against the page the user approved. Every item the plan set out to do (`expect`) has to be
 * judged, so nothing passes as built by being left out. `undone` holds the requirements no finished task built: an item
 * that shows only those cannot be built.
 */
export function parseBuilt(yaml: string, items: Item[], undone: string[]): { built: Built; problems: string[] } {
  const r = new Reader();
  const built: Built = { summary: '', by: new Map() };
  const file = 'visual-built.yaml';
  let doc: unknown;
  try {
    doc = parse(yaml);
  } catch (e) {
    return { built, problems: [`${file} does not parse: ${(e as Error).message.split('\n')[0]}`] };
  }
  if (!isRaw(doc)) return { built, problems: [`${file} must hold summary, and built, changed or missing`] };
  r.keys(doc, ['summary', 'built', 'changed', 'missing'], file);
  built.summary = r.text(doc, 'summary', file, 260);
  const judge = (n: unknown, where: string, outcome: Outcome) => {
    const it = typeof n === 'number' ? items.find((x) => x.n === n) : undefined;
    if (!it) r.problems.push(`${where}: there is no number ${String(n)} on the page (cairn visual lists them)`);
    else if (built.by.has(it.n)) r.problems.push(`${it.n} (${it.title}) is judged twice`);
    else built.by.set(it.n, outcome);
  };
  const list = doc.built ?? [];
  if (!Array.isArray(list)) r.problems.push(`${file}: \`built\` must be a list of numbers, like [1, 2, 5]`);
  else list.forEach((n) => judge(n, '`built`', { as: 'built' }));
  r.list(doc, 'changed', file).forEach((c, i) => {
    const at = `changed #${i + 1}`;
    r.keys(c, ['n', 'now', 'why'], at);
    judge(c.n, at, { as: 'changed', now: r.text(c, 'now', at, 240), why: r.text(c, 'why', at, 240) });
  });
  r.list(doc, 'missing', file).forEach((c, i) => {
    const at = `missing #${i + 1}`;
    r.keys(c, ['n', 'why'], at);
    judge(c.n, at, { as: 'missing', why: r.text(c, 'why', at, 240) });
  });
  const left = items.filter((x) => x.expect && !built.by.has(x.n));
  if (left.length) r.problems.push(`not judged: ${left.map((x) => `${x.n} (${x.title})`).join(', ')}. Put each under \`built\`, \`changed\` or \`missing\``);
  for (const x of items) if (built.by.get(x.n)?.as === 'built' && x.covers.length && x.covers.every((id) => undone.includes(id))) r.problems.push(`${x.n} (${x.title}) is listed as built, and no finished task built ${x.covers.join(', ')}`);
  return { built, problems: r.problems };
}

import { isDone } from './linear.ts';
import { chainLine, howBuilt, planChain, planKey, planStart, planTickets, type MilestonePlan, type MilestoneRecord } from './milestone.ts';
import { block, esc, KIND_INTRO, pageParts, pageShell, type Item } from './visual-page.ts';
import { fits, LABEL_CHARS, MAX_COLS, NOTE_CHARS, wrapLabel, type Graph, type Summary } from './visual.ts';

/**
 * The page a milestone run is approved from. The CLI draws it from the run's record alone: the plans in order, every
 * ticket's text, what is left out. A `summary` an agent wrote adds what each plan changes, in plain words; it only
 * helps the reader, since the approval covers the tickets. Nothing here reads or writes files.
 */

/** The start of a text, never ending in half of an emoji. */
const start = (text: string, n: number) => text.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');

/** A title cut to the two lines a box holds, at a word where it can. */
function boxLabel(title: string): string {
  const words = title.split(/\s+/).filter(Boolean).map((w) => (w.length > LABEL_CHARS ? `${start(w, LABEL_CHARS - 3)}...` : w));
  if (wrapLabel(words.join(' '), LABEL_CHARS)) return words.join(' ');
  for (let n = words.length - 1; n > 0; n--) {
    const cut = `${words.slice(0, n).join(' ')}...`;
    if (wrapLabel(cut, LABEL_CHARS)) return cut;
  }
  return `${start(title, LABEL_CHARS - 3)}...`;
}

/** Only the plans a plan directly follows: one reached through another is not drawn twice. */
function directAfter(plans: MilestonePlan[]): Map<string, string[]> {
  const bySlug = new Map(plans.map((p) => [p.slug, p]));
  const all = new Map<string, Set<string>>();
  // Plans come in an order where each follows what it starts after.
  for (const p of plans) all.set(p.slug, new Set(p.after.flatMap((a) => [a, ...(all.get(a) ?? [])])));
  return new Map(plans.map((p) => [p.slug, p.after.filter((a) => bySlug.has(a) && !p.after.some((b) => b !== a && all.get(b)?.has(a)))]));
}

/** The plans as boxes, each row starting after the ones above it; undefined when one drawing cannot hold them. */
export function planMap(r: MilestoneRecord): Graph | undefined {
  if (r.plans.length < 2) return undefined;
  const after = directAfter(r.plans);
  const row = new Map<string, number>();
  for (const p of r.plans) row.set(p.slug, Math.max(-1, ...after.get(p.slug)!.map((a) => row.get(a) ?? -1)) + 1);
  const boxes: Graph['boxes'] = [];
  let top = 0;
  for (let depth = 0; depth <= Math.max(...row.values()); depth++) {
    const here = r.plans.filter((p) => row.get(p.slug) === depth);
    here.forEach((p, i) => {
      const n = planTickets(r, p).length;
      const note = `${planKey(p)} · ${n} ticket${n === 1 ? '' : 's'}`;
      boxes.push({ id: p.slug, col: i % MAX_COLS, row: top + Math.floor(i / MAX_COLS), span: 1, label: boxLabel(p.title), ...(note.length <= NOTE_CHARS ? { note } : {}), question: false, covers: [], detail: `${planKey(p)} ${p.title}: ${planStart(r, p)}.` });
    });
    // More plans side by side than a row holds go on into the next rows.
    top += Math.ceil(here.length / MAX_COLS);
  }
  const g: Graph = { boxes, arrows: r.plans.flatMap((p) => after.get(p.slug)!.map((a) => ({ from: a, to: p.slug, removed: false }))) };
  return fits(g) ? g : undefined;
}

/** Linear writes a mention of a ticket as a tag; a person reads its key, and whatever else the tag holds. */
const readable = (text: string) =>
  text.replace(/<issue\b([^<>]*)>(?:([^<]*)<\/issue>)?/g, (tag, attrs: string, inside = '') => {
    const key = /\blabel="([^"]+)"/.exec(attrs)?.[1];
    if (!key) return tag;
    return inside.trim() && inside.trim() !== key ? `${key} (${inside.trim()})` : key;
  });

export function renderMilestone(r: MilestoneRecord, summary?: Summary): { html: string; items: Item[] } {
  const { items, item, drawing, key, part, listed } = pageParts();
  const byKey = new Map([...r.known, ...r.issues].map((i) => [i.key, i]));
  const titleOf = (k: string) => byKey.get(k)?.title ?? k;
  const count = r.plans.reduce((n, p) => n + planTickets(r, p).length, 0);
  const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

  const changes = summary
    ? part('What changes', 'What is there today, and what it becomes. Written to help you read the tickets: those are what you approve.', `<div class="sheet ba"><div>Today</div><div>After this run</div>${r.plans
        .flatMap((p) => summary.changes.filter((c) => c.plan === planKey(p)).map((c) => ({ c, p })))
        .map(({ c, p }) => {
          const it = item('What changes', c.after, [planKey(p)], `Today: ${c.before}`);
          return `<div>${esc(c.before)}</div><div><span class="press" ${it.attrs}><span class="num">${it.n}</span> ${esc(c.after)}</span><small>${esc(`${planKey(p)} ${p.title}`)}</small></div>`;
        })
        .join('')}</div>`)
    : '';
  const needs = listed('Needed from you', 'Nobody else can supply these.', (summary?.needs ?? []).map((n) => ({ title: n.what, rest: n.why })));

  const g = planMap(r);
  const map = g ? part('The order', `An arrow means the plan below starts once the one above has landed. ${chainLine(planChain(r.plans), r.plans.length)}`, `<div class="sheet">${drawing(g, 'The order', false)}</div>`) : '';
  const flows = (summary?.drawings ?? []).map((d) => part(d.title, d.intro ?? KIND_INTRO[d.kind], `${key(d)}<div class="sheet">${drawing(d, d.title)}</div>`));

  const text = (k: string) => (r.texts[k]?.trim() ? block(readable(r.texts[k]), true) : '<p>This ticket has no description.</p>');
  const plans = part('The plans', g ? 'Open a ticket to read it in full. These texts are what you approve.' : `In order. ${chainLine(planChain(r.plans), r.plans.length)} Open a ticket to read it in full. These texts are what you approve.`, `<div class="dec">${r.plans
    .map((p) => {
      const it = item('The plans', `${planKey(p)} ${p.title}`, [], `${planStart(r, p)}.`);
      const tickets = planTickets(r, p).map((k) => {
        const t = item(`${planKey(p)} ${p.title}`, p.epic ? `${k} ${titleOf(k)}` : `${k} (its ticket)`);
        return `<details><summary><span class="press" ${t.attrs}><span class="num">${t.n}</span> ${esc(p.epic ? `${k} ${titleOf(k)}` : 'The ticket in full')}</span></summary>${text(k)}</details>`;
      });
      const done = p.issues.filter((k) => k !== p.epic && isDone(byKey.get(k)));
      const begins = planStart(r, p);
      return `<div class="sheet"><h3 class="press" ${it.attrs}><span class="num">${it.n}</span> ${esc(`${planKey(p)} ${p.title}`)}</h3><p class="why">${esc(`${begins[0].toUpperCase()}${begins.slice(1)}. ${many(tickets.length, 'ticket')}.${done.length ? ` Already done: ${done.join(', ')}.` : ''}`)}</p><div class="in">${p.epic ? `<details><summary>What ${esc(p.epic)} says about all of it</summary>${text(p.epic)}</details>` : ''}${tickets.join('')}</div></div>`;
    })
    .join('')}</div>`);

  const waits = listed('Waiting on work outside this run', 'These plans cannot start until that work is done.', r.plans.filter((p) => p.waitsOn.length).map((p) => ({ title: `${planKey(p)} ${p.title}`, rest: p.waitsOn.map((k) => `${k} ${byKey.has(k) ? titleOf(k) : ''}`.trim()).join(', ') })));
  const out = listed('Left out', 'In the milestone, and built by no plan of this run.', r.out.map((o) => ({ title: `${o.key} ${byKey.has(o.key) ? titleOf(o.key) : ''}`.trim(), rest: o.reason })));

  const lead = `${summary ? `${summary.outcome} ` : ''}${many(count, 'ticket')} in ${many(r.plans.length, 'plan')}. ${howBuilt(r)}`;
  return { html: pageShell(r.milestone, lead, [changes, needs, map, ...flows, plans, waits, out]), items };
}

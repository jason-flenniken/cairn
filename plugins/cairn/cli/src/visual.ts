import { parse } from 'yaml';
import { ids, sections } from './sections.ts';

/**
 * The visual brief: `visual.yaml` (written by the visual-writer agent) read, checked against prd.md and drawn as one
 * self-contained page. The agent writes short lists of boxes and arrows; everything about how they look and where the
 * lines run is here. Nothing in this file reads or writes files.
 */

export type Mark = 'new' | 'changed';
type Side = 'top' | 'bottom' | 'left' | 'right';

export interface Box {
  id: string;
  col: number;
  row: number;
  span: number;
  label: string;
  note?: string;
  mark?: Mark;
  question: boolean;
  covers: string[];
  detail?: string;
}
export interface Arrow {
  from: string;
  to: string;
  label?: string;
  removed: boolean;
}
export interface Graph {
  boxes: Box[];
  arrows: Arrow[];
}
export interface Drawing extends Graph {
  kind: 'flow' | 'states' | 'system';
  title: string;
  intro?: string;
}
export interface Change {
  before: string;
  after: string;
  covers: string[];
}
export interface Choice {
  question: string;
  picked: string;
  lost: { option: string; because: string }[];
  covers: string[];
}
export interface OpenChoice {
  question: string;
  intro?: string;
  covers: string[];
  options: { label: string; why: string; recommended: boolean; drawing?: Graph }[];
}
export interface Visual {
  title: string;
  outcome: string;
  changes: Change[];
  drawings: Drawing[];
  choices: Choice[];
  open: OpenChoice[];
}

export const MAX_BOXES = 14;
export const MAX_COLS = 4;
export const MAX_ROWS = 8;
const KINDS = ['flow', 'states', 'system'] as const;
/** Sizes of a drawing, in its own units. A box holds two label lines and one note line. */
const BOX_W = 184;
export const BOX_H = 70;
const GAP_X = 44;
const GAP_Y = 56;
const MARGIN = 10;
const LANE = 26;
/** Height of one arrow's track in a gap between rows: a line and the label above it. */
const TRACK = 22;
export const LABEL_CHARS = 21;
export const NOTE_CHARS = 28;
const ARROW_CHARS = 16;
/** The widest a drawing may get before its text is too small to read on the page. */
const MAX_WIDTH = 1060;

// ---------- reading and checking ----------

type Raw = Record<string, unknown>;
export const isRaw = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);

/** Split a label into at most `lines` lines of `max` characters, on spaces. Undefined when it does not fit. */
export function wrapLabel(text: string, max: number, lines = 2): string[] | undefined {
  const out: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = out.at(-1);
    if (last !== undefined && `${last} ${word}`.length <= max) out[out.length - 1] = `${last} ${word}`;
    else out.push(word);
  }
  return out.length <= lines && out.every((l) => l.length <= max) ? out : undefined;
}

/** How many characters fit in a box: wider with a span, narrower in a question's pointed shape. */
export const room = (b: Pick<Box, 'span' | 'question'>, chars: number) =>
  Math.floor((chars * (b.span * BOX_W + (b.span - 1) * GAP_X)) / BOX_W) - (b.question ? 4 : 0);

export class Reader {
  problems: string[] = [];
  used = new Set<string>();
  /** What `covers` lists, for its message. */
  private ids: string;
  constructor(ids = 'requirement ids, like [FR-01]') {
    this.ids = ids;
  }

  /** Reports keys nothing reads, so a misspelled one is not silently dropped from the page. */
  keys(o: Raw, known: string[], where: string): void {
    const extra = Object.keys(o).filter((k) => !known.includes(k));
    if (extra.length) this.problems.push(`${where}: unknown ${extra.length === 1 ? 'key' : 'keys'} ${extra.map((k) => `\`${k}\``).join(', ')} (known: ${known.join(', ')}). Text that holds a comma or a colon needs quotes`);
  }
  text(o: Raw, key: string, where: string, max: number): string {
    const v = this.maybe(o, key, where, max);
    if (v === undefined) this.problems.push(`${where}: \`${key}\` is missing`);
    return v ?? '';
  }
  maybe(o: Raw, key: string, where: string, max: number): string | undefined {
    const v = o[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string' && typeof v !== 'number') {
      this.problems.push(`${where}: \`${key}\` must be text`);
      return undefined;
    }
    const s = String(v).replace(/\s+/g, ' ').trim();
    if (!s) return undefined;
    if (s.length > max) this.problems.push(`${where}: \`${key}\` is ${s.length} characters; at most ${max}`);
    return s;
  }
  flag(o: Raw, key: string, where: string): boolean {
    const v = o[key];
    if (v !== undefined && typeof v !== 'boolean') this.problems.push(`${where}: \`${key}\` must be true or false`);
    return v === true;
  }
  list(o: Raw, key: string, where: string): Raw[] {
    const v = o[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || !v.every(isRaw)) {
      this.problems.push(`${where}: \`${key}\` must be a list of entries`);
      return [];
    }
    return v;
  }
  covers(o: Raw, where: string): string[] {
    const v = o.covers;
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) {
      this.problems.push(`${where}: \`covers\` must be a list of ${this.ids}`);
      return [];
    }
    v.forEach((x) => this.used.add(x));
    return v;
  }
}

function readGraph(r: Reader, o: Raw, where: string): Graph {
  const before = r.problems.length;
  const boxes = r.list(o, 'boxes', where).map((b, i): Box => {
    const id = typeof b.id === 'string' ? b.id : '';
    const at = `${where}, box ${id ? `"${id}"` : `#${i + 1}`}`;
    if (!id) r.problems.push(`${at}: \`id\` is missing`);
    r.keys(b, ['id', 'at', 'span', 'label', 'note', 'mark', 'question', 'covers', 'detail'], at);
    const pos = Array.isArray(b.at) && b.at.length === 2 && b.at.every((n) => Number.isInteger(n) && n >= 0) ? (b.at as number[]) : undefined;
    if (!pos) r.problems.push(`${at}: \`at\` must be [column, row], counted from 0`);
    const span = b.span === undefined ? 1 : b.span;
    const okSpan = typeof span === 'number' && Number.isInteger(span) && span >= 1 && span <= MAX_COLS;
    if (!okSpan) r.problems.push(`${at}: \`span\` must be a whole number of columns, 1 to ${MAX_COLS}`);
    const mark = b.mark as Mark | undefined;
    if (mark !== undefined && mark !== 'new' && mark !== 'changed') r.problems.push(`${at}: \`mark\` must be new or changed (leave it out for something that is already there)`);
    const box: Box = {
      id,
      col: pos?.[0] ?? 0,
      row: pos?.[1] ?? 0,
      span: okSpan ? span : 1,
      label: r.text(b, 'label', at, 80),
      note: r.maybe(b, 'note', at, 80),
      mark: mark === 'new' || mark === 'changed' ? mark : undefined,
      question: r.flag(b, 'question', at),
      covers: r.covers(b, at),
      detail: r.maybe(b, 'detail', at, 320),
    };
    if (pos && box.col + box.span > MAX_COLS) r.problems.push(`${at}: it reaches past column ${MAX_COLS - 1}; a drawing has at most ${MAX_COLS} columns`);
    if (pos && box.row >= MAX_ROWS) r.problems.push(`${at}: it is in row ${box.row}; a drawing has at most ${MAX_ROWS} rows (0 to ${MAX_ROWS - 1})`);
    if (box.label && !wrapLabel(box.label, room(box, LABEL_CHARS))) r.problems.push(`${at}: the label "${box.label}" does not fit: at most two lines of ${room(box, LABEL_CHARS)} characters. Shorten it, and put the rest in \`detail\``);
    if (box.note && box.note.length > room(box, NOTE_CHARS)) r.problems.push(`${at}: the note "${box.note}" does not fit: at most ${room(box, NOTE_CHARS)} characters. Put the rest in \`detail\``);
    return box;
  });
  if (!boxes.length) r.problems.push(`${where}: it has no boxes`);
  if (boxes.length > MAX_BOXES) r.problems.push(`${where}: ${boxes.length} boxes; at most ${MAX_BOXES}. Split it into two drawings, or draw less`);
  const byId = new Map<string, Box>();
  const taken = new Map<string, string>();
  for (const b of boxes) {
    if (b.id && byId.has(b.id)) r.problems.push(`${where}: the box id "${b.id}" is used twice`);
    byId.set(b.id, b);
    // A box already refused for reaching past the last column is only checked up to it.
    for (let c = b.col; c < Math.min(b.col + b.span, MAX_COLS); c++) {
      const cell = `${c},${b.row}`;
      const other = taken.get(cell);
      if (other !== undefined && other !== b.id) r.problems.push(`${where}: boxes "${other}" and "${b.id}" share the place [${c}, ${b.row}]`);
      taken.set(cell, b.id);
    }
  }
  const pairs = new Set<string>();
  const arrows = r.list(o, 'arrows', where).map((a, i): Arrow => {
    const from = String(a.from ?? '');
    const to = String(a.to ?? '');
    const at = `${where}, arrow #${i + 1} (${from || '?'} to ${to || '?'})`;
    r.keys(a, ['from', 'to', 'label', 'removed'], at);
    for (const end of [from, to]) if (!byId.has(end)) r.problems.push(`${at}: there is no box "${end}"`);
    if (from && from === to) r.problems.push(`${at}: an arrow needs two different boxes`);
    if (pairs.has(`${from} ${to}`)) r.problems.push(`${at}: that arrow is already there; put both labels on one`);
    pairs.add(`${from} ${to}`);
    return { from, to, label: r.maybe(a, 'label', at, ARROW_CHARS), removed: r.flag(a, 'removed', at) };
  });
  const g = { boxes, arrows };
  // Measured only when the drawing is otherwise right: the layout needs every box and arrow to be real.
  if (r.problems.length === before && layout(g).width > MAX_WIDTH)
    r.problems.push(`${where}: it is too wide to read. Shorten the arrow labels between boxes in the same row, or use fewer columns`);
  return g;
}

function readDrawings(r: Reader, doc: Raw, file: string): Drawing[] {
  return r.list(doc, 'drawings', file).map((d, i) => {
    const title = r.text(d, 'title', `drawing #${i + 1}`, 70);
    const at = `drawing "${title || `#${i + 1}`}"`;
    r.keys(d, ['kind', 'title', 'intro', 'boxes', 'arrows'], at);
    if (!(KINDS as readonly unknown[]).includes(d.kind)) r.problems.push(`${at}: \`kind\` must be ${KINDS.join(', ')}`);
    return { kind: d.kind as Drawing['kind'], title, intro: r.maybe(d, 'intro', at, 200), ...readGraph(r, d, at) };
  });
}

/** Text compared without case, punctuation or spacing. */
const loose = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const requirementsOf = (prdMd: string) => sections(prdMd).get('requirements') ?? sections(prdMd).get('functional requirements') ?? '';

/** The ids prd.md gives its requirements: the bold id that starts each one, not an id another requirement mentions. */
export function requirementIds(prdMd: string): string[] {
  const body = requirementsOf(prdMd);
  const bold = [...body.matchAll(/^\s*[-*]\s+\*\*(FR-\d+)\b/gm)].map((m) => m[1]);
  return bold.length ? [...new Set(bold)] : ids(body);
}

/**
 * Read visual.yaml and check it against prd.md. `visual` is only safe to draw when there are no problems, or none but
 * `drift`: the ones that only say prd.md and the page differ. They are in `problems` too, since a page to approve from
 * may have none; a page drawn after the build may, when the PRD was changed on the way.
 */
export function parseVisual(yaml: string, prdMd: string): { visual: Visual; problems: string[]; drift: string[] } {
  const r = new Reader();
  const drift: string[] = [];
  const differs = (problem: string) => {
    drift.push(problem);
    r.problems.push(problem);
  };
  const empty: Visual = { title: '', outcome: '', changes: [], drawings: [], choices: [], open: [] };
  let doc: unknown;
  try {
    doc = parse(yaml);
  } catch (e) {
    return { visual: empty, drift, problems: [`visual.yaml does not parse: ${(e as Error).message.split('\n')[0]}`] };
  }
  if (!isRaw(doc)) return { visual: empty, drift, problems: ['visual.yaml must hold title, outcome, changes and drawings'] };
  r.keys(doc, ['title', 'outcome', 'changes', 'drawings', 'choices', 'open'], 'visual.yaml');
  const visual: Visual = {
    title: r.text(doc, 'title', 'visual.yaml', 80),
    outcome: r.text(doc, 'outcome', 'visual.yaml', 260),
    changes: r.list(doc, 'changes', 'visual.yaml').map((c, i) => {
      const at = `change #${i + 1}`;
      r.keys(c, ['before', 'after', 'covers'], at);
      return { before: r.text(c, 'before', at, 140), after: r.text(c, 'after', at, 140), covers: r.covers(c, at) };
    }),
    drawings: readDrawings(r, doc, 'visual.yaml'),
    choices: r.list(doc, 'choices', 'visual.yaml').map((c, i) => {
      const question = r.text(c, 'question', `choice #${i + 1}`, 120);
      const at = `choice "${question || `#${i + 1}`}"`;
      r.keys(c, ['question', 'picked', 'lost', 'covers'], at);
      const lost = r.list(c, 'lost', at).map((l, n) => {
        r.keys(l, ['option', 'because'], `${at}, lost #${n + 1}`);
        return { option: r.text(l, 'option', `${at}, lost #${n + 1}`, 120), because: r.text(l, 'because', `${at}, lost #${n + 1}`, 240) };
      });
      return { question, picked: r.text(c, 'picked', at, 200), lost, covers: r.covers(c, at) };
    }),
    open: r.list(doc, 'open', 'visual.yaml').map((c, i) => {
      const question = r.text(c, 'question', `open choice #${i + 1}`, 120);
      const at = `open choice "${question || `#${i + 1}`}"`;
      r.keys(c, ['question', 'intro', 'covers', 'options'], at);
      const options = r.list(c, 'options', at).map((x, n) => {
        const label = r.text(x, 'label', `${at}, option #${n + 1}`, 60);
        const where = `${at}, option "${label || `#${n + 1}`}"`;
        r.keys(x, ['label', 'why', 'recommended', 'drawing'], where);
        if (x.drawing !== undefined && !isRaw(x.drawing)) r.problems.push(`${where}: \`drawing\` must hold boxes and arrows`);
        if (isRaw(x.drawing)) r.keys(x.drawing, ['boxes', 'arrows'], `${where}, drawing`);
        return { label, why: r.text(x, 'why', where, 240), recommended: r.flag(x, 'recommended', where), ...(isRaw(x.drawing) ? { drawing: readGraph(r, x.drawing, where) } : {}) };
      });
      if (options.length < 2 || options.length > 3) r.problems.push(`${at}: give two or three options, not ${options.length}`);
      const picked = options.filter((x) => x.recommended);
      if (picked.length !== 1) r.problems.push(`${at}: mark exactly one option \`recommended: true\`: it is what gets built unless the user picks another`);
      // Approving the PRD accepts the recommended option, so the PRD has to say it.
      else if (!loose(prdMd).includes(loose(picked[0].label)))
        differs(`${at}: prd.md does not say "${picked[0].label}", so approving it would not settle the question. Add \`- Assumed: ${question} -> ${picked[0].label}. <why it is easy to undo>\` under ## Assumptions, or use the PRD's words for the option`);
      return { question, intro: r.maybe(c, 'intro', at, 200), covers: r.covers(c, at), options };
    }),
  };
  if (!visual.changes.length) r.problems.push('`changes` is empty: say what is there today and what it becomes, one line each');
  if (!visual.drawings.length) r.problems.push('`drawings` is empty: draw at least how it fits the system');
  const known = requirementIds(prdMd);
  const missing = known.filter((id) => !r.used.has(id));
  if (missing.length) differs(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} in prd.md and nowhere on the page: add ${missing.length === 1 ? 'it' : 'them'} to the \`covers\` of a change, a box or a choice that shows ${missing.length === 1 ? 'it' : 'them'}`);
  const unknown = [...r.used].filter((id) => !known.includes(id));
  if (unknown.length) differs(`${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} on the page and not in prd.md's Requirements: \`covers\` takes only those ids (FR-, not NFR-)`);
  return { visual, problems: r.problems, drift };
}

/** What an agent adds to a milestone's page: what each plan changes for the person using the product, in plain words. */
export interface Summary {
  outcome: string;
  /** `plan` is the key the brief leads the plan with: its epic, or its one ticket. */
  changes: { plan: string; before: string; after: string }[];
  /** What only the person can supply, such as a key or an account. */
  needs: { what: string; why: string }[];
  drawings: Drawing[];
}

const MAX_PER_PLAN = 3;
const MAX_FLOWS = 3;

/** Read summary.yaml and check it against a run's plans and tickets. `summary` is only safe to draw when there are no problems. */
export function parseSummary(yaml: string, plans: string[], tickets: string[]): { summary: Summary; problems: string[] } {
  const r = new Reader(`ticket keys, like [${tickets[0] ?? 'SAV-1'}]`);
  let doc: unknown;
  try {
    doc = parse(yaml);
  } catch (e) {
    return { summary: { outcome: '', changes: [], needs: [], drawings: [] }, problems: [`summary.yaml does not parse: ${(e as Error).message.split('\n')[0]}`] };
  }
  if (!isRaw(doc)) return { summary: { outcome: '', changes: [], needs: [], drawings: [] }, problems: ['summary.yaml must hold outcome and changes'] };
  r.keys(doc, ['outcome', 'changes', 'needs', 'drawings'], 'summary.yaml');
  const summary: Summary = {
    outcome: r.text(doc, 'outcome', 'summary.yaml', 260),
    changes: r.list(doc, 'changes', 'summary.yaml').map((c, i) => {
      const plan = r.text(c, 'plan', `change #${i + 1}`, 40);
      const at = `change #${i + 1} (${plan || '?'})`;
      r.keys(c, ['plan', 'before', 'after'], at);
      if (plan && !plans.includes(plan)) r.problems.push(`${at}: there is no plan "${plan}" in this run (its plans: ${plans.join(', ')})`);
      return { plan, before: r.text(c, 'before', at, 140), after: r.text(c, 'after', at, 140) };
    }),
    needs: r.list(doc, 'needs', 'summary.yaml').map((n, i) => {
      const at = `need #${i + 1}`;
      r.keys(n, ['what', 'why'], at);
      return { what: r.text(n, 'what', at, 160), why: r.text(n, 'why', at, 240) };
    }),
    drawings: readDrawings(r, doc, 'summary.yaml'),
  };
  const count = (p: string) => summary.changes.filter((c) => c.plan === p).length;
  const missing = plans.filter((p) => !count(p));
  if (missing.length) r.problems.push(`${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} no entry under \`changes\`: say what is there today and what it becomes, for every plan`);
  for (const p of plans) if (count(p) > MAX_PER_PLAN) r.problems.push(`${p} has ${count(p)} entries under \`changes\`; at most ${MAX_PER_PLAN}, the ones a person would notice`);
  if (summary.drawings.length > MAX_FLOWS) r.problems.push(`${summary.drawings.length} drawings; at most ${MAX_FLOWS} for a run`);
  const unknown = [...r.used].filter((k) => !tickets.includes(k));
  if (unknown.length) r.problems.push(`${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} in a \`covers\` and not a ticket of this run`);
  return { summary, problems: r.problems };
}

/** True when a drawing made by the CLI can be read on the page: within the same limits an agent's drawing is held to. */
export const fits = (g: Graph): boolean =>
  g.boxes.length <= MAX_BOXES && g.boxes.every((b) => b.row < MAX_ROWS && b.col + b.span <= MAX_COLS) && layout(g).width <= MAX_WIDTH;

// ---------- layout ----------

type Point = [number, number];
interface Line {
  arrow: Arrow;
  points: Point[];
  /** Where the label sits: the middle of its baseline. */
  label?: Point;
  /** The label goes under the line: the lower of two arrows running side by side. */
  below?: boolean;
  /** The height kept free for the label of an arrow that runs straight down or up. */
  slot?: number;
}
export interface Layout {
  width: number;
  height: number;
  x: (b: Box) => number;
  y: (b: Box) => number;
  w: (b: Box) => number;
  lines: Line[];
}

/**
 * Where each box sits and how each arrow runs. Arrows only run through the gaps between rows and columns, never across
 * a box: straight to a neighbour, else along the gap above or below and down a free column, else down a free gap
 * between columns (or past the edge, which is always free).
 */
export function layout(g: Graph): Layout {
  const byId = new Map(g.boxes.map((b) => [b.id, b]));
  const end = (a: Arrow) => ({ A: byId.get(a.from) as Box, B: byId.get(a.to) as Box });
  const cells = new Set(g.boxes.flatMap((b) => Array.from({ length: b.span }, (_, i) => `${b.col + i},${b.row}`)));
  const cols = Math.max(...g.boxes.map((b) => b.col + b.span));
  const rows = Math.max(...g.boxes.map((b) => b.row)) + 1;
  const both = new Set(g.arrows.filter((a) => g.arrows.some((z) => z.from === a.to && z.to === a.from)));
  const last = (b: Box) => b.col + b.span - 1;
  const mid = (b: Box) => b.col + (b.span - 1) / 2;
  const between = (n: number, a: number, b: number) => n > Math.min(a, b) && n < Math.max(a, b);
  /** No box in row `row` strictly between columns `a` and `b`. */
  const rowFree = (row: number, a: number, b: number) => !g.boxes.some((z) => z.row === row && Array.from({ length: z.span }, (_, i) => z.col + i).some((c) => between(c, a, b)));
  /** No box in the column strictly between rows `a` and `b`; a half column lies between two and needs both. */
  const colFree = (col: number, a: number, b: number) => !g.boxes.some((z) => between(z.row, a, b) && z.col <= Math.ceil(col) && last(z) >= Math.floor(col));
  /** No box lies across the gap left of column `at`, strictly between rows `a` and `b`. */
  const gapFree = (at: number, a: number, b: number) => !g.boxes.some((z) => between(z.row, a, b) && z.col < at && last(z) >= at);
  const beside = (A: Box, B: Box) => A.row === B.row && rowFree(A.row, A.col < B.col ? last(A) : A.col, A.col < B.col ? B.col : last(B));
  /** The column an arrow leaves or enters `b` at: its own, or for a wide box the one nearest the other end. */
  const port = (b: Box, other: Box) => (b.span === 1 || (mid(b) === mid(other) && b.span === other.span) ? mid(b) : Math.min(last(b), Math.max(b.col, Math.floor(mid(other)))));
  /** The gap (left of which column) an arrow with no free column runs down, or undefined when it needs none. */
  const laneOf = (a: Arrow): number | undefined => {
    const { A, B } = end(a);
    if (A.row === B.row || colFree(port(B, A), A.row, B.row) || colFree(port(A, B), A.row, B.row)) return undefined;
    const free = Array.from({ length: cols + 1 }, (_, i) => i).filter((i) => gapFree(i, A.row, B.row));
    return free.sort((p, q) => Math.abs(p - 0.5 - port(B, A)) - Math.abs(q - 0.5 - port(B, A)))[0];
  };
  const lanes = new Set(g.arrows.map(laneOf));
  // A label between two boxes of one row needs the gap to hold it.
  const gap = Math.max(GAP_X, ...g.arrows.filter((a) => a.label && beside(end(a).A, end(a).B)).map((a) => (a.label as string).length * 6.6 + 30));
  const left = MARGIN + (lanes.has(0) ? LANE : 0);
  const x = (b: Box) => left + b.col * (BOX_W + gap);
  const w = (b: Box) => b.span * BOX_W + (b.span - 1) * gap;
  const colX = (col: number) => left + col * (BOX_W + gap) + BOX_W / 2;
  const right = left + cols * BOX_W + (cols - 1) * gap;
  const laneX = (at: number) => (at === 0 ? MARGIN + 6 : at === cols ? right + LANE - 6 : left + at * (BOX_W + gap) - gap / 2);

  // Arrows sharing a gap between rows each get their own track in it, except those ending at the same box, which join
  // up. A gap grows with its tracks, so the lines and their labels stay apart.
  const tracks = new Map<number, string[]>();
  const trackAt = (gapRow: number, key: string): number => {
    const t = tracks.get(gapRow) ?? [];
    if (!t.includes(key)) t.push(key);
    tracks.set(gapRow, t);
    return t.indexOf(key);
  };
  const tall = new Map<number, number>();
  const gapY = (row: number) => tall.get(row) ?? GAP_Y;
  const rowY = (row: number) => {
    let at = MARGIN;
    for (let r = 0; r < row; r++) at += BOX_H + gapY(r);
    return at;
  };
  const y = (b: Box) => rowY(b.row);
  const track = (gapRow: number, key: string): number => {
    const n = trackAt(gapRow, key);
    const of = (tracks.get(gapRow) as string[]).length;
    const top = rowY(gapRow) + BOX_H;
    return tall.has(gapRow) ? top + TRACK + n * TRACK : top + (GAP_Y * (n + 1)) / (of + 1);
  };

  const route = (arrow: Arrow): Line => {
    const { A, B } = end(arrow);
    const pair = both.has(arrow);
    const toRight = B.col > A.col;
    if (beside(A, B)) {
      const off = pair ? (toRight ? -14 : 14) : 0;
      const cy = y(A) + BOX_H / 2 + off;
      const p: Point = [toRight ? x(A) + w(A) : x(A), cy];
      const q: Point = [toRight ? x(B) : x(B) + w(B), cy];
      return { arrow, points: [p, q], ...(off > 0 ? { below: true } : {}) };
    }
    if (A.row === B.row) {
      // Other boxes sit between them: go under the row.
      const ty = track(A.row, `${B.id} under`);
      const ax = x(A) + w(A) / 2 + (toRight ? 18 : -18);
      const bx = x(B) + w(B) / 2 + (toRight ? -18 : 18);
      const bottom = y(A) + BOX_H;
      return { arrow, points: [[ax, bottom], [ax, ty], [bx, ty], [bx, bottom]] };
    }
    const down = B.row > A.row;
    const aY = down ? y(A) + BOX_H : y(A);
    const bY = down ? y(B) : y(B) + BOX_H;
    // A question's answers leave from its sides when the way is clear, so "yes" and "no" read apart.
    const bMid = mid(B);
    if (A.question && !pair && Number.isInteger(bMid) && (bMid < A.col || bMid > last(A)) && !cells.has(`${bMid},${A.row}`) && rowFree(A.row, bMid > A.col ? last(A) : A.col, bMid) && colFree(bMid, A.row, B.row)) {
      const cy = y(A) + BOX_H / 2;
      const sx = bMid > A.col ? x(A) + w(A) : x(A);
      return { arrow, points: [[sx, cy], [colX(bMid), cy], [colX(bMid), bY]] };
    }
    // Arrows going back up sit off the middle, clear of the ones coming down.
    // A removed one keeps off the live ones, or the two would draw as one line.
    const shift = (down ? (pair ? -22 : 0) : 22) + (arrow.removed ? 34 : 0);
    const ax = colX(port(A, B)) + shift;
    const bx = colX(port(B, A)) + shift;
    const outGap = down ? A.row : A.row - 1;
    const inGap = down ? B.row - 1 : B.row;
    const lane = laneOf(arrow);
    if (lane !== undefined) {
      const t1 = track(outGap, `${B.id} lane`);
      const t2 = track(inGap, `${B.id} in`);
      return { arrow, points: [[ax, aY], [ax, t1], [laneX(lane), t1], [laneX(lane), t2], [bx, t2], [bx, bY]] };
    }
    if (ax === bx) {
      // Its label needs a height of its own in the gap, clear of the lines crossing it.
      const slot = arrow.label ? track(outGap, `${A.id} ${B.id} label`) : undefined;
      return { arrow, points: [[ax, aY], [bx, bY]], ...(slot === undefined ? {} : { slot }) };
    }
    const ty = track(colFree(port(B, A), A.row, B.row) ? outGap : inGap, `${B.id} in`);
    return { arrow, points: [[ax, aY], [ax, ty], [bx, ty], [bx, bY]] };
  };
  // Once to learn how many tracks each gap holds, then for real.
  g.arrows.forEach(route);
  for (const [row, keys] of tracks) if (keys.length > 1) tall.set(row, Math.max(GAP_Y, (keys.length + 1) * TRACK));
  const lines = g.arrows.map(route);
  const under = tracks.has(rows - 1);
  const size = { width: right + MARGIN + (lanes.has(cols) ? LANE : 0), height: rowY(rows - 1) + BOX_H + MARGIN + (under ? gapY(rows - 1) - 8 : 0) };
  placeLabels(lines, g.boxes.map((b) => [x(b), y(b), x(b) + w(b), y(b) + BOX_H]), size);
  return { ...size, x, y, w, lines };
}

type Rect = [x0: number, y0: number, x1: number, y1: number];
const meets = (a: Rect, b: Rect) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** The space a label takes: its text is centred on `at[0]` and sits on `at[1]`. */
export const labelRect = (text: string, at: Point): Rect => [at[0] - (text.length * 6.6) / 2 - 3, at[1] - 11, at[0] + (text.length * 6.6) / 2 + 3, at[1] + 3];

/** Puts each label beside its own line, at the first place that touches no box, line or other label, or the one that touches least. */
function placeLabels(lines: Line[], boxes: Rect[], size: { width: number; height: number }): void {
  const segments = lines.flatMap((l) => l.points.slice(1).map((q, i): Rect => {
    const p = l.points[i];
    return [Math.min(p[0], q[0]) - 1, Math.min(p[1], q[1]) - 1, Math.max(p[0], q[0]) + 1, Math.max(p[1], q[1]) + 1];
  }));
  const placed: Rect[] = [];
  for (const l of lines) {
    const text = l.arrow.label;
    if (!text) continue;
    const half = (text.length * 6.6) / 2 + 8;
    const spots: Point[] = [];
    for (const flat of [true, false])
      for (let i = 1; i < l.points.length; i++) {
        const [p, q] = [l.points[i - 1], l.points[i]];
        if ((p[1] === q[1]) !== flat) continue;
        for (const part of [0.5, 0.35, 0.65, 0.2, 0.8]) {
          const [mx, my] = [p[0] + (q[0] - p[0]) * part, p[1] + (q[1] - p[1]) * part];
          if (flat) spots.push(...((l.below ? [[mx, my + 14], [mx, my - 5]] : [[mx, my - 5], [mx, my + 14]]) as Point[]));
          else spots.push([mx + half, (l.slot ?? my) + 4], [mx - half, (l.slot ?? my) + 4]);
        }
      }
    const cost = (at: Point) => {
      const r = labelRect(text, at);
      const outside = r[0] < 0 || r[1] < 0 || r[2] > size.width || r[3] > size.height;
      return (outside ? 20 : 0) + 10 * boxes.filter((b) => meets(r, b)).length + 5 * placed.filter((b) => meets(r, b)).length + segments.filter((b) => meets(r, b)).length;
    };
    const best = spots.reduce((a, b) => (cost(b) < cost(a) ? b : a));
    l.label = best;
    placed.push(labelRect(text, best));
  }
}

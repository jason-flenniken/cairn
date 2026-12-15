import { createHash } from 'node:crypto';
import { sections } from './sections.ts';
import { BOX_H, LABEL_CHARS, layout, room, wrapLabel, type Box, type Graph, type Mark, type Visual } from './visual.ts';
import type { Built, Outcome } from './visual-built.ts';

/**
 * Draws a checked visual brief as one page with no outside files. Every drawing and every word is in the HTML, because
 * some viewers block scripts; the script only adds pressing a box, taking notes and switching between options.
 * All text comes from prd.md, tickets or an agent, so all of it is escaped, and the page allows no script but its own.
 */

/** One thing on the page that feedback can name by its number. */
export interface Item {
  n: number;
  where: string;
  title: string;
  covers: string[];
  /** Something the plan set out to do: after the build, it is judged (visual-built.ts). */
  expect?: true;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
/** Escaped text with the two marks PRDs use inline: bold and code. */
export const inline = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
export const plain = (s: string) => s.replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();

/** A section as entries: each list item with the lines under it, and each paragraph outside a list. Nothing but comments is left out. */
export function entries(body = ''): string[] {
  const out: string[] = [];
  let fresh = true;
  for (const line of body.replace(/<!--[\s\S]*?-->/g, '').split('\n')) {
    const text = line.trim().replace(/^(?:[-*]|#{3,6})\s+/, '');
    if (!text) fresh = true;
    else {
      const starts = /^(?:[-*]|#{3,6})\s/.test(line) || (fresh && !/^\s/.test(line));
      if (starts || !out.length) out.push(text);
      else out[out.length - 1] += ` ${text}`;
      fresh = /^#{3,6}\s/.test(line);
    }
  }
  return out;
}

/** The requirements section cut at each requirement's own line, with everything up to the next one. `before` is what comes ahead of the first. */
export function requirementParts(body: string): { before: string; parts: { id: string; text: string }[] } {
  const cut = body.split(/^(?=[-*]\s+\*\*FR-\d+\b)/m);
  const before = /^[-*]\s+\*\*FR-\d/.test(cut[0]) ? '' : cut.shift()!;
  return { before: before.replace(/<!--[\s\S]*?-->/g, '').trim(), parts: cut.map((x) => ({ id: x.match(/FR-\d+/)![0], text: x.replace(/^[-*]\s+\*\*(FR-\d+)\*\*:?\s*/, '').replace(/^[-*]\s+/, '') })) };
}

const MARK_LABEL: Record<Mark, string> = { new: 'New', changed: 'Changed' };
const OUTCOME_LABEL = { built: 'Built as planned', changed: 'Built differently', missing: 'Not built' } as const;
/** For what the plan takes away, "not built" would read backwards. */
const GONE_LABEL = { built: 'Removed as planned', changed: 'Removed differently', missing: 'Still there' } as const;
const REMOVED = 'Removed: ';
const outcomeLabel = (o: Outcome, title: string): string => (title.startsWith(REMOVED) ? GONE_LABEL : OUTCOME_LABEL)[o.as];
/** What happened to an item, in a sentence. */
const outcomeText = (o: Outcome, title: string): string => [`${outcomeLabel(o, title)}${o.now ? `: ${o.now}` : ''}`, o.why ?? ''].filter(Boolean).map((x) => x.replace(/[.!?]?$/, '.')).join(' ');

/** The page after the build. `calls` and `notDone` come from what cairn recorded, never from the agent. */
export interface AsBuilt {
  built: Built;
  approvedAt?: string;
  at: string;
  calls: string[];
  notDone: string[];
  /** Requirements approved after this page was: it never showed them. */
  added: string[];
  /** prd.md has changed since the approval: which of its texts this page shows. */
  edited?: 'approved' | 'current';
}
export const KIND_INTRO = { flow: 'Follow the arrows from the top.', states: 'Each box is a state, each arrow a way to move between them.', system: 'The parts involved, and what talks to what.' } as const;

const STYLE = `
:root{--ground:#eef1f2;--sheet:#fbfcfc;--ink:#18262d;--soft:#56676f;--line:#c9d2d5;--new:#0b6e6e;--new-bg:#d3ebe8;--chg:#96590a;--chg-bg:#f8e8cb;--gone:#b3362c;--on:#fbfcfc;
--font:"Avenir Next","Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;--mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--ground:#10191d;--sheet:#18242a;--ink:#e4ecee;--soft:#9bacb3;--line:#35464e;--new:#6fd0c6;--new-bg:#153e3e;--chg:#ebb765;--chg-bg:#43321a;--gone:#f08a7e;--on:#10191d}}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--ground);color:var(--ink);font:16px/1.5 var(--font);overflow-wrap:break-word}
button,textarea{font:inherit;color:inherit}:focus-visible{outline:3px solid var(--new);outline-offset:2px}
code{font:.9em var(--mono)}
.wrap{max-width:940px;margin:0 auto;padding:36px 24px 96px}
.js .wrap{max-width:1300px;display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:40px;align-items:start}
main{display:grid;grid-template-columns:minmax(0,1fr);gap:48px;min-width:0}
h1{font-size:36px;line-height:1.14;letter-spacing:-.02em;margin:0 0 12px;text-wrap:balance}
h2{font-size:23px;line-height:1.2;letter-spacing:-.01em;margin:0 0 4px;text-wrap:balance}h3{font-size:16px;margin:0}
p{margin:0;max-width:68ch}.lead{font-size:19px;line-height:1.45}.sub{color:var(--soft);margin-bottom:16px}
.sheet{background:var(--sheet);border:1px solid var(--line);border-radius:6px}
.num{font:600 12px/1.5 var(--mono);color:var(--soft)}
.ba{display:grid;grid-template-columns:1fr 1fr}.ba>div{padding:12px 18px;border-top:1px solid var(--line)}
.ba>div:nth-child(-n+2){border-top:0;font-weight:700}.ba>div:nth-child(odd){color:var(--soft);border-right:1px solid var(--line)}
.js .press{cursor:pointer}.js .press:hover{text-decoration:underline;text-underline-offset:3px}.press.sel{font-weight:650}
figure{margin:0;padding:16px;overflow-x:auto}figure svg{display:block;height:auto;margin:auto}
svg text{font-family:var(--font);fill:var(--ink)}.js g.press{cursor:pointer}g.press:focus{outline:none}
.box{fill:var(--sheet);stroke:var(--soft);stroke-width:1.3}.new .box{fill:var(--new-bg);stroke:var(--new);stroke-width:2}
.changed .box{fill:var(--chg-bg);stroke:var(--chg);stroke-width:2;stroke-dasharray:7 3}
.js g.press:hover .box,g.press:focus-visible .box,g.press.sel .box{stroke:var(--ink);stroke-width:3;stroke-dasharray:none}
svg .t{font-size:14px;font-weight:650}svg .s{font-size:12px;fill:var(--soft)}svg .i{font:600 10px var(--mono);fill:var(--soft)}
.noted .i{fill:var(--gone)}.noted .num::after{content:" noted";color:var(--gone)}
.e{fill:none;stroke:var(--soft);stroke-width:1.5}.e.gone{stroke:var(--gone);stroke-dasharray:5 5;stroke-width:2}
.el{font-size:12px;stroke:var(--sheet);stroke-width:5;paint-order:stroke}.el.gone{fill:var(--gone);font-weight:650}
.key{display:flex;flex-wrap:wrap;gap:8px 20px;font-size:13px;color:var(--soft);margin-bottom:12px}.key span{display:inline-flex;align-items:center;gap:7px}
.key i{width:22px;height:14px;border-radius:3px;border:1.3px solid var(--soft);background:var(--sheet)}.key .kn{border:2px solid var(--new);background:var(--new-bg)}
.key .kc{border:2px dashed var(--chg);background:var(--chg-bg)}.key .kg{height:0;border:0;border-top:2px dashed var(--gone);border-radius:0}
details{border-top:1px solid var(--line)}details:first-child{border-top:0}summary{cursor:pointer;padding:11px 18px}
details p{padding:0 18px 10px;font-size:14.5px;max-width:78ch}details p.li{padding:0 18px 5px 32px;text-indent:-14px}details p.li::before{content:"\\2022";display:inline-block;width:14px;text-indent:0}details p.hd{padding-bottom:3px}details p.li+p.hd,details p.li+p:not(.li){padding-top:8px}details>:last-child{margin-bottom:8px}
.about{margin:0;padding:0 18px 14px;display:grid;gap:8px;font-size:14.5px}.about div{display:grid;grid-template-columns:28px 1fr;gap:8px}.about dt,.about dd{margin:0}
.opts,.dec{display:grid;gap:16px}.opts>section,.dec>div{padding:16px 18px;min-width:0}
.why{font-size:15px;margin-top:4px}.rec{font-size:13px;font-weight:650;color:var(--new)}
.opts section.on{border:2px solid var(--new)}
.go{background:var(--new);color:var(--on);border:0;border-radius:5px;padding:8px 14px;font-weight:650;cursor:pointer;justify-self:start}.go:disabled{opacity:.45;cursor:default}
.plainb{border:1px solid var(--line);background:none;border-radius:5px;padding:5px 12px;font-size:14px;cursor:pointer;justify-self:start}.plainb:hover{border-color:var(--ink)}.opts .plainb{margin-top:10px}
.chosen{margin:6px 0 12px;font-size:17px;line-height:1.4}.rej{margin:0;padding:0;list-style:none;display:grid;gap:7px;font-size:14.5px}
.rej li{display:grid;grid-template-columns:minmax(130px,220px) 1fr;gap:14px;border-top:1px solid var(--line);padding-top:7px}.rej s{text-decoration-color:var(--gone)}.rej span{color:var(--soft)}
.list{list-style:none;margin:0;padding:0}.list li{display:grid;grid-template-columns:28px 1fr;gap:8px;padding:11px 18px;border-top:1px solid var(--line)}.list li:first-child{border-top:0}.list.in-sheet{border-top:1px solid var(--line)}
.st{display:block;margin-top:5px;font-size:14px;font-weight:650;color:var(--new)}.st.changed{color:var(--chg)}.st.missing{color:var(--gone)}.st small{display:block;font-size:14px;font-weight:400;color:var(--soft)}.chosen+.st{margin:0 0 12px}
svg .w{font-size:10px;font-weight:650;fill:var(--new)}.was-changed .w{fill:var(--chg)}.was-missing .w{fill:var(--gone)}.was-missing .box{fill:none;stroke:var(--gone);stroke-dasharray:3 4}
.list small,.ba small{color:var(--soft);font-size:14px;display:block}pre{margin:0 18px 16px;overflow-x:auto;font:13px/1.5 var(--mono)}details details{margin:0 18px 14px;border:1px solid var(--line);border-radius:5px}.in{border-top:1px solid var(--line);margin:12px -18px -16px}
aside{position:sticky;top:24px;display:grid;gap:14px;max-height:calc(100vh - 48px);overflow:auto}.panel{padding:16px 18px;display:grid;gap:10px}
.panel h3{font-size:18px;line-height:1.25}.panel p,.kind{font-size:14px}.kind{color:var(--soft)}
textarea{width:100%;min-height:74px;background:var(--ground);border:1px solid var(--line);border-radius:5px;padding:8px 10px;font-size:16px;resize:vertical}
#notes{list-style:none;margin:0;padding:0;display:grid;gap:8px;font-size:14px}#notes li{border-top:1px solid var(--line);padding-top:8px;display:flex;justify-content:space-between;gap:8px;overflow-wrap:anywhere}
#notes button{border:0;background:none;color:var(--soft);cursor:pointer;font-size:13px;align-self:start}#out{font:12px/1.45 var(--mono);min-height:120px}
#close,#show{display:none}
@media (max-width:1000px){.js .wrap{grid-template-columns:minmax(0,1fr);max-width:940px}
aside{display:none;position:fixed;top:auto;left:0;right:0;bottom:0;max-height:62vh;padding:12px;background:var(--ground);border-top:1px solid var(--line)}aside.open{display:grid}
#close{display:block}.js #show{display:block;position:fixed;right:16px;bottom:16px}}
@media (max-width:560px){.wrap{padding:24px 14px 80px}h1{font-size:29px}.rej li{grid-template-columns:1fr;gap:2px}.ba>div{padding:10px 12px}}
@media print{aside,#show{display:none!important}}
`;

/** Adds to a page that is already complete. Only ever writes text, never HTML. */
const SCRIPT = `
(function(){
var d=document,$=function(i){return d.getElementById(i)},notes=[],cur=null,aside=$('side');
d.documentElement.classList.add('js');aside.hidden=false;$('show').hidden=false;
function all(q,f){Array.prototype.forEach.call(d.querySelectorAll(q),f)}
function where(el){return el.dataset.n+' '+el.dataset.title}
function mark(){all('.noted',function(x){x.classList.remove('noted')});notes.forEach(function(n){n.el.classList.add('noted')})}
function list(){
  var ul=$('notes');ul.textContent='';
  notes.forEach(function(n,i){var li=d.createElement('li'),s=d.createElement('span'),b=d.createElement('b'),x=d.createElement('button');
    b.textContent=where(n.el)+': ';s.appendChild(b);s.appendChild(d.createTextNode(n.text));x.textContent='Remove';x.setAttribute('aria-label','Remove note on '+n.el.dataset.title);
    x.onclick=function(){var gone=notes.splice(i,1)[0];if(gone.pick)choose(gone.el.dataset.group,null);list()};li.appendChild(s);li.appendChild(x);ul.appendChild(li)});
  $('none').hidden=notes.length>0;$('copy').disabled=!notes.length;$('copy').textContent='Copy for cairn';$('out').hidden=true;
  $('show').textContent=notes.length?'Notes ('+notes.length+')':'Notes';mark();
}
function open(el){
  all('.sel',function(x){x.classList.remove('sel')});el.classList.add('sel');cur=el;
  $('where').textContent=el.dataset.where+(el.dataset.mark?' \\u00b7 '+el.dataset.mark:'');$('what').textContent=where(el);
  $('detail').textContent=el.dataset.detail||'';$('covers').textContent=el.dataset.covers?'Covers '+el.dataset.covers:'';
  $('ask').hidden=false;$('hint').hidden=true;$('note').value='';aside.classList.add('open');
}
all('.press',function(el){
  el.setAttribute('role','button');el.setAttribute('tabindex','0');
  el.addEventListener('click',function(){open(el)});
  el.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();open(el);$('note').focus()}});
});
$('add').onclick=function(){var t=$('note').value.trim();if(!t||!cur){$('note').focus();return}notes.push({el:cur,text:t});$('note').value='';list()};
function choose(group,el){all('[data-option="'+group+'"]',function(o){
  var on=el?o===el:o.dataset.rec==='1',b=o.querySelector('.pick'),f=o.querySelector('.drawn');
  o.classList.toggle('on',on);b.setAttribute('aria-pressed',String(on));b.textContent=on?'Picked':'Pick this';if(f)f.hidden=!on})}
all('[data-option]',function(o){
  var b=d.createElement('button'),g=o.dataset.option,t=o.querySelector('.press');t.dataset.group=g;b.className='plainb pick';b.type='button';
  b.onclick=function(){notes=notes.filter(function(n){return!(n.pick&&n.el.dataset.group===g)});if(o.dataset.rec!=='1')notes.push({el:t,text:'build this option instead',pick:true});choose(g,o);list()};
  o.appendChild(b)});
var groups={};all('[data-option]',function(o){groups[o.dataset.option]=1});Object.keys(groups).forEach(function(g){choose(g,null)});
$('copy').onclick=function(){
  var text=d.body.dataset.reply+': notes from the visual brief\\n'+notes.map(function(n){var c=n.el.dataset.covers;return'- '+n.el.dataset.where+', '+where(n.el)+(c?' ('+c+')':'')+': '+n.text}).join('\\n');
  var out=$('out'),b=$('copy');out.value=text;out.hidden=false;
  function manual(){out.select();b.textContent='Select and copy below'}
  try{navigator.clipboard.writeText(text).then(function(){b.textContent='Copied'},manual)}catch(e){manual()}
};
$('close').onclick=function(){aside.classList.remove('open')};$('show').onclick=function(){aside.classList.add('open')};
})();
`;

const scriptHash = createHash('sha256').update(SCRIPT).digest('base64');

/** Text split at its code blocks, every second part the inside of one. A block that never closes is text. */
function splitCode(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const closes = (l: string) => /^[ \t]*```[ \t]*$/.test(l);
  const lastClose = lines.reduce((at, l, i) => (closes(l) ? i : at), -1);
  const parts: string[][] = [[]];
  lines.forEach((l, i) => {
    const inside = parts.length % 2 === 0;
    if (inside ? closes(l) : i < lastClose && /^[ \t]*```/.test(l)) parts.push([]);
    else parts[parts.length - 1].push(l);
  });
  return parts.map((p) => p.join('\n'));
}

/** Text as its paragraphs: a list item, a table row and a heading each start one, and a heading is one by itself. */
function paragraphs(text: string): string[] {
  const out: string[] = [];
  let open = false;
  for (const line of text.split('\n').map((l) => l.trim())) {
    const heading = /^#{1,6}\s/.test(line);
    if (line && open && !heading && !/^(?:(?:[-*]|\d+[.)])(?:\s|$)|\|)/.test(line)) out[out.length - 1] += `\n${line}`;
    else if (line) out.push(line);
    open = line !== '' && !heading;
  }
  return out;
}

/**
 * Markdown from a PRD or a ticket as folded text: headings, list items, table rows, paragraphs and code, each on its
 * own. A PRD's comments are the template's notes and are dropped; a ticket's are part of what is approved, so `comments`
 * shows them.
 */
export const block = (text: string, comments = false): string =>
  splitCode(comments ? text : text.replace(/<!--[\s\S]*?-->/g, ''))
    .map((x, i) =>
      i % 2
        ? `<pre>${esc(x.trimEnd())}</pre>`
        : paragraphs(x)
            .map((y) => {
              if (/^#{1,6}\s/.test(y)) return `<p class="hd"><b>${inline(y.replace(/^#{1,6}\s+/, ''))}</b></p>`;
              const one = inline(y.replace(/^[-*]\s+/, '').replace(/\s+/g, ' '));
              return /^[-*]\s/.test(y) ? `<p class="li">${one}</p>` : `<p>${one}</p>`;
            }).join(''),
    )
    .join('');

/** The parts a page is put together from. Everything given a number is in `items`, numbered across the page. */
export interface Parts {
  items: Item[];
  /** Gives the next number, and the attributes the script reads. */
  item: (where: string, title: string, covers?: string[], detail?: string, mark?: Mark, expect?: boolean) => { n: number; attrs: string };
  /** After the build: what happened to the item with this number, as a line under it. Empty before it. */
  outcome: (n: number) => string;
  /** `about` false leaves out the list of what each box does, for a drawing the page explains elsewhere. */
  drawing: (g: Graph, title: string, about?: boolean, expect?: boolean) => string;
  key: (g: Graph) => string;
  part: (title: string, sub: string, body: string) => string;
  listed: (title: string, sub: string, entries: { title: string; rest?: string }[]) => string;
}

export function pageParts(by?: Map<number, Outcome>): Parts {
  const items: Item[] = [];
  let drawn = 0;
  const item = (where: string, title: string, covers: string[] = [], detail = '', mark?: Mark, expect = false): { n: number; attrs: string } => {
    const n = items.length + 1;
    items.push({ n, where, title, covers, ...(expect ? { expect: true as const } : {}) });
    const was = by?.get(n);
    if (was) detail = [outcomeText(was, title), detail].filter(Boolean).join(' ');
    const data: Record<string, string> = { n: String(n), where, title, covers: covers.join(', '), detail, mark: mark ? MARK_LABEL[mark] : '' };
    return { n, attrs: Object.entries(data).filter(([, x]) => x).map(([k, x]) => `data-${k}="${esc(x)}"`).join(' ') };
  };

  const outcome = (n: number) => {
    const o = by?.get(n);
    return o ? `<span class="st ${o.as}">${outcomeLabel(o, items[n - 1].title)}${o.now ? `: ${esc(o.now)}` : ''}${o.why ? `<small>${esc(o.why)}</small>` : ''}</span>` : '';
  };

  const drawing = (g: Graph, title: string, explain = true, expect = true): string => {
    const id = `d${++drawn}`;
    const at = layout(g);
    const marker = (name: string, color: string) => `<marker id="${id}-${name}" viewBox="0 0 8 8" refX="7.5" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="var(--${color})"/></marker>`;
    const lines = at.lines.map((l) => `<path class="e${l.arrow.removed ? ' gone' : ''}" marker-end="url(#${id}-${l.arrow.removed ? 'gone' : 'a'})" d="M${l.points.map((p) => p.join(' ')).join('L')}"/>`).join('');
    const labels = at.lines.filter((l) => l.label).map((l) => `<text class="el${l.arrow.removed ? ' gone' : ''}" x="${l.label![0]}" y="${l.label![1]}" text-anchor="middle">${esc(l.arrow.label!)}</text>`).join('');
    const about: { n: number; box: Box }[] = [];
    const boxes = g.boxes.map((b) => {
      const it = item(title, b.label, b.covers, [b.note, b.detail].filter(Boolean).join('. '), b.mark, expect && (!!b.mark || b.covers.length > 0));
      // What was there already and still is needs no word about it.
      const told = by?.get(it.n);
      const was = told?.as === 'built' && !items[it.n - 1].expect ? undefined : told;
      const said = was ? { built: 'built', changed: 'built differently', missing: 'not built' }[was.as] : '';
      about.push({ n: it.n, box: b });
      const [x, y, w] = [at.x(b), at.y(b), at.w(b)];
      const shape = b.question
        ? `<polygon class="box" points="${x + 18},${y} ${x + w - 18},${y} ${x + w},${y + BOX_H / 2} ${x + w - 18},${y + BOX_H} ${x + 18},${y + BOX_H} ${x},${y + BOX_H / 2}"/>`
        : `<rect class="box" x="${x}" y="${y}" width="${w}" height="${BOX_H}" rx="5"/>`;
      const rows = wrapLabel(b.label, room(b, LABEL_CHARS)) ?? [b.label];
      const height = rows.length * 17 + (b.note ? 15 : 0);
      const top = y + (BOX_H - height) / 2 + 13;
      const text = rows.map((r, i) => `<text class="t" x="${x + w / 2}" y="${top + i * 17}" text-anchor="middle">${esc(r)}</text>`).join('');
      const note = b.note ? `<text class="s" x="${x + w / 2}" y="${top + rows.length * 17 - 1}" text-anchor="middle">${esc(b.note)}</text>` : '';
      return `<g class="press${b.mark ? ` ${b.mark}` : ''}${was ? ` was-${was.as}` : ''}" aria-label="${esc([`${it.n}`, b.label, b.note, b.mark ? MARK_LABEL[b.mark] : '', said].filter(Boolean).join(', '))}" ${it.attrs}>${shape}<text class="i" x="${x + (b.question ? 20 : 6)}" y="${y + 12}">${it.n}</text>${said ? `<text class="w" x="${x + w - (b.question ? 20 : 6)}" y="${y + 12}" text-anchor="end">${said}</text>` : ''}${text}${note}</g>`;
    }).join('');
    const said = explain ? about.filter(({ box }) => box.detail) : [];
    const list = said.length ? `<details><summary>What each box does</summary><dl class="about">${said.map(({ n, box }) => `<div><dt class="num">${n}</dt><dd><b>${esc(box.label)}.</b> ${esc(box.detail!)}</dd></div>`).join('')}</dl></details>` : '';
    // What the drawing takes away has no box, so it is named below it: after the build it is judged like the rest.
    const name = (id: string) => g.boxes.find((b) => b.id === id)?.label ?? id;
    const gone = g.arrows.filter((a) => a.removed).map((a) => {
      const it = item(title, `${REMOVED}${name(a.from)} to ${name(a.to)}${a.label ? `, ${a.label}` : ''}`, [], '', undefined, expect);
      return `<li><span class="num">${it.n}</span><span><span class="press" ${it.attrs}>${esc(items[it.n - 1].title)}</span>${outcome(it.n)}</span></li>`;
    });
    const goneList = gone.length ? `<ul class="list in-sheet">${gone.join('')}</ul>` : '';
    const width = Math.round(at.width);
    // Shrinks with the page down to a readable size, then scrolls sideways inside its own frame.
    return `<figure><svg viewBox="0 0 ${width} ${Math.round(at.height)}" style="width:100%;max-width:${width}px;min-width:${Math.round(Math.min(width, Math.max(300, width * 0.78)))}px" role="group" aria-label="${esc(title)}"><defs>${marker('a', 'soft')}${marker('gone', 'gone')}</defs>${lines}${labels}${boxes}</svg></figure>${goneList}${list}`;
  };
  const key = (g: Graph) => {
    const parts = [
      g.boxes.some((b) => b.mark === 'new') && '<span><i class="kn"></i>New</span>',
      g.boxes.some((b) => b.mark === 'changed') && '<span><i class="kc"></i>Changed</span>',
      g.arrows.some((a) => a.removed) && '<span><i class="kg"></i>Removed</span>',
    ].filter(Boolean);
    return parts.length && g.boxes.some((b) => !b.mark) ? `<div class="key">${parts.join('')}<span><i></i>Already there</span></div>` : parts.length ? `<div class="key">${parts.join('')}</div>` : '';
  };
  const part = (title: string, sub: string, body: string) => `<section><h2>${esc(title)}</h2><p class="sub">${esc(sub)}</p>${body}</section>`;
  const listed = (title: string, sub: string, entries: { title: string; rest?: string }[]) =>
    entries.length
      ? part(title, sub, `<ul class="sheet list">${entries
          .map((e) => {
            const it = item(title, plain(e.title), [], plain(e.rest ?? ''));
            return `<li><span class="num">${it.n}</span><span class="press" ${it.attrs}>${inline(e.title)}${e.rest ? `<small>${inline(e.rest)}</small>` : ''}</span></li>`;
          })
          .join('')}</ul>`)
      : '';
  return { items, item, outcome, drawing, key, part, listed };
}

/**
 * The page, and everything on it that has a number. Call only with a visual that `parseVisual` found no problems in.
 * With `after`, the same page says what was built of it: every number stays what it was when the user approved it.
 */
export function renderVisual(v: Visual, prdMd: string, after?: AsBuilt): { html: string; items: Item[] } {
  const { items, item, outcome, drawing, key, part, listed } = pageParts(after?.built.by);

  const changes = part('What changes', 'What is there today, and what it becomes.', `<div class="sheet ba"><div>Today</div><div>After this plan</div>${v.changes
    .map((c) => {
      const it = item('What changes', c.after, c.covers, `Today: ${c.before}`, undefined, true);
      return `<div>${esc(c.before)}</div><div><span class="press" ${it.attrs}><span class="num">${it.n}</span> ${esc(c.after)}</span>${outcome(it.n)}</div>`;
    })
    .join('')}</div>`);

  const asked = after ? 'Decided' : 'To decide';
  const open = v.open.map((o, i) => part(`${asked}: ${o.question}`, o.intro ?? (after ? 'Your approval settled it.' : 'The recommended option is what gets built unless you pick another.'), `<div class="opts">${o.options
    .map((x) => {
      const it = item(`${asked}: ${o.question}`, x.label, o.covers, x.why, undefined, x.recommended);
      // The recommended option is the one the approval accepted; after the build there is nothing left to pick.
      const pick = after ? '' : ` data-option="${i}"${x.recommended ? ' data-rec="1"' : ''}`;
      return `<section class="sheet"${pick}>${x.recommended ? `<span class="rec">${after ? 'Approved' : 'Recommended'}</span>` : ''}<h3 class="press" ${it.attrs}><span class="num">${it.n}</span> ${esc(x.label)}</h3><p class="why">${esc(x.why)}</p>${outcome(it.n)}${x.drawing ? `<div class="drawn">${drawing(x.drawing, x.label, true, false)}</div>` : ''}</section>`;
    })
    .join('')}</div>`)).join('');

  const drawings = v.drawings.map((g) => part(g.title, g.intro ?? KIND_INTRO[g.kind], `${key(g)}<div class="sheet">${drawing(g, g.title)}</div>`)).join('');

  const choices = v.choices.length
    ? part('The choices behind it', 'What was picked, and what lost.', `<div class="dec">${v.choices
        .map((c) => {
          const it = item('The choices behind it', c.question, c.covers, c.picked, undefined, true);
          const lost = c.lost.length ? `<ul class="rej">${c.lost.map((l) => `<li><s>${esc(l.option)}</s><span>${esc(l.because)}</span></li>`).join('')}</ul>` : '';
          return `<div class="sheet"><h3 class="press" ${it.attrs}><span class="num">${it.n}</span> ${esc(c.question)}</h3><p class="chosen">${esc(c.picked)}</p>${outcome(it.n)}${lost}</div>`;
        })
        .join('')}</div>`)
    : '';

  const sec = sections(prdMd);
  const assumed = listed('Assumed for you', 'Nobody asked you these. Say so if one is wrong.', entries(sec.get('assumptions')).map((b) => {
    const [q, ...a] = b.replace(/^Assumed:\s*/i, '').split(/\s*(?:->|→)\s*/);
    return { title: q, rest: a.join(' ') || undefined };
  }));
  const out = listed('Not in this plan', 'Left out on purpose.', entries(sec.get('non-goals')).map((title) => ({ title })));

  const reqBody = sec.get('requirements') ?? sec.get('functional requirements') ?? '';
  const { before, parts } = requirementParts(reqBody);
  const full = [
    ...(sec.get('approach') ? [`<details><summary>The approach</summary>${block(sec.get('approach')!)}</details>`] : []),
    ...(before ? [`<details${parts.length ? '' : ' open'}><summary>${parts.length ? 'About the requirements' : 'Requirements'}</summary>${block(before)}</details>`] : []),
    ...parts.map((r) => {
      const short = plain(r.text).split(/(?<=[.!?])\s|\s*Check:/)[0];
      return `<details><summary><span class="num">${esc(r.id)}</span> ${esc(short.length > 110 ? `${short.slice(0, 107)}...` : short)}</summary>${block(r.text)}</details>`;
    }),
  ].join('');

  // Numbered after everything the user approved, and shown first.
  const result = after
    ? [
        part('What was built', after.built.summary, (() => {
          const off = items.filter((i) => ['changed', 'missing'].includes(after.built.by.get(i.n)?.as ?? ''));
          return off.length
            ? `<ul class="sheet list">${off.map((i) => `<li><span class="num">${i.n}</span><span>${esc(i.title)}${outcome(i.n)}</span></li>`).join('')}</ul>`
            : '<p>Everything numbered below that this plan set out to do was built as planned.</p>';
        })()),
        listed('Not done', 'What cairn recorded as unfinished.', after.notDone.map((title) => ({ title }))),
        listed('Added after you approved this page', 'In the PRD now, and not drawn below.', after.added.map((title) => ({ title }))),
        listed('Calls made for you', 'Choices the run made alone, with why.', after.calls.map((title) => ({ title }))),
        `<p class="sub">${esc(`${after.approvedAt ? `Approved ${after.approvedAt}. ` : ''}Updated once after the build, ${after.at}. Below is the page you approved, with what became of each part.${after.edited === 'approved' ? ' prd.md was edited later: it has the current text.' : after.edited ? ' prd.md was edited later, and the text below is the edited one.' : ''}`)}</p>`,
      ]
    : [];

  const body = [...result, changes, open, drawings, choices, assumed, out, part('The full text', 'Word for word from the PRD, which stays the source of truth.', `<div class="sheet">${full}</div>`)];
  return { html: pageShell(v.title, v.outcome, body, after ? 'send back' : 'revise'), items };
}

/**
 * The whole file around a page's sections: styles, the notes panel, and a policy that allows only this script. `reply`
 * starts the message made from the notes: the word cairn reads it by.
 */
export function pageShell(title: string, lead: string, body: string[], reply: 'revise' | 'send back' = 'revise'): string {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash}'; base-uri 'none'; form-action 'none'`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="claude:search" content="A plan for software work drawn as one page: what changes, how it flows, the choices made and the full requirements. Every part has a number, so a reader can comment on it.">
<style>${STYLE}</style>
</head>
<body data-reply="${reply}">
<div class="wrap">
<main>
<header><h1>${esc(title)}</h1><p class="lead">${esc(lead)}</p></header>
${body.filter(Boolean).join('\n')}
<p class="sub">To give feedback, name the number: "12: this should also cover drafts".</p>
</main>
<aside id="side" hidden>
<div class="sheet panel" aria-live="polite"><button class="plainb" id="close" type="button">Close</button><p id="hint">Press any numbered line or box to see more about it or leave a note.</p>
<div id="ask" class="panel" style="padding:0" hidden><span class="kind" id="where"></span><h3 id="what"></h3><p id="detail"></p><span class="kind" id="covers"></span><label for="note" class="kind">What should change?</label><textarea id="note"></textarea><button class="go" id="add" type="button">Add note</button></div></div>
<div class="sheet panel"><h3>Your notes</h3><p id="none" class="kind">None yet. Copy them from here and paste them to cairn.</p><ul id="notes"></ul><button class="go" id="copy" type="button" disabled>Copy for cairn</button><textarea id="out" aria-label="Notes to paste to cairn" readonly hidden></textarea></div>
</aside>
</div>
<button class="go" id="show" type="button" hidden>Notes</button>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

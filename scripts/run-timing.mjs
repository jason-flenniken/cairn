#!/usr/bin/env node
// Where a cairn run's time went, from its state.json: time per stage, how many tasks ran at once, the share of task
// time spent in review and fixes, the wait between plan loaded and build start, and a replay of the build under
// cairn's current scheduling rules. With --session <main transcript .jsonl>, also what the builders waited on.
//
//   node scripts/run-timing.mjs <state.json>... [--cap 3] [--session <path.jsonl>] [--tasks]
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { scopesOverlap } = await import(join(here, '../plugins/cairn/cli/src/glob.ts'));

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
const cap = Number(flag('--cap') ?? 3);
const session = flag('--session');
const showTasks = args.includes('--tasks') && args.splice(args.indexOf('--tasks'), 1);
if (!args.length) { console.error('usage: node scripts/run-timing.mjs <state.json>... [--cap 3] [--session <transcript.jsonl>] [--tasks]'); process.exit(2); }

const P = (x) => Date.parse(x);
const min = (ms) => Math.round(ms / 60000);
const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, '0')}m` : `${Math.round(m)}m`);

/** Replay the build with each task's real duration, its blockers, the cap and cairn's phase rules. */
function replay(s, overlap, limit) {
  const tasks = s.phases.flatMap((p, i) => p.tasks.map((t) => ({ ...t, phase: i, d: t.doneAt && t.startedAt ? (P(t.doneAt) - P(t.startedAt)) / 60000 : 5 })));
  const done = new Set(), started = new Set(), run = [];
  let now = 0;
  const phaseDone = (i) => tasks.filter((t) => t.phase === i).every((t) => done.has(t.id));
  while (done.size < tasks.length) {
    const cur = s.phases.findIndex((_, i) => !phaseDone(i));
    const open = [cur];
    for (let i = cur + 1; i < s.phases.length && s.phases[i].overlap; i++) open.push(i);
    for (const t of tasks) {
      if (run.length >= limit) break;
      if (started.has(t.id) || !open.includes(t.phase) || (t.blockedBy ?? []).some((b) => !done.has(b))) continue;
      if (run.some((r) => overlap(r.t.scope ?? [], t.scope ?? []))) continue;
      run.push({ t, end: now + t.d });
      started.add(t.id);
    }
    if (!run.length) return NaN;
    run.sort((a, b) => a.end - b.end);
    const f = run.shift();
    now = f.end;
    done.add(f.t.id);
  }
  return Math.round(now);
}

function report(file) {
  const s = JSON.parse(readFileSync(file, 'utf8'));
  const sh = s.stageHistory ?? [];
  const stage = {};
  for (let i = 0; i < sh.length - 1; i++) stage[sh[i].stage] = (stage[sh[i].stage] ?? 0) + (P(sh[i + 1].at) - P(sh[i].at)) / 60000;
  const tasks = (s.phases ?? []).flatMap((p) => p.tasks).filter((t) => t.startedAt && t.doneAt);
  const taskMin = tasks.reduce((n, t) => n + (P(t.doneAt) - P(t.startedAt)) / 60000, 0);
  // Tasks running at once: a sweep over starts and ends.
  const ev = tasks.flatMap((t) => [[P(t.startedAt), 1], [P(t.doneAt), -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const at = {};
  let n = 0;
  for (let i = 0; i < ev.length - 1; i++) { n += ev[i][1]; at[n] = (at[n] ?? 0) + (ev[i + 1][0] - ev[i][0]) / 60000; }
  // Review and fix time: first report to merge, per task.
  const firstReport = new Map();
  for (const e of s.log ?? []) if (e.event === 'task report') for (const t of tasks) if (!firstReport.has(t.id) && (e.detail ?? '').startsWith(t.name)) firstReport.set(t.id, P(e.at));
  const reviewMin = tasks.reduce((m, t) => m + (firstReport.has(t.id) ? (P(t.doneAt) - firstReport.get(t.id)) / 60000 : 0), 0);
  const loaded = (s.log ?? []).find((e) => e.event === 'plan loaded');
  const locked = (s.log ?? []).find((e) => e.event === 'plan locked');
  const fixed = new Set((s.log ?? []).filter((e) => e.event === 'task fixing').map((e) => (e.detail ?? '').replace(/ \(attempt.*/, '')));
  const build = stage.execute ?? 0;
  const total = sh.length ? (P(sh[sh.length - 1].at) - P(sh[0].at)) / 60000 : 0;
  console.log(`\n${basename(dirname(file))}  (cairn ${s.cairnVersion ?? '?'}, ${s.level ?? '?'})`);
  console.log(`  total ${hm(total)}: ${['discover', 'prd', 'plan', 'execute', 'verify', 'review', 'ship'].map((k) => `${k === 'execute' ? 'build' : k === 'verify' ? 'check' : k} ${hm(stage[k] ?? 0)}`).join(', ')}`);
  if (!tasks.length) return;
  console.log(`  tasks ${tasks.length}, ${Math.round(taskMin)} task-minutes, ${(taskMin / (build || 1)).toFixed(2)} running on average; at once: ${Object.keys(at).sort().map((k) => `${k}→${Math.round(at[k])}m`).join(' ')}`);
  console.log(`  review and fixes ${Math.round(reviewMin)}m (${Math.round((100 * reviewMin) / (taskMin || 1))}% of task time), ${fixed.size} of ${tasks.length} tasks had a fix round`);
  const proofsLoaded = (s.log ?? []).find((e) => e.event === 'proofs loaded');
  const firstStart = (s.log ?? []).find((e) => e.event === 'task started');
  if (loaded && (locked || firstStart)) {
    const start = firstStart && (!locked || P(firstStart.at) < P(locked.at)) ? firstStart : locked;
    const at = (e) => (e ? `+${min(P(e.at) - P(loaded.at))}m` : 'never');
    console.log(`  plan loaded → first task start ${min(P(start.at) - P(loaded.at))}m (proofs loaded ${at(proofsLoaded)}, locked ${at(locked)})`);
  }
  // Each proof run, by stage: how many proofs it ran. A run in Check or Ship that names most of the set is a full rerun.
  const runs = [];
  let st = '';
  for (const e of s.log ?? []) {
    if (e.event === 'advanced') st = e.detail ?? st;
    if (e.event === 'proofs ran') runs.push(`${st === 'execute' ? 'build' : st === 'verify' ? 'check' : st}:${(e.detail ?? '').split(', ').length}`);
  }
  if (runs.length) console.log(`  proof runs (stage:proofs): ${runs.join(' ')}`);
  console.log(`  replay with today's rules: cap ${cap} → ${replay(s, scopesOverlap, cap)}m, cap ${cap + 2} → ${replay(s, scopesOverlap, cap + 2)}m, no scope check → ${replay(s, () => false, cap)}m (actual build ${Math.round(build)}m)`);
  if (showTasks) for (const t of tasks) console.log(`    ${t.id.padEnd(28)} ${min(P(t.doneAt) - P(t.startedAt))}m${fixed.has(t.name) ? '  fix round' : ''}`);
}

/** What the builders spent time on, from the subagent transcripts beside a main session transcript. */
function builders(mainTranscript) {
  const dir = join(mainTranscript.replace(/\.jsonl$/, ''), 'subagents');
  if (!existsSync(dir)) return console.log(`\nNo subagent transcripts at ${dir}`);
  const kinds = [['stack start', /plat dev(?! --drop)|supabase start|docker compose up/], ['waiting on a background run', /\bsleep \d|\buntil /], ['simulator and browser runs', /maestro|playwright/], ['tests, lint, typecheck', /\b(npm|pnpm|yarn|bun) (run )?(test|lint|typecheck)|vitest|jest|node --test/]];
  const tot = new Map(kinds.map(([k]) => [k, [0, 0]]));
  // What a wait was for: the wait command's own text, else the last command the builder put in the background.
  const waitKinds = [['a proof run', /cairn(\.mjs)? prove|proofs?\//], ['simulator or browser', /maestro|playwright|simctl/], ['tests, lint, typecheck', /\b(npm|pnpm|yarn|bun) (run )?(test|lint|typecheck)|vitest|jest|node --test|tsc\b/], ['stack or server', /plat dev|supabase|docker|npm run (web|dev|start)|expo|curl|localhost|lsof/]];
  const waitOf = (cmd, bg) => (waitKinds.find(([, re]) => re.test(cmd)) ?? waitKinds.find(([, re]) => re.test(bg)) ?? ['other'])[0];
  const waits = new Map();
  const firstEdit = [];
  let count = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) {
    let meta = {};
    try { meta = JSON.parse(readFileSync(join(dir, f.replace(/\.jsonl$/, '.meta.json')), 'utf8')); } catch {}
    if (!/implementer$/.test(meta.agentType ?? '')) continue;
    count++;
    const uses = new Map();
    let t0, edit, bg = '';
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      const c = r.message?.content;
      if (!r.timestamp || !Array.isArray(c)) continue;
      const ts = P(r.timestamp);
      t0 ??= ts;
      for (const b of c) {
        // A first write: Edit or Write, or a Bash heredoc or tee into a file (some builders write that way).
        if (b.type === 'tool_use' && (b.name === 'Edit' || b.name === 'Write' || (b.name === 'Bash' && /\bcat\s*>{1,2}\s*[\w./$-]+\.\w+|\btee\s+(-a\s+)?[\w./$-]+\.\w+|apply_patch/.test(b.input?.command ?? '')))) edit ??= ts - t0;
        if (b.type === 'tool_use' && b.name === 'Bash') {
          uses.set(b.id, [ts, b.input?.command ?? '', bg]);
          if (b.input?.run_in_background) bg = b.input.command ?? '';
        }
        if (b.type === 'tool_result' && uses.has(b.tool_use_id)) {
          const [st, cmd, bgThen] = uses.get(b.tool_use_id);
          const k = kinds.find(([, re]) => re.test(cmd));
          if (k) { const v = tot.get(k[0]); v[0]++; v[1] += ts - st; }
          if (k?.[0] === 'waiting on a background run') {
            const w = waitOf(cmd, bgThen);
            const v = waits.get(w) ?? waits.set(w, { calls: 0, ms: 0, who: new Set() }).get(w);
            v.calls++; v.ms += ts - st; v.who.add(f);
          }
        }
      }
    }
    if (edit !== undefined) firstEdit.push(edit);
  }
  console.log(`\nBuilders (${count} runs), time inside commands:`);
  for (const [k, [calls, ms]] of tot) console.log(`  ${k.padEnd(30)} ${String(calls).padStart(4)} calls  ${hm(ms / 60000)}`);
  if (waits.size) {
    console.log('  waits, by what was being waited on:');
    for (const [k, v] of [...waits].sort((a, b) => b[1].ms - a[1].ms)) console.log(`    ${k.padEnd(28)} ${String(v.calls).padStart(4)} calls  ${hm(v.ms / 60000).padStart(4)}  ${v.who.size} builders`);
  }
  firstEdit.sort((a, b) => a - b);
  if (firstEdit.length) console.log(`  start → first edit: median ${Math.round(firstEdit[firstEdit.length >> 1] / 1000)}s over ${firstEdit.length} builders`);
}

for (const f of args) report(f);
if (session) builders(session);

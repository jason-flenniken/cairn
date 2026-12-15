#!/usr/bin/env node
// How good the pane's "PR in roughly …" is: replays a repository's finished plans, each judged only by the plans
// finished before it, and compares the range shown with what really happened. Prints the old pane's figure beside it.
//
//   cairn status --all --json --full | node scripts/estimate-replay.mjs [--plans]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { finishedPlans, historyOf, planRange, quantile, rangeText } = await import(join(dirname(fileURLToPath(import.meta.url)), '../plugins/cairn/hooks/mod/estimate.ts'));
const showPlans = process.argv.includes('--plans');
const M = 60_000;
const T = (x) => Date.parse(x);
const iso = (ms) => new Date(ms).toISOString();
const med = (xs) => quantile([...xs].sort((a, b) => a - b), 0.5);

/** What the pane said before 0.49: overdue tasks count as zero, the total is split over the lanes, the build only. */
function before(tasks, now) {
  const took = {};
  for (const t of tasks) if (T(t.doneAt) <= now) (took[t.complexity] ??= []).push(T(t.doneAt) - T(t.startedAt));
  const guess = (t) => (took[t.complexity] ? med(took[t.complexity]) : { simple: 5, standard: 12, complex: 25 }[t.complexity] * M);
  const done = new Set(tasks.filter((t) => T(t.doneAt) <= now).map((t) => t.id));
  let left = 0, lanes = 0;
  for (const t of tasks) {
    if (done.has(t.id)) continue;
    const runs = T(t.startedAt) <= now;
    if (runs || (t.blockedBy ?? []).every((b) => done.has(b))) lanes++;
    left += runs ? Math.max(0, guess(t) - (now - T(t.startedAt))) : guess(t);
  }
  return left / Math.min(3, Math.max(1, lanes));
}

/** The plan's state as it stood at `now`. */
function asOf(s, now) {
  const stageHistory = s.stageHistory.filter((h) => T(h.at) <= now);
  return {
    ...s, pullRequest: undefined, paused: null, stageHistory, stage: stageHistory.at(-1)?.stage,
    log: s.log.filter((e) => T(e.at) <= now),
    phases: s.phases.map((p) => ({ ...p, tasks: p.tasks.map((t) => (T(t.doneAt) <= now ? t : { ...t, doneAt: undefined, status: T(t.startedAt) <= now ? 'in_progress' : 'pending', startedAt: T(t.startedAt) <= now ? t.startedAt : undefined })) })),
  };
}

const states = JSON.parse(readFileSync(0, 'utf8')).plans.map((r) => r.state).sort((a, b) => T(a.created) - T(b.created));
const scored = { Build: [], 'Check on': [] };
for (const s of states) {
  const own = finishedPlans([s])[0];
  if (!own) continue;
  const history = historyOf(finishedPlans(states.filter((x) => T(x.created) < T(s.created))), s.level);
  if (!history) continue;
  const at = (name) => T(s.stageHistory.find((h) => h.stage === name)?.at);
  const end = at('learn') || at('closed');
  const tasks = s.phases.flatMap((p) => p.tasks);
  const shown = [];
  for (let t = at('execute') + 2 * M; t < end - 2 * M; t += 5 * M) {
    if (own.clock(t) === own.clock(t - 5 * M)) continue; // nobody was working
    const r = planRange(asOf(s, t), history, t);
    if (!r) continue;
    const real = own.end - own.clock(t); // idle time cut, as the history has it
    if (real <= 0) continue;
    const row = { ...r, real, old: before(tasks, t) };
    (t < at('verify') ? scored.Build : scored['Check on']).push(row);
    shown.push(row);
  }
  if (showPlans && shown.length) console.log(`${s.slug.slice(0, 36).padEnd(38)}${[0, 0.5, 0.9].map((f) => shown[Math.floor(f * (shown.length - 1))]).map((x) => `${Math.round(x.real / M)}m real: ${rangeText(x)} (was ${Math.round(x.old / M)}m)`).join(' | ')}`);
}
for (const [name, xs] of Object.entries(scored)) {
  if (!xs.length) continue;
  const pct = (f) => `${Math.round((100 * xs.filter(f).length) / xs.length)}%`;
  const mid = (x) => Math.sqrt(x.low * x.high);
  console.log(`\n${name}: ${xs.length} samples`);
  console.log(`  range holds the real time ${pct((x) => x.real >= x.low && x.real <= x.high)}; high is ${med(xs.map((x) => x.high / x.low)).toFixed(1)}x low; real time above the range ${pct((x) => x.real > x.high)}, below ${pct((x) => x.real < x.low)}`);
  console.log(`  middle of the range: typically ${med(xs.map((x) => mid(x) / x.real)).toFixed(2)} of the real time, off by more than 2x ${pct((x) => mid(x) > 2 * x.real || mid(x) < x.real / 2)}`);
  console.log(`  before: typically ${med(xs.map((x) => x.old / x.real)).toFixed(2)}, off by more than 2x ${pct((x) => x.old > 2 * x.real || x.old < x.real / 2)}`);
  console.log(`  said under 5m with over 15m to go: before ${xs.filter((x) => x.old < 5 * M && x.real > 15 * M).length}, now ${xs.filter((x) => x.high < 5 * M && x.real > 15 * M).length}`);
}

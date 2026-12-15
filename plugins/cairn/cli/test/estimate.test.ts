import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finishedPlans, historyOf, planRange, rangeText, usualText, usualTime, type EstPlan, type PlanHistory } from '../../hooks/mod/estimate.ts';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const T0 = Date.parse('2026-11-01T09:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

/** A finished plan: tasks one after another of the given minutes, then Check 20m, Review 15m, Ship 5m. */
function finished(day: number, minutes: number[], idleAfter = 0): EstPlan {
  const start = T0 + day * DAY;
  let at = start;
  const tasks = minutes.map((m, i) => {
    const startedAt = iso(at);
    at += m * MIN;
    const doneAt = iso(at);
    if (i === 0) at += idleAfter * MIN;
    return { id: `t${i}`, name: `T${i}`, status: 'done', complexity: 'complex', startedAt, doneAt, blockedBy: i === 0 ? [] : [`t${i - 1}`] };
  });
  const stage = (name: string, plus: number) => ({ stage: name, at: iso((at += plus * MIN)) });
  return {
    slug: `p${day}`, track: 'feature', level: 'standard', stage: 'closed', created: iso(start - MIN), paused: null,
    stageHistory: [{ stage: 'execute', at: iso(start) }, stage('verify', 0), stage('review', 20), stage('ship', 15), stage('learn', 5), stage('closed', 1)],
    log: [], phases: [{ tasks }],
  };
}

const PAST = Array.from({ length: 12 }, (_, i) => finished(i, [10, 15, 20, 25, 30]));
const HISTORY = historyOf(finishedPlans(PAST), 'standard') as PlanHistory;
const NOW = Date.parse('2026-12-15T12:28:14.000Z');
const ago = (m: number) => iso(NOW - m * MIN);

const building = (tasks: Record<string, unknown>[], over: Partial<EstPlan> = {}): EstPlan => ({
  track: 'feature', level: 'standard', stage: 'execute', paused: null,
  stageHistory: [{ stage: 'execute', at: ago(26) }], log: [{ at: ago(0.5), event: 'x' }], phases: [{ tasks }], ...over,
});
const complex = (id: string, over: Record<string, unknown>) => ({ id, name: id, complexity: 'complex', blockedBy: [], ...over });

// The plan as it stood when the pane said "~2m left", and a minute later when a task merged and it said "~5m left".
const SHOT = [
  complex('try-routes', { status: 'in_progress', startedAt: ago(25.7) }),
  complex('insight-pick', { status: 'in_progress', startedAt: ago(25.4) }),
  complex('today-data', { status: 'done', startedAt: ago(25), doneAt: ago(10.4) }),
  complex('streak-gap', { status: 'done', startedAt: ago(10.4), doneAt: ago(4.5) }),
  complex('app-state', { status: 'in_progress', startedAt: ago(4.5) }),
];

test('the moment the pane said "~2m left": the range covers the rest of the build, Check, Review and Ship', () => {
  const r = planRange(building(SHOT), HISTORY, NOW)!;
  // The later stages alone usually take 40m.
  assert.ok(r.low >= 40 * MIN, `low ${r.low / MIN}m`);
  assert.ok(r.high >= r.low);
  const merged = SHOT.map((t) => (t.id === 'insight-pick' ? { ...t, status: 'done', doneAt: iso(NOW) } : t));
  const after = planRange(building(merged), HISTORY, NOW + MIN)!;
  assert.ok(after.low <= r.low && after.high <= r.high, 'a task that merges never puts the time up');
});

test('a task far past the usual time still has time left', () => {
  const late = planRange(building([complex('a', { status: 'in_progress', startedAt: ago(70) })]), HISTORY, NOW)!;
  const gone = planRange(building([complex('a', { status: 'done', startedAt: ago(70), doneAt: ago(0) })]), HISTORY, NOW)!;
  assert.ok(late.low > gone.low && late.high > gone.high);
});

test('tasks that wait on each other add up; tasks that do not run side by side, up to the limit', () => {
  const pending = (id: string, blockedBy: string[] = []) => complex(id, { status: 'pending', blockedBy });
  const chain = planRange(building([pending('a'), pending('b', ['a']), pending('c', ['b'])]), HISTORY, NOW)!;
  const side = planRange(building([pending('a'), pending('b'), pending('c')]), HISTORY, NOW)!;
  const one = planRange(building([pending('a'), pending('b'), pending('c')]), HISTORY, NOW, 1)!;
  assert.ok(chain.high > side.high);
  assert.equal(one.high, chain.high);
});

test('after Build the range is of the stages left, and an overdue stage is not zero', () => {
  const at = (stage: string, m: number) => planRange(building([], { stage, stageHistory: [{ stage, at: ago(m) }] }), HISTORY, NOW)!;
  assert.ok(at('verify', 1).high > at('review', 1).high);
  assert.ok(at('review', 1).high > at('ship', 1).high);
  assert.ok(at('review', 60).low >= 5 * MIN);
});

test('no range when there is nothing honest to say', () => {
  const plan = building(SHOT);
  assert.equal(historyOf(finishedPlans(PAST.slice(0, 4))), undefined, 'too few finished plans');
  assert.equal(planRange(plan, undefined, NOW), undefined);
  assert.equal(planRange({ ...plan, paused: { at: ago(1) } }, HISTORY, NOW), undefined, 'paused');
  assert.equal(planRange({ ...plan, pullRequest: { url: 'x' } }, HISTORY, NOW), undefined, 'the pull request is open');
  assert.equal(planRange({ ...plan, stage: 'plan' }, HISTORY, NOW), undefined, 'before Build');
  assert.equal(planRange({ ...plan, track: 'fix' }, HISTORY, NOW), undefined, 'a fix');
});

test('a plan left overnight does not drift further from its pull request', () => {
  const quiet = building(SHOT, { log: [{ at: ago(0.5), event: 'x' }] });
  const evening = planRange(quiet, HISTORY, NOW + 2 * 60 * MIN)!;
  const morning = planRange(quiet, HISTORY, NOW + 12 * 60 * MIN)!;
  assert.deepEqual(morning, evening);
});

test('an overnight stop inside a finished plan is not work', () => {
  const slept = Array.from({ length: 12 }, (_, i) => finished(i * 2, [10, 15, 20, 25, 30], 600));
  const h = historyOf(finishedPlans(slept))!;
  assert.deepEqual(h.tasks.complex, HISTORY.tasks.complex);
});

test('usual time is the middle half of past tasks of that size; none with too few', () => {
  assert.equal(usualText(usualTime(HISTORY, 'complex')!), '15–25m');
  assert.equal(usualTime(HISTORY, 'simple'), undefined);
  assert.equal(usualTime(undefined, 'complex'), undefined);
});

test('a range reads in steps the estimate can carry', () => {
  const text = (low: number, high: number) => rangeText({ low: low * MIN, high: high * MIN });
  assert.equal(text(11, 24), '10–25m');
  assert.equal(text(44, 104), '45m–1h45m');
  assert.equal(text(58, 121), '1–2h');
  assert.equal(text(1, 2), '5m');
  assert.equal(text(66, 190), '1h–3h15m');
});

test('a task set aside, and what waits behind it, add nothing: the plan ships without them', () => {
  const alone = [complex('a', { status: 'in_progress', startedAt: ago(5) })];
  const aside = [...alone, complex('b', { status: 'in_progress', substep: 'blocked', startedAt: ago(25) }), complex('c', { status: 'pending', blockedBy: ['b'] }), complex('d', { status: 'pending', blockedBy: ['c'] })];
  assert.deepEqual(planRange(building(aside), HISTORY, NOW), planRange(building(alone), HISTORY, NOW));
});

test('a stage entered again counts from the last time', () => {
  const at = (stageHistory: { stage: string; at: string }[]) => planRange(building([], { stage: 'verify', stageHistory, log: [{ at: ago(60), event: 'x' }, { at: ago(1), event: 'x' }] }), HISTORY, NOW);
  assert.deepEqual(at([{ stage: 'verify', at: ago(60) }, { stage: 'execute', at: ago(30) }, { stage: 'verify', at: ago(2) }]), at([{ stage: 'verify', at: ago(2) }]));
});

test('a later phase starts once the one before it is done, unless it may overlap', () => {
  const phases = (overlap: boolean) => [{ tasks: [complex('a', { status: 'pending' })] }, { overlap, tasks: [complex('b', { status: 'pending' })] }];
  const one = planRange(building([], { phases: phases(false) }), HISTORY, NOW)!;
  const side = planRange(building([], { phases: phases(true) }), HISTORY, NOW)!;
  assert.ok(one.low > side.low);
});

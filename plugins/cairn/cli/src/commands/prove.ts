import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { filesHash, isDue, mergeProofs, parseProofs, prdIds, proofsActive, proofsRequired, replacementOf, tasksFor } from '../endproofs.ts';
import { git, gitOk, topLevel } from '../git.ts';
import { planRelOf, type Ctx } from '../locate.ts';
import { allTasks, findTask } from '../ready.ts';
import { loadState, log } from '../state.ts';
import type { EndProof, ProofRun, State } from '../types.ts';
import { CliError, hashText, now, readText, Refusal, withLock } from '../util.ts';
import { childEnv, gate, mutate, planCtx, planFile, runSuite, type Opts, type PlanCtx, type Result } from '../shared.ts';
import { freePort, runSetup, startServer, stopServer } from '../proofenv.ts';
import { changesSince } from './merge.ts';
import { workDir } from './brief.ts';

const USAGE = 'usage: cairn prove [<id>...] [--task <id>] [--here] [--unproven] [--failed] | prove load | prove list [--json] | prove judge <id> pass|fail [--note "…"] | prove add <id> --covers FR-01[,FR-02] --run "<cmd>" --files a[,b] [--shots x,y --look "…"] [--corrects <wrong-id>] [--note "why"] | prove retire <id> --replaced-by <new-id> --override "<reason>"';

export type ProofState = 'green' | 'red' | 'not run' | 'stale' | 'changed' | 'unjudged' | 'judged fail';

/**
 * Where a proof's run writes its log and screenshots: the plan's work folder (git-excluded, never committed), where
 * agents can read them. Not under <git common dir>/cairn/: the guards deny every read there, which hid red proofs'
 * logs from the session diagnosing them and screenshots from the visual checker.
 */
const runDir = (pc: PlanCtx, id: string, here?: string): string => join(workDir(pc), 'proofs', here ? `here-${basename(here)}-${id}` : id);

/** How long one proof may run before it is stopped, when neither the proof nor the config says. */
export const DEFAULT_PROOF_TIMEOUT_MINUTES = 10;

/** How long a proof run waits for another worktree's whole run of the same plan to finish. */
const PROOF_LOCK_WAIT_MS = 90 * 60_000;

/**
 * The port a proof's dev server takes, as CAIRN_PORT: one per worktree, the same on every run, so the task worktrees
 * of a plan never share a server or stop each other's.
 */
export const proofPort = (cwd: string): number => 41000 + (parseInt(createHash('sha256').update(cwd).digest('hex').slice(0, 8), 16) % 8000);

/** A new proof still waiting to be seen failing: its red check runs with short waits (CAIRN_PROOF_RED). */
const redCheck = (s: State, p: EndProof): boolean => s.stage === 'plan' && !p.lock && p.expect !== 'pass';

const csv = (v: unknown): string[] => (typeof v === 'string' ? v.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) : []);

/** Where one proof stands on the plan branch now, and why. */
export function proofState(p: EndProof, wt: string, planRel: string, baseMerges: readonly string[]): { state: ProofState; why: string } {
  const current = filesHash(wt, p.files);
  if (p.lock && current !== p.lock) return { state: 'changed', why: `its files changed since they were locked (${p.files.join(', ')})` };
  const r = p.last;
  if (!r) return { state: 'not run', why: 'it has not run' };
  if (r.files !== current) return { state: 'stale', why: 'its files changed since it ran' };
  if (r.result === 'fail') return { state: 'red', why: r.tail };
  if (!r.head) return { state: 'stale', why: 'its run belongs to no single commit (the checkout moved)' };
  const since = changesSince(wt, r.head, planRel, baseMerges);
  if (since.length) return { state: 'stale', why: `the code changed since it ran: ${since.join('; ')}` };
  if (p.shots?.length && !r.judged) return { state: 'unjudged', why: 'its screenshots have no verdict' };
  if (r.judged?.result === 'fail') return { state: 'judged fail', why: `the screenshots were judged wrong${r.judged.note ? `: ${r.judged.note}` : ''}` };
  return { state: 'green', why: '' };
}

/**
 * Why the proofs do not let the plan leave Check. Looser than `proofProblems` in one way: a proof that passed (and had
 * its screenshots judged right) on a commit at or after the end of the build still counts when only the code has
 * changed since, so a fix in Check reruns the proofs it was for and not the whole set. Ship runs them all once more.
 */
export function proofCheckProblems(pc: PlanCtx, s: State): string[] {
  if (!proofsActive(s)) return [];
  const list = s.endProofs?.list ?? [];
  if (!list.length) return ['no proofs are loaded'];
  const rel = planRelOf(pc.plan);
  const wt = pc.plan.worktree;
  return list.flatMap((p) => {
    if (p.retired) return [];
    const st = proofState(p, wt, rel, s.baseMerges ?? []);
    if (st.state === 'green') return [];
    const r = p.last;
    const sinceBuild =
      st.state === 'stale' && !!s.buildEnd && !!r?.head && r.result === 'pass' && r.files === filesHash(wt, p.files) && gitOk(['merge-base', '--is-ancestor', s.buildEnd, r.head], wt) && (!p.shots?.length || r.judged?.result === 'pass');
    return sinceBuild ? [] : [`${p.id} is ${st.state}: ${st.why}`];
  });
}

/** Why the plan's proofs do not yet show the end state; empty when every proof is green on the current code. */
export function proofProblems(pc: PlanCtx, s: State): string[] {
  if (!proofsActive(s)) return [];
  const list = s.endProofs?.list ?? [];
  if (!list.length) return ['no proofs are loaded'];
  const rel = planRelOf(pc.plan);
  return list.flatMap((p) => {
    if (p.retired) return [];
    const st = proofState(p, pc.plan.worktree, rel, s.baseMerges ?? []);
    return st.state === 'green' ? [] : [`${p.id} is ${st.state}: ${st.why}`];
  });
}

/** One line for the ship card: what the proofs showed. */
export function proofSummary(s: State): string | undefined {
  const ep = s.endProofs;
  if (!ep?.list.length) return undefined;
  const retired = ep.list.filter((p) => p.retired);
  const live = ep.list.filter((p) => !p.retired);
  const shots = live.filter((p) => p.shots?.length && p.last?.judged?.result === 'pass');
  const added = live.filter((p) => p.added);
  return [
    `**Proofs:** ${live.length} green on the shipped code`,
    shots.length ? `, screenshots judged for ${shots.map((p) => `${p.id} (${p.last?.shotsDir})`).join(', ')}` : '',
    added.length ? `; added during the build: ${added.map((p) => `${p.id} (${p.covers.join(', ')})${p.added?.note ? ` — ${p.added.note}` : ''}`).join('; ')}` : '',
    ep.notProvable.length ? `; not provable by a run: ${ep.notProvable.map((n) => n.id).join(', ')}` : '',
    retired.length ? `; retired: ${retired.map((p) => `${p.id} (replaced by ${p.retired?.by}) — ${p.retired?.reason}`).join('; ')}` : '',
    '.',
  ].join('');
}

/** The checks the plan approval adds when proofs are in play: loaded, unchanged, and each new proof seen failing. */
export function proofApprovalProblems(pc: PlanCtx, s: State): string[] {
  if (!proofsActive(s)) return [];
  const ep = s.endProofs;
  if (!ep?.list.length) return ['no proofs are loaded: write proofs.md with the proof-writer, then cairn plan load'];
  const md = readText(planFile(pc, 'proofs.md'));
  if (!md || ep.hash !== hashText(md)) return ['proofs.md changed since it was loaded: cairn plan load'];
  const out: string[] = [];
  // Task worktrees branch from the committed plan branch: a proof file that is untracked or edited would not reach them.
  const files = [...new Set(ep.list.flatMap((p) => p.files))];
  const untracked = files.filter((f) => !gitOk(['ls-files', '--error-unmatch', '--', f], pc.plan.worktree));
  const dirty = files.length ? git(['diff', '--name-only', 'HEAD', '--', ...files], pc.plan.worktree).split('\n').filter(Boolean) : [];
  const loose = [...new Set([...untracked, ...dirty])];
  if (loose.length) out.push(`proof files are not committed on the plan branch: ${loose.join(', ')} (commit them, then run cairn prove again)`);
  for (const p of ep.list) {
    if (p.lock || p.retired) continue; // Locked before a re-plan: its code may already be built, so it can't be red now.
    const h = filesHash(pc.plan.worktree, p.files);
    if (p.expect === 'pass') {
      if (p.last?.result !== 'pass' || p.last.files !== h) out.push(`guard proof ${p.id} has not been seen passing: cairn prove ${p.id}`);
    } else if (p.seenRed !== h) out.push(`proof ${p.id} has not been seen failing: cairn prove ${p.id} (a proof that passes before the build proves nothing; mark a guard with expect: pass)`);
  }
  return out;
}

function hashShots(dir: string, names: string[]): string | undefined {
  if (!names.length) return undefined;
  const h = createHash('sha256');
  for (const n of names) {
    const f = join(dir, `${n}.png`);
    h.update(existsSync(f) ? readFileSync(f) : '<missing>');
  }
  return h.digest('hex').slice(0, 16);
}

function runOne(pc: PlanCtx, s: State, p: EndProof, cwd: string, here: boolean, extraEnv: Record<string, string>): ProofRun {
  const dir = runDir(pc, p.id, here ? cwd : undefined);
  const minutes = p.timeout ?? pc.cfg.proofTimeoutMinutes ?? DEFAULT_PROOF_TIMEOUT_MINUTES;
  const env = { ...extraEnv, CAIRN_SHOTS: dir, CAIRN_PROOF: p.id, CAIRN_PORT: String(proofPort(cwd)), ...(redCheck(s, p) ? { CAIRN_PROOF_RED: '1' } : {}) };
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const r = runSuite(p.run, pc.cfg, cwd, env, minutes);
  const logPath = join(dir, 'run.log');
  writeFileSync(logPath, r.output ?? '');
  const missing = (p.shots ?? []).filter((n) => !existsSync(join(dir, `${n}.png`)));
  const ok = r.ok && r.ran && !missing.length;
  const tail = r.timedOut ? `timed out after ${minutes} min; the run was stopped (a proof sets its own limit with \`timeout: <minutes>\` in proofs.md)` : missing.length && r.ok ? `missing screenshots in $CAIRN_SHOTS: ${missing.map((n) => `${n}.png`).join(', ')}` : r.tail;
  return {
    result: ok ? 'pass' : 'fail',
    at: now(),
    ...(r.head ? { head: r.head } : {}),
    tail,
    log: logPath,
    files: filesHash(cwd, p.files),
    ...(p.shots?.length ? { shotsDir: dir, shots: hashShots(dir, p.shots) } : {}),
  };
}

/** Seconds, as a person reads them. */
const took = (ms: number): string => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${(ms / 60_000).toFixed(1)} min`);

/**
 * Run the picked proofs as one batch, holding the plan's proof lock throughout: the port is freed, `proofSetup` runs
 * and `proofServer` starts once, each proof runs and `onDone` hears its result as soon as it ends, then the server is
 * stopped and the port freed again. Returns notes for the summary (a freed port, the setup and server times).
 */
function runBatch(pc: PlanCtx, s: State, pick: EndProof[], cwd: string, here: boolean, onDone: (p: EndProof, r: ProofRun, ms: number) => void): string[] {
  const proofs = join(workDir(pc), 'proofs');
  mkdirSync(proofs, { recursive: true });
  return withLock(
    proofs,
    () => {
      const notes: string[] = [];
      const port = proofPort(cwd);
      const tag = here ? `here-${basename(cwd)}-` : '';
      const base = { ...childEnv(), CAIRN_PORT: String(port) };
      const freed = freePort(port, cwd);
      if (freed.foreign.length)
        throw new CliError(`port ${port}, this worktree's proof port, is held by pid ${freed.foreign.join(', ')}, which runs outside this worktree (another worktree's server on the same port); no proof ran`);
      if (freed.stopped.length) notes.push(`Freed port ${port}: stopped what an earlier run left on it (pid ${freed.stopped.join(', ')}).`);
      const { proofSetup, proofServer } = pc.cfg;
      if (proofSetup) {
        const t0 = Date.now();
        progress(`setup: ${proofSetup}`);
        runSetup(proofSetup, cwd, base, join(proofs, `${tag}setup.log`), pc.cfg.proofTimeoutMinutes ?? DEFAULT_PROOF_TIMEOUT_MINUTES);
        notes.push(`Setup ran once (${took(Date.now() - t0)}).`);
      }
      let server: number | undefined;
      try {
        if (proofServer && !s.endProofs?.sharedServer) notes.push("proofServer was not started: this plan's proofs.md does not say `server: shared`, so each proof starts its own.");
        else if (proofServer) {
          const t0 = Date.now();
          progress(`server: starting on port ${port}`);
          server = startServer(proofServer, cwd, base, port, join(proofs, `${tag}server.log`));
          notes.push(`One app server on port ${port} for every proof (up in ${took(Date.now() - t0)}).`);
        }
        const extra: Record<string, string> = server !== undefined ? { CAIRN_SERVER: '1' } : {};
        for (const p of pick) {
          const t0 = Date.now();
          const r = runOne(pc, s, p, cwd, here, extra);
          // A proof that starts its own server and was stopped mid-run can leave it on the port.
          if (server === undefined) freePort(port, cwd);
          onDone(p, r, Date.now() - t0);
        }
      } finally {
        if (server !== undefined) stopServer(server, port, cwd);
        else freePort(port, cwd);
      }
      return notes;
    },
    PROOF_LOCK_WAIT_MS,
    'another proof run of this plan is still going',
  );
}

/** A line on stderr while the run goes on, so a run read from a log or cut off partway still shows how far it got. */
const progress = (line: string) => process.stderr.write(`cairn prove · ${line}\n`);

/** A task that started before its proofs were written has now run them in its worktree, after the lock: it may merge. */
function proofsRan(pc: PlanCtx, id: string): void {
  const pre = findTask(loadState(pc.plan.dir), id);
  if (!pre?.proofsLater) return;
  mutate(pc, undefined, (s) => {
    const t = findTask(s, id);
    if (t?.proofsLater && s.approvals.plan) delete t.proofsLater;
  });
}

function cmdRun(pc: PlanCtx, ctx: Ctx, pos: string[], opts: Opts): Result {
  const s0 = loadState(pc.plan.dir);
  const list = s0.endProofs?.list ?? [];
  if (!list.length) throw new Refusal('this plan has no proofs loaded', ['write proofs.md (the proof-writer agent), then cairn plan load']);
  let pick = list;
  if (pos.length) {
    const unknown = pos.filter((id) => !list.some((p) => p.id === id));
    if (unknown.length) throw new Refusal(`no proof ${unknown.join(', ')} in this plan`, ['cairn prove list']);
    pick = list.filter((p) => pos.includes(p.id));
  }
  const retiredPicked = pick.filter((p) => p.retired);
  pick = pick.filter((p) => !p.retired);
  const tasks = allTasks(s0);
  if (typeof opts.task === 'string') {
    const t = findTask(s0, opts.task);
    if (!t) throw new Refusal(`no task "${opts.task}" in this plan`);
    pick = pick.filter((p) => t.covers.some((c) => p.covers.includes(c)));
    if (!pick.length && !retiredPicked.length) {
      if (opts.here) proofsRan(pc, t.id);
      return { message: `No proof covers what task "${t.name}" builds.` };
    }
  }
  const here = !!opts.here;
  const cwd = here ? topLevel(ctx.cwd) : pc.plan.worktree;
  // Left out of a run that names no proof: what the run could not change. Naming a proof always runs it.
  const skipped: string[] = [];
  const skip = (p: EndProof, why: string) => (skipped.push(`  ${p.id}  ${why}`), false);
  if (!pos.length) {
    pick = pick.filter((p) => {
      const by = replacementOf(list, p.id);
      return by ? skip(p, `known wrong, replaced by ${by.id}: not run`) : true;
    });
    if (!here && s0.stage === 'plan')
      pick = pick.filter((p) => {
        if (p.lock) return true;
        const h = filesHash(cwd, p.files);
        if (p.expect === 'pass') return p.last?.result === 'pass' && p.last.files === h ? skip(p, `already seen passing, not re-run (to run it again: cairn prove ${p.id})`) : true;
        return p.seenRed === h ? skip(p, `already seen failing, not re-run (to run it again: cairn prove ${p.id})`) : true;
      });
  }
  if (opts.failed) {
    // After a fix: only the proofs that were red, or whose screenshots were judged wrong.
    pick = pick.filter((p) => (p.last?.result === 'fail' || p.last?.judged?.result === 'fail' ? true : skip(p, 'not failing, not re-run')));
  }
  if (opts.unproven) {
    const rel = planRelOf(pc.plan);
    pick = pick.filter((p) => (here || proofState(p, pc.plan.worktree, rel, s0.baseMerges ?? []).state !== 'green' ? true : skip(p, 'green on this code, not re-run')));
  }
  // Each result is saved the moment its proof ends: a run stopped partway keeps what it finished.
  const runs: { p: EndProof; r: ProofRun; ms: number }[] = [];
  const notes = pick.length
    ? runBatch(pc, s0, pick, cwd, here, (p, r, ms) => {
        runs.push({ p, r, ms });
        progress(`${p.id}  ${r.result}  ${took(ms)}`);
        if (!here)
          mutate(pc, undefined, (s) => {
            const sp = s.endProofs?.list.find((x) => x.id === p.id);
            if (!sp) return;
            sp.last = r;
            if (r.result === 'fail') sp.seenRed = r.files;
          });
      })
    : [];
  if (!here && runs.length) mutate(pc, 'proofs ran', (s) => log(s, 'proofs ran', runs.map(({ p, r }) => `${p.id} ${r.result}`).join(', ')));
  if (here && typeof opts.task === 'string' && runs.length === pick.length) proofsRan(pc, opts.task);
  const green = runs.filter((x) => x.r.result === 'pass').length;
  const lines = runs.map(({ p, r, ms }) => {
    const waits = r.result === 'fail' && !isDue(p, tasks) ? ` (expected for now: waits on ${tasksFor(p, tasks).filter((t) => t.status !== 'done').map((t) => t.id).join(', ')})` : '';
    const base = `  ${p.id}  ${r.result === 'pass' ? 'pass' : 'FAIL'}  ${took(ms)}  (${p.covers.join(', ')})`;
    if (r.result === 'fail') return `${base}: ${r.tail}${waits}. Full output: ${r.log}`;
    return p.shots?.length ? `${base}. Screenshots: ${r.shotsDir}; judge them against: ${p.look}` : base;
  });
  const where = here ? ` in ${cwd} (not recorded)` : '';
  const retiredLines = retiredPicked.map((p) => `  ${p.id}  retired (replaced by ${p.retired?.by}): not run`);
  return {
    message: [runs.length || !skipped.length ? `Proofs${where}: ${green} of ${runs.length} pass.` : `Proofs${where}: nothing to run.`, ...lines, ...skipped, ...retiredLines, ...notes].join('\n'),
    data: { here, skipped: skipped.length, results: runs.map(({ p, r }) => ({ id: p.id, covers: p.covers, result: r.result, tail: r.tail, log: r.log, shotsDir: r.shotsDir ?? null, look: p.look ?? null })) },
  };
}

/**
 * Load proofs.md alone, before plan.md is written or loaded, so the proof-writer can see its proofs fail while the
 * plan-writer writes the plan. Plan stage only. The full `cairn plan load` loads it again and keeps each proof's runs
 * (by id; a run counts while the proof's files hash the same), so nothing seen here is run twice.
 */
function cmdLoad(pc: PlanCtx): Result {
  const md = readText(planFile(pc, 'proofs.md'));
  if (!md) throw new Refusal('proofs.md does not exist', ['write it from templates/proofs.md']);
  const parsed = parseProofs(md, readText(planFile(pc, 'prd.md')) ?? '', readText(planFile(pc, 'plan.md')) ?? '', pc.plan.worktree, true);
  if (parsed.problems.length) throw new Refusal(`proofs.md is not loadable:\n  - ${parsed.problems.join('\n  - ')}`, ['fix proofs.md, then cairn prove load']);
  return mutate(pc, 'proofs loaded', (s) => {
    if (s.stage !== 'plan') throw new Refusal(`proofs.md is loaded alone only while the plan is written; the plan is in ${s.stage}`, ['cairn plan load (--replan once the build started)']);
    s.endProofs = mergeProofs(s.endProofs, parsed, hashText(md));
    log(s, 'proofs loaded', `${parsed.list.length} proofs`);
    return {
      message: `Loaded ${parsed.list.length} proofs.${parsed.warnings.map((w) => `\nWarning: ${w}`).join('')}\nNext: see each one fail (cairn prove). cairn plan load loads them again with the plan and keeps what they showed.`,
      data: { proofs: parsed.list.map((p) => p.id), warnings: parsed.warnings },
    };
  });
}

function cmdList(pc: PlanCtx): Result {
  const s = loadState(pc.plan.dir);
  const ep = s.endProofs;
  if (!ep?.list.length) return { message: proofsRequired(s) ? 'No proofs loaded yet. This plan needs them before the plan approval.' : 'This plan has no proofs.', data: { proofs: [] } };
  const rel = planRelOf(pc.plan);
  const tasks = allTasks(s);
  const rows = ep.list.map((p) => {
    if (p.retired) return { id: p.id, covers: p.covers, state: `retired (replaced by ${p.retired.by})`, why: p.retired.reason, due: false, locked: !!p.lock, added: !!p.added, retired: p.retired, shots: p.shots ?? [], look: p.look ?? null, run: p.run, files: p.files };
    const st = proofState(p, pc.plan.worktree, rel, s.baseMerges ?? []);
    return { id: p.id, covers: p.covers, state: st.state, why: st.why, due: isDue(p, tasks), locked: !!p.lock, added: !!p.added, shots: p.shots ?? [], look: p.look ?? null, run: p.run, files: p.files };
  });
  const green = rows.filter((r) => r.state === 'green').length;
  const live = rows.filter((r) => !('retired' in r)).length;
  return {
    message: [
      `Proofs: ${green} of ${live} green.`,
      ...rows.map((r) => `  ${r.id}  ${r.state}${r.why ? `: ${r.why}` : ''}  (${r.covers.join(', ')}${r.due || 'retired' in r ? '' : ', not due yet'}${r.added ? ', added in build' : ''})`),
      ...(ep.notProvable.length ? [`Not provable by a run: ${ep.notProvable.map((n) => `${n.id} (${n.reason})`).join('; ')}`] : []),
    ].join('\n'),
    data: { proofs: rows, notProvable: ep.notProvable },
  };
}

function cmdJudge(pc: PlanCtx, id: string | undefined, verdict: string | undefined, opts: Opts): Result {
  if (!id || (verdict !== 'pass' && verdict !== 'fail')) throw new CliError('usage: cairn prove judge <id> pass|fail [--note "…"]');
  return mutate(pc, `proof ${id} judged`, (s) => {
    const p = s.endProofs?.list.find((x) => x.id === id);
    if (!p) throw new Refusal(`no proof ${id} in this plan`, ['cairn prove list']);
    if (!p.shots?.length) throw new Refusal(`proof ${id} takes no screenshots, so there is nothing to judge`);
    if (!p.last || p.last.result !== 'pass') throw new Refusal(`proof ${id} has no passing run to judge`, [`cairn prove ${id}`]);
    p.last.judged = { result: verdict, at: now(), ...(opts.note ? { note: String(opts.note) } : {}) };
    log(s, 'proof judged', `${id} ${verdict}${opts.note ? `: ${opts.note}` : ''}`);
    return { message: `Proof ${id}: screenshots judged ${verdict}.${verdict === 'fail' ? ' Fix the build until the screenshots match, then run it again.' : ''}` };
  });
}

function cmdAdd(pc: PlanCtx, id: string | undefined, opts: Opts): Result {
  if (!id) throw new CliError(USAGE);
  const covers = csv(opts.covers);
  const files = csv(opts.files);
  const shots = csv(opts.shots);
  const run = typeof opts.run === 'string' ? opts.run.trim() : '';
  if (!covers.length || !files.length || !run) throw new CliError(USAGE);
  const reqs = new Set(prdIds(readText(planFile(pc, 'prd.md')) ?? ''));
  const corrects = typeof opts.corrects === 'string' ? opts.corrects.trim() : '';
  return mutate(pc, `proof ${id} added`, (s) => {
    if (!s.approvals.plan || !['execute', 'verify', 'review'].includes(s.stage)) throw new Refusal(`proofs are added during the build; the plan is in ${s.stage}`, ['before the plan approval, add it to proofs.md and run cairn plan load']);
    const ep = (s.endProofs ??= { list: [], notProvable: [] });
    if (ep.list.some((p) => p.id === id)) throw new Refusal(`proof ${id} exists, and proofs are add-only: pick a new id`);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Refusal('the proof id must be kebab-case');
    const bad = covers.filter((c) => !reqs.has(c));
    if (bad.length) throw new Refusal(`${bad.join(', ')} is not a requirement in prd.md`);
    const gone = files.filter((f) => !existsSync(join(pc.plan.worktree, f)));
    if (gone.length) throw new Refusal(`${gone.join(', ')} is not on the plan branch yet`, ['merge the task that wrote it first']);
    if (shots.length && typeof opts.look !== 'string') throw new Refusal('a proof with --shots needs --look "<what the screenshots must show>"');
    if (corrects) {
      const old = ep.list.find((p) => p.id === corrects);
      if (!old) throw new Refusal(`no proof ${corrects} in this plan`, ['cairn prove list']);
      if (!old.lock) throw new Refusal(`proof ${corrects} is not locked, so it needs no replacement: fix it in proofs.md and run cairn plan load`);
      if (old.retired) throw new Refusal(`proof ${corrects} is already retired (replaced by ${old.retired.by})`);
      const other = replacementOf(ep.list, corrects);
      if (other) throw new Refusal(`proof ${corrects} is already replaced by ${other.id}`);
      const missing = old.covers.filter((c) => !covers.includes(c));
      if (missing.length) throw new Refusal(`proof ${id} does not cover ${missing.join(', ')}, which ${corrects} covers`, ['add the corrected proof with every requirement the old one covered']);
      if (typeof opts.note !== 'string' || !opts.note.trim()) throw new Refusal(`say what is wrong with ${corrects}: --note "<what was wrong>"`);
    }
    ep.list.push({
      id,
      covers,
      run,
      files,
      ...(shots.length ? { shots, look: String(opts.look) } : {}),
      added: { at: now(), ...(opts.note ? { note: String(opts.note) } : {}), ...(corrects ? { corrects } : {}) },
      lock: filesHash(pc.plan.worktree, files),
    });
    log(s, 'proof added', `${id} (${covers.join(', ')})${corrects ? `, in place of ${corrects}` : ''}${opts.note ? `: ${opts.note}` : ''}`);
    return {
      message: `Added proof ${id}, locked. Run it: cairn prove ${id}. It is listed at ship.${corrects ? ` ${corrects} stays as it is and stays red: runs that name no proof leave it out, later briefs point at ${id}, and it is passed with --not-done where it is checked.` : ''}`,
    };
  });
}

/** Every reason the retirement can't happen; run before the user's proof is spent and again under the lock. */
function retireRefusals(pc: PlanCtx, s: State, id: string, by: string): void {
  if (!s.approvals.plan || s.approvals.ship || !['execute', 'verify', 'review', 'ship'].includes(s.stage)) throw new Refusal(`proofs are retired between the plan approval and the ship approval; the plan is in ${s.stage}`);
  const list = s.endProofs?.list ?? [];
  const old = list.find((p) => p.id === id);
  if (!old) throw new Refusal(`no proof ${id} in this plan`, ['cairn prove list']);
  if (!old.lock) throw new Refusal(`proof ${id} is not locked, so it is not retired: fix it in proofs.md and run cairn plan load`);
  if (old.retired) throw new Refusal(`proof ${id} is already retired (replaced by ${old.retired.by})`);
  if (id === by) throw new Refusal('a proof cannot replace itself: --replaced-by names a different proof');
  const rep = list.find((p) => p.id === by);
  if (!rep) throw new Refusal(`no proof ${by} in this plan`, ['add the corrected proof first: cairn prove add <new-id> --covers … --run "…" --files …']);
  if (rep.retired) throw new Refusal(`proof ${by} is retired itself, so it cannot replace ${id}`);
  if (!rep.added) throw new Refusal(`proof ${by} was not added during the build, so it cannot replace ${id}`, ['add the corrected proof with cairn prove add']);
  const missing = old.covers.filter((c) => !rep.covers.includes(c));
  if (missing.length) throw new Refusal(`proof ${by} does not cover ${missing.join(', ')}, which ${id} covers`, ['add the corrected proof with every requirement the old one covered']);
  const st = proofState(rep, pc.plan.worktree, planRelOf(pc.plan), s.baseMerges ?? []);
  if (st.state !== 'green') throw new Refusal(`proof ${by} is ${st.state}, not green: ${st.why}`, [`cairn prove ${by}${rep.shots?.length ? ', then judge its screenshots' : ''}`]);
}

function cmdRetire(pc: PlanCtx, id: string | undefined, opts: Opts): Result {
  const by = typeof opts['replaced-by'] === 'string' ? opts['replaced-by'] : '';
  if (!id || !by) throw new CliError(USAGE);
  retireRefusals(pc, loadState(pc.plan.dir), id, by);
  return mutate(pc, `proof ${id} retired`, (s) => {
    retireRefusals(pc, s, id, by);
    throw new Refusal(`proof ${id} is part of the goal the user approved, so the run does not retire it`, [`leave ${id} as it is and keep ${by} beside it; where ${id}'s red result is checked, go on with --not-done "${id} is wrong: <why>; ${by} checks it correctly"`, 'the user changes the goal by editing the PRD and approving it again']);
    const p = s.endProofs?.list.find((x) => x.id === id) as EndProof;
    p.retired = { at: now(), by, reason: String(opts.override) };
    log(s, 'proof retired', `${id}, replaced by ${by}: ${opts.override}`);
    return { message: `Retired proof ${id}; ${by} replaces it. It no longer runs or blocks, and the ship card lists it.` };
  });
}

export function cmdProve(ctx: Ctx, pos: string[], opts: Opts): Result {
  const pc = planCtx(ctx);
  const [sub, a, b] = pos;
  if (sub === 'load') return cmdLoad(pc);
  if (sub === 'list') return cmdList(pc);
  if (sub === 'judge') return cmdJudge(pc, a, b, opts);
  if (sub === 'add') return cmdAdd(pc, a, opts);
  if (sub === 'retire') return cmdRetire(pc, a, opts);
  if (sub === 'help') throw new CliError(USAGE);
  return cmdRun(pc, ctx, pos, opts);
}

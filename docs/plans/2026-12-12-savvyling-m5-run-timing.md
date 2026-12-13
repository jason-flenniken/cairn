# Where the time went: savvyling `m5-hardening-follow-ups` run

Analysis written 2026-12-12. Sources:

- The run's log: `~/orca/workspaces/savvyling/feature-m5-hardening-follow-ups/docs/cairn/plans/2026-12-12-m5-hardening-follow-ups/state.json` (stage history and 375 log events).
- The run's `usage.json`.
- The main session transcript: `~/.claude/projects/-Users-jasonflenniken-orca-workspaces-savvyling-galeocerdo/9c1abe42-2f90-44fc-a7c1-daef9c385018.jsonl`.
- The 265 subagent transcripts beside it.

All times are UTC. Local time (CST) is UTC−6, so the run went from 11:54 to 19:05 local.

## Summary

- **The run:** 7 Linear tickets (SAV-480, SAV-462, SAV-467, SAV-468, SAV-479, SAV-490, SAV-493) at Standard level, run on **cairn 0.37.0**. It ended in draft PR [#59](https://github.com/jason-flenniken/savvyling/pull/59) into `develop`.
- **Total time:** 7h04m from creation to close (17:54:54 → 00:59:24). Counting the Linear updates that came after the close, 7h10m.
- **Hands-off time:** 6h07m from PRD approval to close (18:52:18 → 00:59:24). This is most likely the "almost 6 hours".
- **Time spent waiting on the user:** about 40 minutes, all before the build. The discovery question round took 33m and the PRD approval 7m.
- **Build took 4h42m**, which is 67% of the run. **For 252 of its 282 minutes, exactly one task was running.**
- **The main cause** is a scheduling rule. cairn treats two file globs as clashing whenever they share the same folder before the wildcard, so all 15 tasks that wrote a database migration "clashed" with each other.
  - Replayed with the real task times, the current rule gives 278 minutes, against an actual 282.
  - A rule that compares possible files instead of folders gives **167 minutes**, a saving of up to about 1h50m.
- **The rest of the time** went to a long tail at the end of the build: Maestro iPhone flows took 47m and the last task's full branch check and its fix took 52m. Review/fix rounds on most tasks, proofs that ran repeatedly, and wrong locked proofs that had to be worked around added more.
- **Cost:** $115.50, of which $79.48 (69%) was in Build.

## 1. Time by stage

| Stage | Start → end (UTC) | Time | Share | What happened |
|---|---|---|---|---|
| Discover | 17:54:54 → 18:35:49 | 40m55s | 10% | 33m of it was waiting on the user's answers to the question round |
| PRD | 18:35:49 → 18:52:23 | 16m34s | 4% | PRD writer took 8.7m and the checker 1m; 7m was waiting on the user's approval |
| Plan | 18:52:23 → 19:38:36 | 46m13s | 11% | Plan writer and proof writer ran side by side for about 39–40m each. Result: 26 tasks and 30 proofs |
| **Build** | 19:38:36 → 00:20:11 | **4h41m35s** | **67%** | 26 tasks, almost all one at a time |
| Check | 00:20:11 → 00:35:56 | 15m45s | 4% | Full suite, secret scan and audit, then the proofs ran twice (about 12m) |
| Review | 00:35:56 → 00:51:28 | 15m32s | 4% | Branch review found 5 must-fix items; they were fixed and rechecked |
| Ship | 00:51:28 → 00:59:06 | 7m38s | 2% | Proofs ran a third time (5.7m), then the record and the draft PR |
| Learn / close | 00:59:06 → 00:59:24 | 18s | — | |
| (after close) | 00:59:24 → 01:05:33 | 6m | — | Linear comments, 5 follow-up issues created, statuses set to Done |

The RECORD's own time line matches: discover 41m, PRD 17m, plan 46m, build 4h42m, check 16m, review 16m, ship 6m.

### Cost and tokens by stage (`usage.json`)

| Stage | USD | Tokens |
|---|---|---|
| Discover | 3.53 | 440k |
| PRD | 3.44 | 210k |
| Plan | 16.83 | 1.56M |
| Build | 79.48 | 9.57M |
| Check | 2.88 | 293k |
| Review | 8.08 | 687k |
| Ship | 1.20 | 88k |
| Learn | 0.06 | 0 |
| **Total** | **115.50** | **12.85M** (plus 320.6M cache reads) |

Tokens by model: Sonnet 8.76M, Opus 2.81M, Haiku 1.28M. That was 7% of the weekly limit.

## 2. Before the build: Discover, PRD, Plan (1h43m)

### Discover (41m)

| Time | Event |
|---|---|
| 17:54:54 | Plan created, proofs on, Standard level |
| 17:55:15 | 7 Linear issues imported |
| 17:55 → 18:01 | 6 researchers and a challenger ran (15 minutes of agent time in total) |
| 18:01:15 | One `AskUserQuestion` round started (it opened with SAV-493's "retire four wrong locked proofs") |
| 18:34:02 | Answers came back. **33 minutes of user time** |
| 18:34 → 18:35 | Linear refresh (no changes), then on to PRD |

Almost all of Discover was the user answering. The agent work took about 7 minutes.

### PRD (17m)

| Time | Event |
|---|---|
| 18:36:06 | Drafting started (PRD writer, 8.7m) |
| 18:43:17 | PRD checker ran (about 1m) |
| 18:45:03 | Waiting on approval |
| 18:52:18 | Approved in the pane. **About 7 minutes of user time** |

### Plan (46m)

| Time | Event |
|---|---|
| 18:52:23 | Plan stage started; 7 Linear comments sent |
| 18:58:01 | Plan writer and proof writer started side by side |
| 19:09:18 | Plan loaded: 5 phases, 26 tasks |
| 19:13:31 | Main session overrode the writer on one point (hide `retired_by` from clients, like `safety_set_by`); the plan reloaded twice |
| 19:20 → 19:35 | Proofs loaded 4 times (27 → 28 → 27 → 29), and the red run twice |
| 19:36:23 | Three fixes before loading: the topic-pages proof that already failed on develop, the refused-page-field proof, and the uncommitted `proofs.md` |
| 19:38:07 | Last red run (`text-screen` and `page-breadcrumbs-fixed` fail as expected) |
| 19:38:36 | Plan locked: 5 phases, 26 tasks, 30 proofs. Build starts |

The plan writer took 38.8m and the proof writer 40.1m, in parallel. Writing proofs is the longer of the two and sets the length of this stage. The plan said "longest chain 7" and "at most 3 at once".

## 3. Build (4h42m): the main finding

### 3.1 Almost everything ran one at a time

Number of tasks running at each moment, measured from each task's start to its merge:

| Tasks running | Minutes | Share of Build |
|---|---|---|
| 0 | 2 | 1% |
| **1** | **252** | **89%** |
| 2 | 15 | 5% |
| 3 | 11 | 4% |

The 26 tasks add up to **317 task-minutes**: 217 building and 100 in review and fixes. Build took 282 wall-clock minutes, so on average 1.12 tasks were running at once. The limit was 3.

### 3.2 Why: the folder rule in the overlap check

cairn starts a task only if its file scope doesn't overlap the scope of anything already running (`readySet` in `plugins/cairn/cli/src/ready.ts:46`). The overlap check is `scopesOverlap` in `plugins/cairn/cli/src/glob.ts:27`:

```ts
export function scopesOverlap(a: string[], b: string[]): boolean {
  for (const x of a)
    for (const y of b) {
      if (globToRegex(x).test(y) || globToRegex(y).test(x)) return true;
      const px = staticPrefix(x);
      const py = staticPrefix(y);
      if (px.startsWith(py) || py.startsWith(px)) return true;   // ← the folder rule
    }
  return false;
}
```

The second test compares the part of each glob before its first wildcard. For every migration glob in this plan that part is `supabase/migrations/`, so these two count as overlapping even though no real file name could match both:

- `supabase/migrations/*_sav468_actor_*.sql`
- `supabase/migrations/*_sav490_try_state_*.sql`

**15 of the 26 tasks had a migration glob in their scope:**

- limits-v12 and follow-server in phase 1
- 5 of 6 tasks in phase 2
- 4 of 5 in phase 3
- all 4 in phase 4

Every pair among them blocked each other.

Overlaps found by running cairn's own `scopesOverlap` on each phase:

| Phase | Overlapping pairs | Real overlaps (the same file could match both) | Folder-rule-only overlaps |
|---|---|---|---|
| foundations | limits-v12 ↔ follow-server | none | both migration globs |
| topic-inputs-and-admin | 10 of 15 pairs | `packages/shared/src/db/types.ts` (topic-admin-check, topic-names, topic-search-rate), `supabase/tests/catalog.test.sql` (user-topic-grants ↔ topic-search-rate), `package.json` (topic-search-rate ↔ npm-audit) | the rest, all migration globs |
| nightly | all 6 pairs among the 4 migration tasks | none | all |
| practice | all 6 pairs | none | all |
| tests-and-proofs | 2 pairs | `apps/app/src/features/practice/**` (sheet-and-admin-tests ↔ maestro-flows), `apps/app/src/features/topic/**` (proof-cleanup ↔ maestro-flows) | none |

**The plan itself allowed far more parallel work:**

- Phases 2–5 were all marked `overlap`, so from the first minute of Build every task whose blockers were done could start.
- Tasks with no blockers at all were ready at 19:38: user-topic-grants, topic-search-input, related-pairs, report-cap, pgtap-gaps and proof-cleanup.
- Tasks that became ready a few minutes in, once phase-1 work merged: model-text-stages, promote-and-prompt, try-state, practice-caps and api-stack-cases.
- Most of them waited behind whichever migration task was running.

The genuine dependency chain in phase 2 was topic-admin-check → topic-names → topic-search-rate → npm-audit. That chain would have been serial under any rule. Everything around it didn't need to be.

### 3.3 Replay: what Build would have taken

I replayed the build with the real duration of each task (start → merge), its real blockers, the limit of 3, and cairn's phase rules (phases finish in order; following `overlap` phases may start early).

| Rule | Build time |
|---|---|
| Current rule (folder prefix) | **278 min**, against an actual 282, so the replay fits |
| Same file could match both globs, limit 3 | **167 min**, up to 1h51m less |
| Same file could match both globs, no limit | 137 min |

Replayed order under the file-level rule with a limit of 3 (minutes from the start of Build, with each task's real duration):

```
+  0m limits-v12 (9m)          + 33m practice-caps (7m)
+  0m topic-key (2m)           + 40m topic-names (10m)
+  0m text-screen (13m)        + 40m duplicate-rule (14m)
+  2m follow-server (4m)       + 41m sheet-and-admin-tests (2m)
+  7m follow-store (5m)        + 43m pgtap-gaps (2m)
+  9m topic-admin-check (30m)  + 45m proof-cleanup (21m)
+ 11m user-topic-grants (6m)   + 50m topic-search-rate (13m)
+ 13m topic-search-input (5m)  + 63m npm-audit (5m)
+ 17m model-text-stages (9m)   + 63m shared-run (15m)
+ 18m related-pairs (5m)       + 65m api-stack-cases (3m)
+ 23m promote-and-prompt (6m)  + 68m maestro-flows (47m)
+ 26m try-state (14m)          + 77m retire-and-grants (13m)
+ 29m report-cap (4m)          +115m ship-check (52m)
```

Under the better rule the critical path is topic-admin-check → topic-names → topic-search-rate, then maestro-flows and ship-check. **The last two tasks alone are 99 minutes**, so they become the floor (see §4).

**Why 167 minutes is a ceiling, not a promise:**

- **The replay keeps each task's duration fixed.** Tasks running together share the machine and the local Supabase/API stack, and proof runs take turns (0.33.0). Each task would probably run somewhat slower.
- **Migrations may need to stay apart on purpose.** When task branches merge, the order of migrations matters, and several migration tasks regenerate `packages/shared/src/db/types.ts`. The folder rule may have been preventing collisions by accident. It dates from cairn v0.1 (`c8493f9`, 2026-10-20), and no test or commit gives it a migration-specific reason.
- **Scopes undercount what tasks touch.** The run logged **30 out-of-scope edits**, among them `supabase/tests/sav37_*.test.sql`, `apps/api/src/app.ts`, `apps/api/src/http.ts`, `packages/shared/src/db/types.ts`, `CLAUDE.md` and `README.md`. A narrower rule relies more on scopes being right.

### 3.4 Time per task

In merge order. "Build" is start → first report. "Review/fix" is first report → merge.

| Start | Task | Ticket | Build | Review/fix | Total | Fix rounds | Fix reason |
|---|---|---|---|---|---|---|---|
| 19:38 | limits-v12 | SAV-490 s1 | 7.2 | 2.2 | 9.3 | 0 | |
| 19:38 | topic-key | SAV-479 s1 | 1.6 | 0.6 | 2.2 | 0 | |
| 19:39 | text-screen (opus) | SAV-462 s1 | 11.2 | 1.8 | 13.0 | 0 | |
| 19:41 | follow-store | SAV-480 s2 | 3.5 | 1.0 | 4.5 | 0 | |
| 19:46 | pgtap-gaps | SAV-493 s2 | 1.7 | 0.1 | 1.8 | 0 | |
| 19:48 | follow-server | SAV-480 s1 | 3.4 | 1.1 | 4.4 | 0 | |
| 19:52 | promote-and-prompt | SAV-467 s4 | 1.7 | 4.7 | 6.5 | 1 | flaky fixture name |
| 19:52 | topic-admin-check (opus) | SAV-468 s1 | 22.0 | 8.5 | 30.5 | 1 | missing per-function row test |
| 20:23 | topic-names | SAV-468 s2 | 6.0 | 4.0 | 10.0 | 1 | unwired callback/hook |
| 20:33 | user-topic-grants | SAV-468 s3 | 3.6 | 2.3 | 5.9 | 1 | stale doc |
| 20:39 | topic-search-input | SAV-479 s2 | 3.9 | 0.9 | 4.7 | 0 | |
| 20:44 | topic-search-rate | SAV-479 s3 | 10.7 | 2.0 | 12.7 | 1 | stale doc |
| 20:57 | npm-audit | SAV-468 s4 | 4.0 | 1.3 | 5.3 | 0 | |
| 20:57 | model-text-stages | SAV-462 s2 | 4.2 | 5.2 | 9.4 | 1 | refusal event bypassed a check |
| 20:57 | api-stack-cases | SAV-493 s3 | 2.9 | 0.1 | 3.0 | 0 | |
| 21:07 | duplicate-rule (opus) | SAV-467 s1 | 10.1 | 3.5 | 13.6 | 1 | stale doc |
| 21:21 | shared-run (opus) | SAV-467 s2 | 10.4 | 4.5 | 14.9 | 1 | stale doc |
| 21:36 | related-pairs | SAV-467 s3 | 2.1 | 3.0 | 5.0 | 1 | flagged accounts counted as people; stale assertion |
| 21:41 | retire-and-grants | SAV-490 s2 | 6.6 | 6.5 | 13.0 | 1 | untested path |
| 21:54 | try-state | SAV-490 s3 | 6.8 | 7.4 | 14.2 | 1 | cap counted on deletable rows; missing misuse test |
| 22:08 | report-cap | SAV-490 s4 | 2.9 | 1.0 | 3.9 | 0 | |
| 22:12 | practice-caps | SAV-490 s5 | 3.3 | 3.9 | 7.2 | 1 | route hook replaced |
| 22:20 | sheet-and-admin-tests | SAV-493 s1 | 1.8 | 0.6 | 2.3 | 0 | |
| 22:20 | proof-cleanup | SAV-493 s4 | 18.3 | 2.3 | 20.6 | 0 | |
| 22:41 | maestro-flows | SAV-493 s5 | 45.1 | 2.0 | 47.1 | 0 | |
| 23:28 | ship-check | — | 22.6 | 29.2 | 51.8 | 0 (fixed by a second builder) | |
| | **Total** | | **217** | **100** | **317** | **15 of 26** | |

When each phase finished (each phase end ran the suite: 7,194 → 7,217 → 7,240 → 7,248 passing):

| Phase | Finished | Since Build started |
|---|---|---|
| foundations | 19:54:21 | 16m |
| topic-inputs-and-admin | 21:06:41 | 1h28m |
| nightly | 21:43:13 | 2h05m |
| practice | 22:22:27 | 2h44m |
| tests-and-proofs | 00:20:11 | 4h42m |

The last phase alone took **1h58m**, most of it the two tasks in §4.

## 4. The long tail at the end of Build (about 1h40m)

These tasks would set the length of Build even with perfect parallel work.

### 4.1 Maestro flows, 47m (22:41 → 23:28)

The task wrote Maestro iPhone flows for the practice sheet, topic browser, topic page and picker. The builder's transcript shows the work itself is slow:

- It started the API stack and Expo, then opened the old dev build in the simulator.
- It found the old build wasn't usable and **rebuilt the iOS dev client** (started 22:58, ready by about 23:01).
- It made about **30 simulator runs** of a flow or `smoke:phone`, each 20–70 seconds, with a screenshot after most of them. The last three runs took about 3 minutes each (23:16–23:25).
- At 22:41 the task also changed `proofSetup` (a recorded command change) so the proof setup reloads the PostgREST schema and waits for the API.

This task was blocked on 5 others (follow-store, topic-search-input, practice-caps, sheet-and-admin-tests, proof-cleanup), so it could only start late.

### 4.2 ship-check, 52m (23:28 → 00:20)

The task was "regenerate API types once and run the full branch check".

| Time | Event |
|---|---|
| 23:28:46 | Builder started |
| 23:51:00 | Reported after a **22-minute** full branch check. Lint, typecheck, build, the extension build, generated-file checks, DB tests and smoke tests all passed. Two groups failed: |
| | • **Phone-check tests from the earlier iOS plan** (`apps/app/proofs/ios-fr03-phone-check.test.ts`, `ios-gap-smoke-asserts.test.ts`). They still expected one Maestro flow with sign-in written into it, and the new flows moved sign-in into a shared step. |
| | • **Stack tests broken by this plan's own changes.** The nightly related-topics test built its pair from one person's saves, but a pair now needs two people. The topic-promotion test couldn't find its proposed topic. |
| 23:51:37 | A fixer builder started (Sonnet, high effort) |
| 23:54:43 | The main session stopped the first builder. Leftover timers kept waking it, and it shared a worktree and test database with the fixer |
| 00:20:08 | Fixer reported after **28.5 minutes**. It cleared stray job rows instead of resetting the database, then reran both full suites |
| 00:20:11 | Merged; Check starts and **runs the full suite again** |

The RECORD lists the second group as a finding ("The related-pairs and promote changes left two stack tests red, found only at the final check"). It also proposes a review rule: run `npm run test:stack` before review for any change to nightly, upkeep or SQL rules. If that had happened, these failures would have been caught inside their own tasks, where they could run alongside other work, instead of at the end where nothing else can.

### 4.3 proof-cleanup, 21m (22:20 → 22:41)

The task wrote typed sav-40 fixtures, deleted eight wrong proofs from the earlier practice-detail run, and added a schema reload to the proof setup. It also had to find out why `page-breadcrumbs` already failed on develop (added to it at 19:36). It's another link in the chain before maestro-flows.

## 5. Review and fix rounds (about 100 minutes in total)

- **Two reviewers on every task.** Each task got a task review and a security review: 33 task-reviewer runs (33 min) and 26 security-reviewer runs (27 min). That is why each round shows two "review recorded" lines. The two reviewers run side by side and take about 1 minute each.
- **Almost every task was marked risky.** 20 of 26 were (migrations, model output, untrusted input), so Standard reviewed nearly everything.
- **15 of 26 tasks needed a fix round.** Four of them were only **stale docs** (user-topic-grants, topic-search-rate, duplicate-rule, shared-run). A fix round adds 1–5 minutes: the fix, then re-review.
- **Some fixes were real:**
  - related-pairs counted flagged accounts as people
  - try-state's cap counted deletable rows
  - model-text-stages' refusal event skipped a check
  - topic-names had an unwired callback
- **Review/fix time sat on the serial path.** Builds ran one at a time, so the 100 minutes of review and fixes added directly to wall time. If tasks overlapped, most of it would hide behind other tasks' builds.

## 6. Proofs (repeated runs and wrong locked proofs)

- **Proofs were written in Plan.** 30 were locked after 4 loads and 3 red runs. That work was about 20 of Plan's 46 minutes.
- **5 locked proofs turned out to be wrong** and were replaced by corrected copies during Build and Check:

| Proof | Replaced by | Why |
|---|---|---|
| `min-group-sql` (FR-29) | `min-group-sql-bypass` | It wrote `min_group 1` without dropping `limits_config_sql_check`, so the stricter check refused it |
| `search-literal` (FR-07) | `search-literal-fixed` | The fixtures had `%` and `_` in topic names, so a lone `%` correctly matched them |
| `safety-set-by-hidden` (FR-30) | `safety-set-by-hidden-corrected` | It expected every column except `safety_set_by` to be readable, but `retired_by` is now hidden too |
| `page-breadcrumbs-fixed` (FR-38) | `page-breadcrumbs-corrected` | The wording of the practice-sheet signal changed |
| `wrong-proofs-removed` (FR-38) | `wrong-proofs-removed-corrected` | It failed only on a comment on line 2 of the locked `page-breadcrumbs` proof, which cairn forbids editing |

  All 5 originals stayed red, because locked proofs can't be edited. Check moved on with `--not-done`, and the PR lists each original beside its corrected copy.
- **The full proof set ran three times after Build:**
  - Check: 00:23:39 → 00:28:57 (5.3m), then again after the corrected copy was added, 00:29:16 → 00:35:44 (6.5m)
  - Ship: 00:51:28 → 00:57:10 (5.7m)
  - About **18 minutes** in total. Builders also ran their own proofs during Build (`cairn prove --here --task …`).

## 7. Things that look slow but didn't cost time

- **Builders kept running after they reported.** Implementer transcripts add up to 368 minutes over 41 runs, which is more than the task time. Several builders reported, were reviewed and merged, then stayed alive because a `Monitor` or `until … sleep` wait on a proof log hadn't finished. Each later timer woke them and they sent their report again.
  - topic-key: reported 19:40:41; woken at 19:55:26 to send its report a second time.
  - topic-search-rate: reported about 20:55; woken at 20:55, 20:58 and 21:22 (30-minute Monitor timeout).
  - ship-check's first builder: stopped by hand at 23:54.

  This costs tokens and puts duplicate reports into the main session ("That was a repeat of … report"). It doesn't block the next task, because the limit counts tasks that are building or fixing, not agents that are still alive. It's worth fixing in the implementer prompt: stop every Monitor and background wait before the final report.
- **Linear updates:** 17 linear-sender runs, about 6 minutes in total, all in the background.
- **Full suite runs:** about 8 across the run (4 phase ends, ship-check, the fixer, Check, the post-review rerun). Each takes about 2 minutes on its own (Check's run: 00:20:41 → 00:22:56). Not a major cost.

## 8. Agent time by role (wall-clock time each agent was alive)

| Role | Runs | Minutes alive | Note |
|---|---|---|---|
| implementer | 41 | 368 | Inflated by builders staying alive after reporting (§7) |
| proof-writer | 1 | 40 | Side by side with the plan writer |
| plan-writer | 1 | 39 | |
| task-reviewer | 33 | 33 | |
| security-reviewer | 26 | 27 | |
| researcher | 6 | 15 | Discover |
| branch-reviewer | 2 | 11 | Review stage: first pass 8.5m, recheck after fixes |
| prd-writer | 1 | 9 | |
| linear-sender | 17 | 6 | |
| acceptance-checker | 1 | 4 | |
| recorder, challenger, prd-checker | 1 each | about 1 each | |

Use the task table in §3.4 for wall time, not this table.

## 9. Check and Review stages

- **Check (16m):**
  - Full suite: 7,274 passing, build green.
  - Secret scan clean, dependency audit with no high or critical advisories.
  - All 30 proofs green after the corrected copies.
  - 38 of 42 acceptance checks met by reading the code.
  - Moved on with `--not-done` for the 5 superseded locked proofs.
- **Review (16m):**
  - Branch security review passed with 5 optional follow-ups: admin routes checked only at the route, a rare deadlock in the search rate-limit cleanup, and a direct try-state write that skips the cap but nothing can reach.
  - Branch code review found **5 must-fix items**:
    - two helper tests that stayed green with their rule removed (admin practice card, practice screen)
    - try-state on a merged practice now follows the merge to the surviving practice, as the PRD says
    - out-of-date REQUIREMENTS.md and README.md
  - The fixes went in 00:45 → 00:49, then a fresh reviewer and the suite reran (7,276 passing).

## 10. What has changed since: releases 0.38–0.41

The run used **cairn 0.37.0**. Releases 0.38.0–0.41.0 were merged during it (PR #38, merged 2026-12-12 22:10 UTC, while Build was in its practice phase):

- **0.38.0, fewer tests written and fewer suite runs:** cuts some suite and test overhead. Suite runs weren't a big cost here.
- **0.39.0, `/cairn:init` and a project context block:** no direct effect on time.
- **0.40.0, a quick lane for small changes and sizing in `/cairn:new`:** a 7-ticket hardening plan would still be a full plan.
- **0.41.0, plans cut fewer, larger tasks:** cuts the per-task overhead of review, fix, merge and status updates. **It doesn't change the overlap rule.** Larger tasks that each write a migration would still run one at a time, and with fewer tasks each serial step is longer.

None of these releases addresses the main cause.

## 11. Recommendations, by likely time saved

1. **Make the overlap check compare files, not folders. Up to about 1h50m on this run.** Two globs overlap only if some file could match both (drop the `staticPrefix` test in `glob.ts:31`), keeping exact-file and glob-matches-path overlaps.
   - If migrations need to stay apart on purpose (ordering at merge, regenerated `db/types.ts`), make that an explicit rule: a named shared resource tasks can claim, or `packages/shared/src/db/types.ts` in the scope of every migration task. Don't leave it to the accident of a shared folder.
   - This changes scheduling for every plan, so it is a design call for the user.
2. **Catch broken stack tests inside the task, not at the end. About 30m here.**
   - Adopt the RECORD's proposed rule: changes to nightly, upkeep or SQL rules run `npm run test:stack` before review.
   - Separately, when a plan changes a flow that earlier plans' proofs depend on (the iOS phone-check tests), point that out at plan time.
3. **Run the full branch check once.** ship-check ran it, the fixer ran it again, and Check ran it a third time right after. Check could reuse a green result from the same commit (state already keeps a `lastGreen` record; I haven't checked whether Check can use it).
4. **Run the proofs less often after Build.** They ran 3 times (about 18m). Ship could skip its run when nothing has changed since Check's green run, apart from the review fixes, which are already checked by the suite.
5. **Write proofs that are less likely to be wrong.** 5 of 30 locked proofs were wrong, which cost corrected copies, `--not-done` entries and a messier PR. The proof writer's red run confirms each proof fails, but not that it fails for the right reason. A short reviewer pass on the proofs before locking might catch fixture mistakes like the `%`/`_` one.
6. **Make builders stop their own background waits before reporting.** No wall time saved, but fewer tokens and no duplicate reports in the main session.
7. **Leave alone:** the discovery question round (33m of user time; its answers shaped the plan) and the Maestro task (iPhone simulator work is slow by nature; starting it earlier is what helps, and fix 1 does that).

## Appendix A: how the numbers were made

- **Stage times:** `stageHistory` in `state.json`.
- **Task times:** each task's `startedAt` and `doneAt` in `state.json`, and the first `task report` log event for the build/review split.
- **Tasks running at once:** a sweep over `task started` (+1) and `task done` (−1) events.
- **Overlaps:** cairn's own `scopesOverlap` from `plugins/cairn/cli/src/glob.ts`, run on each pair of tasks in each phase.
- **Replay:** an event simulation using the real per-task durations, `blockedBy`, `maxParallel` 3 and cairn's phase rules (current phase plus following `overlap` phases open; phases finish in order).
  - It holds a slot for a task's whole duration, review included, which slightly overstates how busy the limit is: cairn frees the slot when the task goes to review.
  - It gives 278 min with cairn's rule against an actual 282.
  - The "file-level" rule is: exact match, or either glob matches the other as a path.
- **Agent times:** first to last timestamp in each subagent transcript (`subagents/*.jsonl`), grouped by `agentType` from `*.meta.json`.

### Replay script

Run with `node sim.ts <path to state.json>` (Node runs TypeScript directly). It imports `glob.ts` from this repo.

```ts
import { globToRegex, scopesOverlap } from '/Users/jasonflenniken/Development/ai_workflow/plugins/cairn/cli/src/glob.ts';
import { readFileSync } from 'node:fs';
const s = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const P = (x: string) => Date.parse(x);
const dur = new Map<string, number>();
for (const p of s.phases) for (const t of p.tasks) dur.set(t.id, (P(t.doneAt) - P(t.startedAt)) / 60000);
const strict = (a: string[], b: string[]) =>
  a.some((x) => b.some((y) => x === y || globToRegex(x).test(y) || globToRegex(y).test(x)));
function sim(overlap: (a: string[], b: string[]) => boolean, cap: number, log = false) {
  const tasks = s.phases.flatMap((p: any, i: number) => p.tasks.map((t: any) => ({ ...t, phase: i, d: dur.get(t.id) ?? 5 })));
  const done = new Set<string>(); const run: { t: any; end: number }[] = []; let now = 0;
  const phaseDone = (i: number) => tasks.filter((t: any) => t.phase === i).every((t: any) => done.has(t.id));
  const started = new Set<string>();
  while (done.size < tasks.length) {
    const cur = s.phases.findIndex((_: any, i: number) => !phaseDone(i));
    const open = [cur]; for (let i = cur + 1; i < s.phases.length && s.phases[i].overlap; i++) open.push(i);
    for (const t of tasks) {
      if (run.length >= cap) break;
      if (started.has(t.id) || !open.includes(t.phase) || t.blockedBy.some((b: string) => !done.has(b))) continue;
      if (run.some((r) => overlap(r.t.scope, t.scope))) continue;
      run.push({ t, end: now + t.d }); started.add(t.id);
      if (log) console.log(`  +${Math.round(now).toString().padStart(3)}m start ${t.id} (${Math.round(t.d)}m)`);
    }
    run.sort((a, b) => a.end - b.end); const f = run.shift()!; now = f.end; done.add(f.t.id);
  }
  return now;
}
console.log('cairn overlap rule, cap 3:', Math.round(sim(scopesOverlap, 3)), 'min');
console.log('file-level overlap, cap 3:', Math.round(sim(strict, 3)), 'min');
console.log('file-level overlap, no cap:', Math.round(sim(strict, 99)), 'min');
sim(strict, 3, true);
```

## Appendix B: other recent savvyling runs, for comparison

| Plan | Created → closed (UTC) | Total | Plan | Build | Check | Review |
|---|---|---|---|---|---|---|
| sav-484 topic pages on the M5 components (milestone run) | 12-11 17:07 → 21:02 | 3h55m | 39m | 1h23m | 58m | 30m |
| sav-40 practice detail and the three signals (milestone run) | 12-11 22:37 → 12-12 01:43 | 3h06m | 41m | 1h42m | 22m | 9m |
| **m5-hardening-follow-ups** | 12-12 17:54 → 12-13 00:59 | **7h04m** | 46m | **4h42m** | 16m | 16m |

The two milestone runs had no discovery question round (the brief's approval stands in for the PRD approval). Their builds were 1.5–2 hours. This run's build was about 2.5–3 times longer for 26 tasks, most of them migration tasks that ran one at a time.

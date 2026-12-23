# Levels

Every feature plan has one level: MVP, Standard or Polished. It is the plan's `level` in `cairn status --json` (`levelLabel` is the display name). The fix, quick and batch tracks have no level. The level sets how much effort each stage spends; the floors below do not move with it.

## What each level does

| Stage | MVP | Standard | Polished |
|---|---|---|---|
| Discover | A short interview: goal, the one flow that must work, trust boundaries. No implications multi-select, no fresh-eyes challenge. | A short round: the goal, users and flow, trust boundaries. No implications multi-select; no fresh-eyes challenge unless the plan is foundational | The full interview, plus a fresh-eyes challenge comparing three approaches with their cost and risk: an agent that never saw cairn's guess also names the strongest objection and unstated assumptions |
| PRD | Thin: Problem, Solution, Requirements with one-line checks, Non-goals. Security only when a trust boundary was recorded. No builder check. | As MVP, plus Hard parts when real. No builder check | The full PRD, plus a builder check (an agent that sees only the PRD restates it and lists what a builder would have to guess) and acceptance examples for conditional requirements |
| Plan | Few, large vertical tasks, usually one phase. No test cases. Risky tasks are still flagged. Related Linear tickets share a task. | The full plan in a few whole tasks, usually one to four, with the smaller steps listed inside each; related Linear tickets (shared files, a chain) share a task, and each moves in Linear when it does; Test cases only on risky tasks | Test cases for every task, the failure modes each test pins, and a fresh-agent review of the plan; one Linear ticket per task |
| Build | No per-task review except the security review the floor requires. Implementers run one tier lower. Red tests warn. | A task review only for risky or complex tasks, plus the security review for risky ones; the branch review covers the rest. A merge runs `testQuick` on the task's changed files when one is set, and no tests when it is not; the full suite runs at each phase end (the last phase's runs in Check). A re-review after a fix checks only the cited findings | Every task reviewed; the full suite at every task merge; test-first for every task; the on-track check runs automatically at each phase end (the last phase's runs in Check) |
| Proofs | None | None | An Opus proof-writer writes runnable proofs of the end state; they are seen failing when the plan loads and locked when the plan advances |
| Check | The floor scans. Red tests warn. | Tests, build, scans; the branch review checks each requirement (no separate acceptance checker) | Tests, build, scans, every proof green (screenshots judged), and the acceptance checker; every requirement must be met and tested |
| Review | One light whole-branch review on a mid-tier model, plus the whole-branch security review | One branch review that reads unreviewed tasks in full, plus the security review. Sonnet, or Opus when a task is complex or the plan has 10 or more tasks (`branchReviewer` in `cairn status --json`) | Opus branch review plus the security review |
| Ship and Learn | A short record plus the hardening list; no learn step | The current ship and learn | Adds a captured learning that later plans read |

Standard is how cairn behaves with no level set. It is built for work that will be refined later: every stage and floor runs, but reviews and tests are spent where risk and complexity are. Polished spends them on every task. Polished items that cairn has no way to do yet (the captured learning) take effect when that arrives. App and browser checks come from the proofs, which only Polished writes: a UI proof drives the app, asserts what it must, and saves screenshots a fresh agent judges. Below Polished, you check the app yourself.

The level decides proofs; there is no separate question. `cairn new --proofs` / `--no-proofs` override it, but no procedure offers them.

## The visual brief

Any level can have one, and none has it unless the user asks: at the start (`cairn new --visual`) or when the PRD is up for approval ("show me visually", `cairn visual on`). The PRD then gets an `## Approach` section (components, data flow, each choice with what lost), so the architecture is settled before the approval instead of in `plan.md` after it, and a `visual-writer` draws the PRD as one page of simple drawings. `cairn approve prd` waits for both. With it off, no step, agent or check runs for it. It is offered as the recommended answer on a foundational plan only.

## Foundational plans

A plan whose Linear issue carries the foundational label (`linear.foundationalLabel`, default `foundational`) sets an approach later work builds on. At every level it gets the fresh-eyes challenge and must name the approaches it considered (`## Approaches considered` in `plan.md`). It does not change the level: `/cairn:new` still recommends the repo's default.

Lean Standard arrived in 0.20.0. A task started before then keeps the per-task review and full-suite merges it started with, and its plan keeps the Opus branch review.

## Floors at every level

- Check runs the secret scan and the dependency audit.
- A task that touches a trust boundary gets a security review at every level, including MVP. The signals are auth, money, deletes, migrations, a public API, untrusted input, personal data, a new dependency, model output, and shell commands or paths built from data. The plan flags such tasks as risky at every level.
- The whole-branch security review runs at every level.
- The PRD approval stays, and it is the only one. The run is hands-off after it, and the merge is the sign-off.

## MVP and the hardening list

At MVP, red tests warn and never block. Anything MVP skips goes on the hardening list, not the ordinary follow-ups: untested areas, skipped reviews, failing test commands, and Optional and Nit review findings. File one with `cairn suggest add --kind hardening --where <glob> ...`. The list does not count toward the 5 open follow-ups a plan may close with. A Standard or Polished plan that starts on the same area can take those items as scope.

## Fresh eyes and set-asides

Both run at Polished, and the challenger also runs on a foundational plan at any level. They feed the one round of questions and the PRD approval; they add no stop of their own. Whatever cairn does not take to the user from either one is logged with `cairn decide "Set aside: ..."` and a one-line reason, and shown under the read-back card or at the PRD approval, so the user can pull it back.

## Changing the level

The level can go up at any stage before ship, and down only before any task has started. Before any task starts, proofs follow it: a raise to Polished turns them on, a lowering from Polished turns them off (proofs already written stay and still count). After a task starts, the proofs choice stays as it is. After a raise that turns proofs on, the plan stage writes them: dispatch the proof-writer and load them as `procedures/plan.md` steps 3 and 3a describe, then `cairn advance` locks them. After the plan is created, only the user changes it. The model never runs `cairn level` on its own, and never suggests a change mid-run: the run is hands-off after the PRD approval (`references/autonomy.md`). When the user asks for a change, this is how it goes.

- When the user asks for more depth, or for a different level, read `modActive` from `cairn status --json`.
  - True: ask with AskUserQuestion. The question text includes `[cairn:level <slug>]`, with the plan slug from the status output. Options are exactly `MVP`, `Standard`, `Polished`, and optionally `Cancel`. The mod applies the pick.
  - False: the mod can't record a menu answer. Tell the user to run, in their own terminal, the full command `cd <planWorktree> && <plugin root>/cli/bin/cairn level <level> --human` (real paths, so it runs as printed), then wait for them to say it's done.
- Check `cairn status --json` that `level` changed. A raise before any task starts clears the plan lock, so `cairn advance` locks the plan again with no approval. A raise later clears the Check and review results, so those stages run again at the new level.
- After a raise, list them with `cairn suggest list --open --json` and work on the entries with `hardening: true` whose `where` overlaps this plan's tasks (or use `--for <path>`); work through them as a pass over the already-merged tasks, per the new level's rules.

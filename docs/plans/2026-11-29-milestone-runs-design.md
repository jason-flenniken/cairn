# Milestone runs: design

## Context

A cairn plan can already cover a whole milestone, but milestone work is still slow, for three reasons at once:

- **Chains.** Tickets wait on each other, so builds run one after another. The SAV-16 build ran 97 minutes with 9 of 11 tasks in one chain.
- **Waiting on the user.** Each plan needs its own PRD approval, a session started by hand, and a merge before the plans that depend on it can land.
- **Launching and tracking.** Several plans means several sessions to start and watch.

0.27.0 handles the first: `/cairn:spec` measures the longest chain (`cairn linear shape`) and proposes what shortens it before the tickets are approved. This document covers the other two.

## Decisions made

| Question | Decision |
|---|---|
| Where finished plans land | Each plan opens a pull request into `milestone/<slug>` and cairn merges it there once it is not a draft and its merge check passes. The user signs off once, on the milestone pull request to main. |
| What the one approval is | A milestone brief: what is in and out, the plans, their order, and the milestone's proofs. Plans' PRDs need no approval of their own. |
| How a plan's PRD is approved with nobody there | The CLI checks the brief. The approval is stored where the model cannot write, with a hash of every ticket's text. A plan's PRD is accepted only when the plan is in the brief, the PRD was rendered from its tickets by the CLI, and no ticket text changed. Anything else pauses that plan and asks the user. |
| What runs the plans | One background Claude Code session per plan, in the plan's own worktree, started by the milestone session. One session per plan stays. |
| A plan that ends not done | Its pull request stays a draft and is not merged. Plans that do not depend on it carry on; plans that do wait. The milestone pull request opens as a draft listing what landed and what is held. |
| How tickets split into plans | One plan per epic, as the ticket contract already says. Tickets outside any epic go in one plan together when nothing links them to an epic, else each joins a plan of its own. |
| Entry requirement | Every ticket in the milestone carries the `cairn-spec` stamp with every section. A milestone that is not fully specced is refused with the list of tickets to run `/cairn:spec` on. |

## What already exists

Most of the mechanics are in place; a milestone run mostly joins them.

- `cairn new <slug> --from <branch>` starts a plan from any branch and records it as the plan's base. `cairn pr open` opens the pull request against that base. So a plan based on `milestone/<slug>` already targets it.
- `cairn new --after <plan>` stacks a plan on another's branch and restacks when the base lands.
- `cairn merge-check` merges the base into the plan branch, refuses on conflict, and runs the tests on the result. That is the check a plan needs before it lands, and it answers "two plans passed alone and conflict together": the later one merges the milestone branch in and re-runs its tests first.
- `cairn linear prd` renders a PRD from stamped tickets with no model.
- `cairn pr open` opens a draft when anything is not done, and `--not-done` records why.
- The mod's guards hold in a background session. Checked 2026-11-29 on Claude Code 2.1.332 with `claude -p --plugin-dir plugins/cairn`: the model's `cairn approve prd` and its write to `docs/cairn/plans/x/state.json` were both refused. `--bare` skips plugin hooks, so the runner must never pass it.

## Design

### 1. The milestone record

A milestone run has its own record, written only by the CLI, at `<git common dir>/cairn/milestones/<slug>.json`. That folder is already guarded against model writes and is shared by every worktree, which is what a record read from many plan worktrees needs. It is not committed: the milestone pull request body is the lasting record.

```json
{
  "slug": "m1-payments",
  "project": "Savvyling",
  "milestone": "M1 Payments",
  "branch": "milestone/m1-payments",
  "base": "main",
  "plans": [
    { "slug": "sav-100-checkout", "epic": "SAV-100", "issues": ["SAV-101", "SAV-102"], "after": [] },
    { "slug": "sav-110-receipts", "epic": "SAV-110", "issues": ["SAV-111"], "after": ["sav-100-checkout"] }
  ],
  "out": [{ "key": "SAV-119", "reason": "deferred to M2" }],
  "tickets": { "SAV-100": "<sha256 of the description>", "SAV-101": "…" },
  "approval": { "at": "…", "source": "mod", "hash": "<sha256 of the brief>" },
  "landed": [{ "slug": "sav-100-checkout", "at": "…", "sha": "…" }]
}
```

Each plan's own `state.json` gains `milestone: "<slug>"`, set at `cairn new`, so a plan worktree knows which record governs it.

### 2. The brief

`cairn milestone new "<milestone>" [--project "<name>"]` runs on main. It reads the board snapshot and the ticket texts, refuses when a ticket is not specced or when the tickets wait on each other in a loop, splits the milestone into plans (one per epic), orders them from the links between epics, and writes two things: the record above without an approval, and `brief.md` beside it for the user to read. It creates no branch yet.

The brief is one page: tickets in and out, the table of plans with what each starts after, the longest chain between plans (from `cairn linear shape`), and the milestone's proofs. The user may edit the split before approving: `cairn milestone new` reads an optional `--file` with the plans, so the procedure can move a ticket between plans and write the brief again.

`cairn milestone approve` takes the same proof as `cairn approve prd` (the mod's one-time secret, or `--human` at a terminal), records it with the brief's hash, and creates `milestone/<slug>` from main. The pane shows the brief with Approve, the way it shows a PRD today.

### 3. A plan's PRD, approved by the brief

In a background session the plan runs `cairn linear prd` and then `cairn approve prd --brief`. The CLI accepts it only when all of these hold, and says which one failed when not:

- the plan's `milestone` names a record with an approval whose hash still matches `brief.md`;
- the plan's slug is in the record, and its tickets are exactly the ones the record lists for it;
- `prd.md` is byte-for-byte what `cairn linear prd` renders now (the CLI renders it again and compares, so a PRD edited after rendering is refused);
- every one of the plan's ticket texts hashes to what the record holds.

The approval is recorded as `via: 'brief'` with the milestone's slug, and the pull request body says so. On any failure the plan pauses with the reason. The user can then approve that plan's PRD the normal way, or fix the ticket and approve the brief again.

This is the one place the rule "a PRD approval comes from the user" changes. It holds because every input to the check is either the user's approved brief or the CLI's own output, and the model can write none of them.

### 4. Landing

`cairn milestone land <plan>` runs from the milestone session. It refuses unless the plan's pull request is open against the milestone branch and is not a draft, then runs the plan's `cairn merge-check` (merge the milestone branch in, tests on the result), merges the pull request with `gh pr merge --merge`, and records it under `landed`. Linear statuses for the plan's tickets move to done at the final merge to main, as today, not here: the work is not shipped until then.

`cairn milestone pr` opens the milestone pull request to main once every plan has landed or is held. Its body lists the plans landed with their pull requests, the plans held with the reason from their `--not-done`, and `Closes` lines for the tickets that landed. It is a draft when anything is held. The milestone's proofs run on the milestone branch before it opens, and their result is in the body.

### 5. The runner

`/cairn:milestone "<name>"` is the skill, and the session it runs in is the milestone session. After the brief is approved it loops:

1. `cairn milestone next --json` returns the plans that can start now (everything they start after has landed), up to `milestone.maxPlans` at once (default 2; each plan already runs up to `maxParallel` builders), and the plans that are ready to land.
2. For each plan to start: `cairn new <slug> --from milestone/<slug> --milestone <slug>`, then a background `claude -p "/cairn:new <EPIC>" --permission-mode auto --max-budget-usd <cap>` in the plan's worktree. The session is told it is one plan of a milestone run: build from the tickets, approve with `--brief`, and stop after `cairn pr open`.
3. When a background session exits, the milestone session is woken. It reads that plan's state: pull request open and not a draft means land it; a draft or a pause means hold it and say why; a crash with the plan mid-build means start it again once with `/cairn:resume <slug>`, then hold it.
4. When nothing is running and nothing can start, `cairn milestone pr`.

The milestone session holds no plan's detail in its context, only one line per plan from the CLI. The pane's Linear tab already draws the board with every plan's stage; it gains a milestone header with landed, running, queued and held counts.

Closing the milestone session stops the launching, not the plans already running. `/cairn:milestone "<name>"` again picks the run up from the record.

### 6. What is left out

- **Cloud sessions.** The runner starts local background sessions. A cloud runner is the same loop with a different start command, and waits until this has been used on a real milestone.
- **Budgets.** `--max-budget-usd` caps each plan; tying the number of plans at once to the weekly usage share waits for the plan-budgets work.
- **Editing a brief mid-run.** A ticket changed after approval pauses its plan. Changing the split of a running milestone means approving a new brief; plans already landed stay landed.
- **Milestones that span repos.**

## Build order

1. **0.28.0, brief and milestone branch.** The record, `cairn milestone new | approve | status | land | pr`, `approve prd --brief`, `cairn new --milestone`, and the procedure for running plans by hand in separate sessions. This is the release with the approval change, so its tests cover each refusal in section 3.
2. **0.29.0, the runner.** `cairn milestone next`, the `/cairn:milestone` loop that starts and watches background sessions, and the pane header.

## Verification

- Unit tests for the split and order (one plan per epic, order from epic links, a loop refused).
- Tests for `approve prd --brief`: accepted in the plain case; refused for a plan not in the brief, an unapproved or edited brief, an edited `prd.md`, a changed ticket text, and an extra ticket.
- A lifecycle test: two plans, the second after the first, land in order into the milestone branch in a throwaway repo; a held plan leaves the milestone pull request a draft.
- A live run on a small real milestone before 0.29.0 is called done.

## As built in 0.28.0

Where the build differs from the design above:

- **One command starts a plan.** There is no `cairn approve prd --brief`: the mod denies the model any `cairn … approve`, and a separate render-then-approve pair left a window to edit `prd.md` between the two. `cairn milestone start <plan>` does everything in one process: the plan's worktree, its issues and texts from the record, the PRD, and the approval (`via: "brief"`).
- **The record holds the ticket texts.** A plan's PRD is built from the texts the brief was approved with, not from a second read of Linear, so there is nothing to compare hashes against. A ticket edited after the approval reaches the run only through a new brief.
- **The brief lists every requirement.** Nobody reads a plan's PRD before it is approved, so the brief prints each ticket's requirement line, the same text the PRD will carry.
- **An open issue outside any epic is a plan of its own.** Grouping loose tickets into one plan could make two plans wait on each other.
- **The brief is approved in a terminal.** The pane and the approval menu learn about milestones with the runner.
- **Tickets move to Done when their plan lands.** A plan queues its Done statuses when its pull request merges, and here that merge is into the milestone branch. Whether they should wait for the merge to main is open.
- **No milestone-level proofs yet.** Each plan's proofs run in the plan, and each landing runs the tests on the plan merged with everything before it.

## First live run (2026-11-29)

A scratch milestone in the "cairn live check" Linear project: two epics, the second waiting on a sub-issue of the first, three tickets, MVP level, no proofs, in a throwaway private repo. Both plans were built in background sessions (`claude -p "/cairn:resume <plan>" --permission-mode auto --max-budget-usd 15`, this branch's plugin loaded with `--plugin-dir`).

| | Plan 1 | Plan 2 |
|---|---|---|
| Time | about 5.5 min | about 5 min |
| Cost | $5.16 | $4.94 |
| Permission prompts refused | none | none |
| Ended | pull request ready | pull request ready, plan closed |

The user's touches: one approval of the brief, one merge of the milestone pull request. Plan 2 started with plan 1's code in its worktree, and its PRD recorded the go-ahead for the blocker plan 1 had built.

Found and fixed:
- Landing merged right after pushing the merge check's commit, before GitHub had worked out whether the pull request could merge, and was refused as "not mergeable". Landing now waits for that answer and pins the merge to the commit it checked.
- Reading a real milestone first (Savvyling M2) showed the split made a second plan for an epic already being built, stopped the run for unspecced follow-up tickets, and failed an epic whose sub-issues were all done. All three are left out or skipped now.
- The landing message repeated the merge check's hint to merge by hand; the brief's last line was wrong for a single chain.

Found and not fixed:
- A session told to stop once its pull request opens never writes its record or closes. The session must run until `cairn next` has nothing more for it. The procedure says so; the runner's prompt must too.
- Tickets were Done in Linear when their plan landed, before the milestone merged to main.
- On a machine where another tool writes untracked files into a new worktree, the first task merge is refused over them.

## Next: the runner (0.29.0)

1. The brief is approved in the pane and the approval menu, as a PRD is. The terminal stays as the fallback. (Asked for by the user after approving the scratch brief in a terminal.)
2. `cairn milestone next`, and the `/cairn:milestone` loop that starts each plan's background session and lands it when the session exits.
3. The pane shows the run: landed, running, queued, held.

## As built in 0.29.0: the runner

- **The brief is approved in the approval menu.** A question tagged `[cairn:approve milestone <slug>]` goes through the mod's one approval path: the same checks as a PRD answer, a fresh one-time secret, then `cairn milestone approve <slug>` where the session is. The terminal command stays as the fallback.
- **`cairn milestone next`** says what to land, what to start (capped by `milestone.maxPlans`), what is building, held or waiting, and whether the run is done. It carries the command that runs a plan unattended, with the cap from `milestone.budgetUsd`.
- **`cairn milestone hold`** records a plan the run stopped moving: a session that ended twice with no pull request.
- **Landing queues Done in Linear** for a closed plan's tickets (the user's choice: Done when the tests pass and the pull request merges into the milestone branch). The milestone session sends them.
- **`procedures/milestone.md` is the loop**: land, start, run each plan's session in the background, end the turn, and carry on when a session exits. It keeps one line per plan.

Not built: the pane showing a run and its brief, and milestone-level proofs. Not yet run live: the loop as a whole (its steps each ran by hand in the first live run).

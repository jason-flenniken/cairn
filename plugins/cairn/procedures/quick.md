# Quick change

Take one small change that is not a bug from a stated intent to an open pull request: one task, one review, a short record. There is no PRD and no plan file. The user merging the pull request is the sign-off.

Templates live in `templates/`, next to this `procedures/` folder. Talk to the user per `references/reporting.md`. `cairn` is on PATH; if not, run `node "${CLAUDE_PLUGIN_ROOT}/dist/cairn.mjs"`.

A quick change is hands-off from the moment its plan exists (`references/autonomy.md`): nothing is asked and nothing waits until the pull request is open.

## 1. Check the stage
Run `cairn status --json`. Read the stage, the plan slug, and the track.
- No plan yet, or the status reports no plan: go to step 2.
- Track `quick` at stage `execute`: go to step 3 (step 4 when its task is already done).
- Track `quick` at stage `review`: go to step 5.
- Track `quick` at stage `ship`: go to step 6.
- Any other stage or track: say which and run `cairn next --json`. Stop this procedure.

**Done when:** you have routed to the matching step.

## 2. Check it is quick, then create the plan
Read the code the request touches yourself, with Grep and Read, for a few minutes at most; start no agent. A change is quick when all of these hold:
- It is not a bug with a failure to reproduce. That is `/cairn:fix`.
- It touches about 5 files and 150 lines at most, tests aside. The CLI checks this when the task merges.
- It touches no trust boundary: auth, money, deletes, migrations, a public API, untrusted input, personal data, a new dependency, model output, or shell commands and paths built from data.
- The request already says what the result is. Nothing is left that only the user can decide.

When one does not hold, say which in one line and follow `procedures/new.md` instead (a feature plan), or `procedures/fix.md` for a bug. Do not start a quick plan to see how it goes.

Write the intent: one or two sentences saying what changes and what must stay as it is. Pick a slug (lowercase words joined by hyphens). Run `cairn new <slug> --track quick --title "<the change>" --intent "<the intent>"`. It starts the plan in the build, on its own branch and worktree, with one task, `change`. When the repo has no `.cairn/config.json` yet, first detect the test command the way step 3 of `procedures/new.md` does, take the detection it would recommend, write and commit the config, and say in one line what it holds and that `/cairn:init` reviews it.

Tell the user the worktree path that `cairn new` printed, in one line. Do not switch into it with EnterWorktree. Stay at the repo root and run each later `cairn` command as `cd <plan worktree> && cairn <command>`.

**Done when:** `cairn status --json` shows track `quick` at stage execute, and the user has the worktree path.

## 3. Build the change
Follow `procedures/execute.md` for the task `change`, except its review: when the builder's `Next:` line names a task review, do not dispatch it; step 5 below reviews the change once, on the finished branch. The brief carries the intent and the size limit; the builder adds a test only where the change alters behavior that could break again.

**Done when:** `cairn task done change` exits 0 (step 4 when it refuses over size).

## 4. When the change grows
`cairn task done change` refuses when the change touched too many files or lines, and names `--call`.
- Every changed line serves the intent, and the size comes from something mechanical (a rename across callers, a generated file): run it again with `--call "<why the change needs this size>"`.
- Part of the change is not needed for the intent: send the builder back to the task once, with the limit as the target.
- The work turned out to need a decision the intent does not make, or a trust boundary: stop building. Record it with `cairn pr not-done "<what is left>" --why "bigger than a quick change; left for a feature plan"`, keep what is built narrow, and say so in the record. The user can run `cairn escalate` after reading the pull request; it turns this plan into a feature plan at the PRD stage and keeps the work.

**Done when:** `cairn task done change` exited 0, with a recorded call when a limit was passed. Then run `cairn advance`; the stage is review.

## 5. Review
Review the change once, exactly as step 6 of `procedures/fix.md` reviews a fix, with these differences: the task id is `change` wherever that step says `fix` (`cairn review record change <report path>`, `cairn task start change`, `cairn task brief change …`), the reviewer's prompt names the intent (`state.intent` in `cairn status --json`) where that step names the repro, and its `description` is "Review · change". A change that turns out to touch a trust boundary also gets the security reviewer, as that step says.

**Done when:** `cairn status --json` shows a review pass with `--blocking 0`, or the open findings are recorded as not done, and the stage is ship.

## 6. Record and open the pull request
Run `cd <plan worktree> && cairn step recording`. Write `docs/cairn/plans/<date>-<slug>/RECORD.md` from `templates/record-quick.md`: the four sections, in that order, 200 words at most. Then dispatch the `recorder` (`model: sonnet`, `description` "Record · changelog entry") with `RECORD.md`, the intent, and the plan log; it writes `changelog.md` in the same folder, one paragraph of at most 120 words. Commit both on the plan branch.

Then follow steps 8 and 9 of `procedures/fix.md` as written: open the pull request with `cairn pr open`, put its URL in the record, run the slow tests when the config sets them, run `cairn advance` to close the plan, run `cairn pr open` again, send the one short message, and end the turn.

**Done when:** the plan is closed, the pull request is open and updated, and the message is sent.

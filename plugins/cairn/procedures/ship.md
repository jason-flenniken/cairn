# Ship

Write the completion record, open the pull request, say so, and end the turn. The user's merge is the sign-off: there is no approval step here, and nothing in this procedure asks the user anything (`references/autonomy.md`).

Templates live in `templates/`, next to this `procedures/` folder (`${CLAUDE_PLUGIN_ROOT}/templates/record.md`). Talk to the user per `references/reporting.md`. `cairn` is on PATH; if not, run `node "${CLAUDE_PLUGIN_ROOT}/dist/cairn.mjs"`.

## At this level
Read `level` from `cairn status --json`; `references/levels.md` has the full table. 
- MVP: before dispatching the recorder in step 3, run `cd <plan worktree> && cairn test`. The record names each open failing test command (`knownFailures` in `cairn status --json`) with the hardening list. The record stays short.
- Standard: as written below.
- Polished: as written below. The captured learning is added when cairn has it.

## 1. Check
Run `cairn status --json`. The stage must be `ship`. Any other stage: say which and run `cairn next --json`. Stop this procedure.

When the plan has proofs (`cairn prove list`), review fixes may have changed the code since they ran. If the list shows any proof that is not `green`, run `cd <plan worktree> && cairn prove --unproven` once, in the background (Bash `run_in_background: true`). Do not sit waiting on it: go on with steps 2, 2a and 3 while it runs (the record and the changelog live in the plan folder, which a proof run does not count as code), and wait for its completion notice before step 4. Never wrap it in `timeout` or pipe it through `tail`: each proof's result is saved as soon as it ends, and a line per proof shows how far a run got, so a run cut off loses nothing it finished, and judge any screenshots again as in `procedures/verify.md` step 3a. When one proof fails, run that proof again by its id (`cairn prove <id>`) or `cairn prove --unproven`, never the whole set. A red proof, or a screenshot judged wrong, goes to one fix implementer, as in the review procedure, with two attempts; never fix the code yourself. One that is still red stays red: `cairn pr open` lists it under Not done and opens the pull request as a draft. Never edit or retire a proof.

**Done when:** the stage is `ship`, the verify and review evidence are recorded, and the proof run (when one was needed) is running in the background.

## 2. Tidy the follow-ups
A plan closes with at most 5 open recommended follow-ups from itself. Notes a pass moved out (`kind: moved`) don't count and are never dismissed or merged here: they are what the user asked to keep. Run `cairn suggest list --open --json` and look at the ones whose key starts with `<slug>:`.
- Group related ones into a high-level item (for example many missing-test notes become "add more detailed tests for the pane"): `cairn suggest merge <key> <key>... --area <a> --text "<high-level item>"`. The merged ones show as merged; the new item is the one left open.
- Duplicates: merge them too. Trivia: `cairn suggest resolve <key> --dismiss --note "<reason>"`.
- Hardening items (marked `[hardening]`) are not counted toward the 5 and are merged only with each other.
- On a plan with Linear issues: mark the few that must be fixed before the plan's milestone closes (a security or privacy hole, or behaviour that is broken for people) with `cairn suggest block <key>...`. They are filed into the milestone with the `blocks-milestone` label; every other follow-up goes to the follow-up project when `linear.followUpProject` is set. Mark sparingly: tests, tidy-ups, polish and docs never block.
- Keep a list of what was dropped (merged away or dismissed) for the record.
Follow-ups declined twice, or older than 60 days, expire on their own and need nothing.

**Done when:** at most 5 open follow-ups remain from this plan (`cairn close` refuses otherwise and names them).

## 2a. Propose review rules
When a review keeps flagging the same thing, the fix belongs at the source: a one-line rule in the repo's `REVIEW.md` that every later review reads. Draft at most 3, and none when nothing qualifies. Sources:
- the plan log (the `log` array in `state.json`): a class in the `fixing classes:` notes of two or more tasks, or in a task's notes and again in the branch review's evidence note (`fixed classes:`), which is a finding the branch review caught that a task review should have;
- this plan's follow-ups (`cairn suggest list --json`, keys starting with `<slug>:`, whose text starts with its class): a class logged two or more times;
- follow-ups dismissed by someone other than you (not the ones you dismissed while tidying in step 2), when the same kind was raised more than once: the rule says what not to flag.

A rule is a check an agent can act on, written about the project, not about this plan's code: "A new CLI command is listed in the CLI reference in the same change", not "the pane was buggy". Skip a rule `REVIEW.md` already states.

Do not ask about them and do not edit `REVIEW.md`. Give them to the recorder in step 3, which lists each in the record's Follow-ups as `Proposed review rule: <the rule> (why: <what happened>)`, so they are in the pull request. The user adds the ones they want to `REVIEW.md` after the merge, under `## Rules learned`.

**Done when:** the drafted rules (or none) are in hand for step 3.

## 3. Draft the record
Run `cd <plan worktree> && cairn step recording && cairn suggest list --open` in one call: the step keeps the pane from offering the record while it is written, and the list gives the count by area. Dispatch one `recorder` agent (`model: sonnet`, `description` "Record · completion and changelog"). It writes files itself, so keep the brief to paths and short lists: the plan worktree (it runs `cairn status --json` itself), the open follow-up counts, the list of dropped follow-ups, the proposed review rules from step 2a, and the paths to `prd.md`, `plan.md`, `decisions.md`, the evidence notes, the plan log (the `log` array in `state.json`), and `git log <base>..<plan-branch>`. Tell it that what was not done is printed by `cairn pr body` (its Not done list), and to put it in Follow-ups. It writes `docs/cairn/plans/<date>-<slug>/RECORD.md` from the record template in at most 600 words, Findings included, and then, in the same dispatch, the changelog entry (one dispatch, not two). The entry is `docs/cairn/plans/<date>-<slug>/changelog.md`: one paragraph of at most 120 words covering what was built, why, and the big rocks (API, data model, security or dependency changes a developer must know). Check both with `wc -w`, then commit `RECORD.md` and `changelog.md` on the plan branch, so both are in the pull request. After the merge the entry belongs to the user: cairn reads it and never rewrites it.

**The visual brief, when the plan was approved from one** (`visual.on` is true and `visual.page` is set in the status): in the same message as the recorder, dispatch one `visual-writer` (`model: sonnet`, `description` "Record · what was built") with paths: the plan worktree, the plan folder, `prd.md`, `decisions.md` and the base branch. Say the build is over. It writes `visual-built.yaml` and updates the page, and `cairn pr open` commits both. Tell the recorder the page's path, for the record's Links. When it cannot, go on: the page stays as it was approved, and nothing waits on it.

**Done when:** `RECORD.md` exists with every template heading and is within 600 words (`wc -w`), and `changelog.md` exists, is at most 120 words, and is committed.

## 4. Open the pull request
When a proof run from step 1 is still going, wait for its completion notice and judge its screenshots first. Then run `cd <plan worktree> && cairn step opening-pr && cairn pr open` in one call. The CLI pushes the plan branch and opens the pull request, or updates the one that is open. Its body (what was built, what is done, the calls made for the user, what is not done) and whether it is a draft come from what the CLI recorded. Never write the body by hand and never pass draft or ready yourself. When it refuses, do what it names and run it again.

On a plan with Linear issues the body carries a `Closes SAV-n` line for each ticket the plan built, and Linear moves those to Done when the pull request merges. The CLI writes them on every run and keeps anything the user added to the body, so never add them by hand.

Put the PR URL into the record's Links section and commit it on the plan branch. The next push carries it.

**Done when:** `cairn pr open` printed the PR URL, and `RECORD.md` links to it.

## 4a. Run the slow tests
Skip this step when `.cairn/config.json` sets no `testSlow`. Otherwise this is the one full run of that suite, on the finished code: the pull request is a draft until it is green.

1. Run `cd <plan worktree> && cairn merge-check`, so the run covers the base as it is now. Handle a refusal as step 1 of the Merge section below does.
2. Run `cd <plan worktree> && cairn test --slow` with Bash `run_in_background: true` and end the turn; its result wakes you. It runs in a worktree of its own with a fresh local stack, goes through every step whatever fails, and tries each failed file once more on the same code. It runs nothing when the plan changed nothing the suite covers. When it says it did not start, fix what it names and start it again.
3. **Green, or not needed:** run `cairn pr open` again. It marks the pull request ready when nothing else is open. Go to step 5.
4. **Red:** fix everything it lists in one go. Dispatch one `implementer` (`model: sonnet`, `description` "Fix · slow tests") on the plan worktree. Its prompt names the plugin root, the plan worktree, the failed files, the path after "Full output:" and a report path in the work folder. Say that this is not a task: it works on the plan branch, fixes the cause, runs only the failed files by name, and commits. When its fix touches auth, money, deletes, migrations, a public API or personal data, have one `security-reviewer` (`model: sonnet`) read that diff, and fix what blocks. Then run `cd <plan worktree> && cairn test`, then `cairn prove --unproven` in the background when the plan has proofs (the fix made their results out of date), and once it is back `cairn test --slow` in the background again. This time it runs only the files that failed and the test files the fix changed, never the whole suite: the pull request says so, and the repo's own CI is where a full run comes next.
5. **Still red after two fixes** (the second one tier up, `opus`): run `cairn pr open` again, which lists what fails under Not done and keeps the draft, and go to step 5 with `cairn advance --not-done "<what still fails; what was tried; the fix you propose>"`.

At MVP a red run is not fixed: run `cairn pr open` again, which lists it, and go on.

Never pass `--fresh` to get a second full run after a fix. It is for a user who asks for one.

**Done when:** the slow tests are green or not needed, or what fails is on the pull request, and `cairn pr open` ran after the last run.

## 5. Advance and wait
Run `cd <plan worktree> && cairn advance`. On a plan with Linear issues, use `cairn advance --pr <PR URL>`, so the pull request link goes in the comment on each issue. When the output says Linear updates are queued, dispatch the `linear-sender` agent in the background and carry on, unless a `linear-sender` is already running.

Then go straight on: `cairn next --json` names `procedures/learn.md`, which closes the plan and sends the one short message. Do not end the turn here.

**Done when:** the stage is `learn` (a fix plan is `closed`).

## Merge (after the PR is open)
The plan is closed and the run is waiting on the user; what they say next decides what happens. Run `cairn status --json` first: it shows whether the pull request is still open or was merged elsewhere (in GitHub, say).

**"merge"** (or "merge it"): the reply is the sign-off.
1. Run `cd <plan worktree> && cairn merge-check`. It fetches the base, merges the base in when it moved, and runs the tests on the merged tree. It asks for no approval. On success it prints the HEAD it checked: keep that sha for step 3. On a refusal:
   - **The base conflicts with the branch:** the merge was aborted and nothing changed. (A conflict only in `docs/cairn/OVERVIEW.md` never gets here: `merge-check` regenerates that file and finishes the merge itself.) Dispatch one `implementer` (`model: sonnet`, `description` "Fix · merge conflict") on the plan worktree to merge the base in, resolve the conflicts, run the tests and commit; its prompt names the plugin root, the plan worktree and a report path in the work folder. Tell it plainly that this is not a task: it works on the plan branch in the plan worktree, and may resolve conflicts under `docs/cairn/` by keeping both sides' entries. Then run `cairn merge-check` again.
   - **Tests fail with the base merged in:** the clean merge stays. Dispatch one `implementer` (`model: sonnet`, `description` "Fix · after merging the base") on the plan worktree, giving it the repo's test command (from `.cairn/config.json`) and a report path in the work folder; it fixes, adds a test when the failure shows behavior no test pinned, and commits. Then run `cairn merge-check` again. After two fix attempts, say in one line why the merge is not safe, and stop. That is a report, not a question.
   - **The fetch failed:** retry once. When it fails again, say why in one line and stop.
2. Push the plan branch (`git push origin <state.branch>` from the plan worktree), so the pull request holds exactly what was checked.
3. When the pull request is a draft, mark it ready first (`gh pr ready <PR URL>`): the user's "merge" is the sign-off for what the draft lists. Then run `gh pr merge <PR URL> --merge --match-head-commit <sha>`, with the sha `cairn merge-check` printed, so GitHub merges exactly what was checked. If the repo disallows merge commits, use the method it allows (`--squash` or `--rebase`) with the same flag. If it fails (checks pending, the head moved, no access), say why in one line; when the branch moved, run step 1 again.
4. The plan is already closed, so nothing else closes. Tell the user in one line that it is merged.
5. On a plan with Linear issues, check its tickets: follow `procedures/linear-settle.md` (it dispatches the `linear-sender` in the background and waits on nothing). When it returns, say the outcome in one line: "Merged. SAV-287, 288 and 289 are Done."

**Notes** ("send back: …", or any request to change something): this is new input, and the run goes hands-off again.
1. Dispatch one `implementer` (`model: sonnet`, `description` "Fix · send-back notes") on the plan worktree itself, committing on the plan branch. Its prompt names the plugin root, the plan worktree, the user's notes word for word, and a report path in the work folder; tell it to add a test for each change in behavior, and none for copy, naming or docs. Then run `cd <plan worktree> && cairn test`. Allow two attempts (`references/autonomy.md`); what is still red stays on the pull request as Not done.
2. When the notes change a requirement or need more than a fix, a re-plan is not possible after ship. Say so in one line and start a follow-on plan (`/cairn:new`, with `--after <slug>` when it builds on this branch). Do not edit the PRD of a closed plan.
3. Update the record's Findings, commit (the visual brief is not judged again: it shows the build as it was first delivered), run `cairn pr open` again to update the same pull request, send the same short message as `procedures/learn.md` step 5, and end the turn.

**Merged or closed in GitHub** (the user says so, or cairn's message about it arrives): the same ending as "merge". Run `cd <plan worktree> && cairn next --json` and follow what it names, which checks the plan's Linear tickets. After a close without a merge, say in one line that the work is still on its branch and the tickets went back to Todo.

**Anything else** (a question about the pull request, "not yet", "I'll merge it myself"): answer in a line, and stop. The plan stays "PR open" until it merges. Merging it in GitHub needs nothing more from the user: the tickets close by themselves, and cairn checks them the next time it runs.

**Done when:** the PR is merged (`gh pr view <PR URL> --json state` says `MERGED`), or the user said they will merge it, or the notes were handled and the pull request updated; and on a plan with Linear issues the ticket check was dispatched.

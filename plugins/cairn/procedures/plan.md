# Plan

Have the approved PRD turned into proofs (the runnable end state) and phases of vertical tasks, loaded, seen failing, and locked, with no stop: the user approved the PRD, and the run is hands-off from there (`references/autonomy.md`). The main thread routes; the proof-writer and the plan-writer hold the documents.

Talk to the user per `references/reporting.md`. `cairn` is on PATH; if not, run `node "${CLAUDE_PLUGIN_ROOT}/dist/cairn.mjs"`.

**Nothing is asked here.** A question the proof-writer, the plan-writer or the plan-reviewer raises "for the user" is decided by you, from the PRD and `decisions.md`, and recorded: `cd <plan worktree> && cairn decide "Assumed: <question>" "<answer>" --why "<why, and why it is easy to undo>"`. The pull request lists these under "Calls made for you". The writer gets the answer by SendMessage, or a fresh one with the same paths when it has ended.

## At this level
Read `level` from `cairn status --json`; `references/levels.md` has the full table. 
- Proofs: write them in step 3 and load them in step 3a whenever `cairn status --json` shows `state.endProofs.required` (a Polished plan). Otherwise skip them. A user who wants proofs raises the level to Polished before any task starts (`references/levels.md`); a plan that loads `proofs.md` enforces them from then on.
- MVP: few, large vertical tasks, usually one phase, no Test cases lists; risky tasks still get `risky: true`, and the writer files the areas it leaves untested with `cairn suggest add --kind hardening --area tests --from plan --where <glob> --text "<what to cover and why>"`. Tell the writer the level in the brief; it holds the rules.
- Standard: as written below.
- Polished: every task lists Test cases, each naming the failure mode it pins, and step 4 runs the `plan-reviewer` fresh read.
- A level raised after the plan was loaded: run the plan again at the new level (`cairn plan load --replan --call "<why>"`).

## 1. Check
Run `cairn status --json`. The stage must be `plan`. Any other stage: say which and run `cairn next --json`. Stop this procedure.

**Done when:** the stage is `plan`. If `plan.md` exists, step 3 is a revision: brief a writer to revise it.

## 2. Explore
Dispatch `researcher` agents (`model: sonnet`, `description` "Check · <area> research") in parallel, split by area the PRD touches. Each gets its area, questions about it that you draw from the PRD (which interfaces exist, who calls them, how the area is tested), and `research/<area>.md` in the work folder (`<plan worktree>/.cairn/work/<slug>/`) to write to. Do not send the path to `prd.md` or say what is being built: the researcher reports what the code does today. Each writes: existing modules and their interfaces, the patterns in use, and the test layout and runner, with `path:line` evidence. Which files change and what to refactor first is the plan-writer's call. You do not read those files; the plan-writer does. Read only the short returns.

**Done when:** every researcher returned and you hold the paths of their files.

## 3. Write the proofs and the plan, side by side
The two writers work from the PRD and the research, not from each other's file: proofs and tasks both point at the PRD's requirement ids. Dispatch them in the same message, together with one `cd <plan worktree> && cairn step drafting` (so the pane shows the plan is being written). Without proofs (see "At this level"), dispatch only the plan-writer, and it loads with plain `cairn plan load`.

- **The `proof-writer` agent** (`model: sonnet`, effort medium; `opus` and effort high at Polished; `description` "Build · proofs"), with paths only: the plan folder, the plan worktree, the research files, `.cairn/config.json`, and the template `${CLAUDE_PLUGIN_ROOT}/templates/proofs.md`. It writes the proof code (committed on the plan branch) and `proofs.md`, loads them alone with `cairn prove load`, runs `cairn prove` to see each one fail for the right reason, fixes the ones that don't, and returns at most 8 lines. UI proofs judge screenshots against a written look, or against a mockup when the PRD or the decisions point at one.
- **The `plan-writer` agent** (`model: opus`, `description` "Build · plan"), with a brief of paths, no pasted content: the plan folder, `prd.md`, `decisions.md`, the research files, `issues/` when `state.linear` is set, the level, `foundational` when the status shows it, and the template `${CLAUDE_PLUGIN_ROOT}/templates/plan.md`. With proofs, tell it to load with `cairn plan load --plan-only`: `proofs.md` may still be half written. The writer follows the slicing rules (its own prompt holds them), writes `plan.md`, loads it and fixes its refusals, and returns at most 10 lines: the phases and task count, the longest-chain line `plan load` printed, the `Opus builds:` line when it printed one, any warning about other plans, questions it needs decided, and the path. When `prd.md` has `## Approach`, the user approved it and the plan follows it: record each `Departs from the approach:` line it returns with `cd <plan worktree> && cairn decide "Departs from the approach: <what the PRD says>" "<what the plan does>" --why "<reason>"`, and the pull request lists it.

You never edit `plan.md` yourself, nor `proofs.md`. When the longest chain is over half the tasks, send the plan-writer one line asking for a contract-first split, and let it reload. When its return carries a `Chained steps:` line with no reason beside it, send it back once: fold those steps into one task, or cut them so they run side by side. Decide each writer's questions yourself, record each with `cairn decide "Assumed: …"`, and send the answers back with SendMessage (or a fresh writer of the same role with the same paths, when it has ended).

At Polished, do step 4 (the fresh read) as soon as the plan-writer returns, while the proof-writer is still working: the plan has to be settled before tasks start from it.

**Start the first tasks as soon as the plan is settled.** Do not wait for the proof-writer: it usually takes far longer than the plan-writer. Once the plan-writer's last load exited 0, its questions are decided and sent back, any send-back above has been reloaded, and (at Polished) the fresh read is applied, its load ends with "start the first tasks now". Run `cd <plan worktree> && cairn task start --ready` and dispatch an implementer for each `Start:` line, exactly as `procedures/execute.md` step 2 does. They build while the proofs are written and seen failing. Their briefs say the proofs are not written yet; the lock in step 6 rewrites each brief with its proofs. Nothing merges yet: `cairn task merge` refuses until the advance in step 6 locks the proofs, so a builder that finishes early is reviewed as usual and waits at the merge. From here on, do not change a started task's scope or blockers in `plan.md`: the reload refuses it. On a host that runs one agent at a time, skip this paragraph.

On a host that runs one agent at a time (`references/hosts.md`), run the proof-writer first, then the plan-writer, with the same briefs.

**Done when:** both writers returned, every question they raised is decided, the plan-writer's load exited 0, and the first ready tasks are building.

## 3a. Load both, and see the proofs fail
Only with proofs. Run `cd <plan worktree> && cairn plan load`. It loads `plan.md` and `proofs.md` together and keeps what each proof's runs showed. A refusal about `plan.md` goes to the plan-writer, and one about `proofs.md` or a proof file goes to the proof-writer (SendMessage, or a fresh one with the same paths); each fixes it and reloads.

**More tasks may be ready.** The tasks started in step 3 keep building. When this load ends with "start the first tasks now", run `cd <plan worktree> && cairn task start --ready` again, in the same message as the next command here, and dispatch an implementer for each new `Start:` line; one that finished is waiting at its merge. On a host that runs one agent at a time, skip this paragraph.

Then run `cairn prove` in the background (Bash `run_in_background: true`) and wait for it: a proof already seen failing on the same files is not run again, so it usually reports nothing to run. When it ran a proof that fails for the wrong reason, or passes, send that to the proof-writer to fix, then load and run again. `cairn advance` refuses until each new proof has been seen failing (a guard, `expect: pass`, has been seen passing).

**Done when:** `cairn plan load` exited 0 with both files, and `cairn prove list` shows no proof as `not run`.

## 4. Fresh read (Polished)
Standard and MVP skip this step. At Polished: run `cd <plan worktree> && cairn step checking`, sent in the same message as the dispatch of `plan-reviewer` (`model: sonnet`, `description` "Review · plan") with the paths to `prd.md` and `plan.md` and the report path `<work folder>/reports/plan-review.md`. It ends with the counts, the questions for the user and the report path. Send that report path to the writer with SendMessage: it applies the answered and minor items, reloads, and returns only what is for the user. Decide those yourself, record each as `Assumed:`, send the answers to the writer, and confirm its reload exited 0.

**Done when:** the writer's reload succeeded after the review, or the level skips the step.

## 5. Put the plan in Linear: decide it
Only when `.cairn/config.json` has a `linear` block, `cairn status --json` shows no `state.linear`, and the plan is not a pass (`state.source` is not `notes`; a pass stays out of Linear, and only its moved-out notes are filed there). Nobody is asked. A repo with a `linear` block wants its plans in Linear, but `cairn linear publish` needs a project name and the config holds none. Take it from the request or `decisions.md` when they name one.
- A project is named: record `cd <plan worktree> && cairn decide "Assumed: put this plan in Linear" "yes, in <project>" --why "the repo has a linear block in .cairn/config.json"`, then run `cd <plan worktree> && cairn linear publish --project "<project>"`. Then dispatch the `linear-sender` agent (`model: haiku`, `description` "Record · Linear tickets"; only when none is already running, else wait for it first) with the plan worktree path and the plugin root; it files the epic, then the tickets under it, then the blocked-by links between them, following `procedures/linear-sync.md`. Wait for it here: the plan's tickets need their keys. From then on the plan moves its tickets like one pulled in from Linear.
- No project is named: record `cairn decide "Assumed: leave this plan out of Linear" "no project named" --why "the config has a linear block but names no project; cairn linear publish can file it later"` and go on.
- Either way the pull request says so, under "Calls made for you".

**Done when:** the call is recorded, and when it was yes the epic and tickets are filed.

## 6. Advance
Run `cairn status --json` and check there are no warnings about `plan.md`. If `plan.md` or `proofs.md` changed since loading, run `cd <plan worktree> && cairn plan load` yourself (the full load: a writer's reload may be plan-only) and check again; send a refusal to the writer whose file it names.

Then run `cairn advance`. It locks the plan and the proofs; there is no approval. It brings the locked proof files into the worktree of each task that already started, rewrites its brief with its proofs, and names any it could not update. Send each builder still running one line with SendMessage: its brief now lists its proofs, so read the brief's proofs section again and run them before reporting. Tell the user in one line that the plan is loaded (the phases and task count) and the build is running. Do not ask for anything and do not wait.

**Done when:** the stage is `execute`. Then run `cairn next --json`. Follow the procedure it names.

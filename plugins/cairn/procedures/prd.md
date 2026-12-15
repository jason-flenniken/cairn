# PRD

Have the PRD written from the decisions, have a fresh agent read it cold, then stop for the user to approve it. This is the only approval of the run: after it, cairn is hands-off until the pull request is open. The user is the one who approves; the fresh read checks that the PRD stands on its own. The main thread interviews and routes; the writer holds the document.

Talk to the user per `references/reporting.md`. `cairn` is on PATH; if not, run `node "${CLAUDE_PLUGIN_ROOT}/dist/cairn.mjs"`.

**No new questions.** The one round of questions was asked in discover. Here, a guess nobody answered is not asked: it becomes an `Assumed:` line in the PRD (under `## Assumptions`) and a decision, `cd <plan worktree> && cairn decide "Assumed: <question>" "<answer>" --why "<why, and why it is easy to undo>"`, so the user sees it when approving. The only question left is the approval itself (step 3).

## At this level
Read `level` from `cairn status --json`; `references/levels.md` has the full table. 
- MVP and Standard: a thin PRD (the writer knows the shape). Skip step 2b (builder check).
- Polished: as written below; the writer also adds acceptance examples (Given / When / Then) for every conditional requirement.
- Tell the writer the level in the brief, and whether the visual brief is on (`visual.on` in the status). It is off unless the user asked for it; step 2c runs only when it is on.

## 1. Check
Run `cairn status --json`. The stage must be `prd`. Any other stage: say which and run `cairn next --json`. Stop this procedure.

**Done when:** the stage is `prd`. If `prd.md` already exists, step 2 is a revision: brief a writer to revise it from the new decisions.

## 1a. From the tickets (only when discover built from them)
When `state.linear.spec.ok` and `decisions.md` records "Spec from tickets" as "Build from the tickets": run `cd <plan worktree> && cairn step drafting && cairn linear prd` in one call. It writes `prd.md` from the tickets with no model: the epic's Goal, In scope and Out of scope become the Problem, Solution and Non-goals, each sub-issue one requirement tagged with its key, and the recorded "Not taken" and "Outside blocker" decisions their sections. Skip step 2. Step 2b runs as written, except that the writer it reports to is a fresh `prd-writer` with `model: sonnet`, told the PRD was built from the tickets in `issues/` and to keep every requirement's `[KEY]` tag; the tickets stand in for the read-back card. Below Polished, skip 2b as usual. A refusal from `cairn linear prd` names why; when the tickets turn out not to be specced, carry on from step 2.

With the visual brief on, the tickets hold no approach: dispatch one `prd-writer` (`model: sonnet`, `description` "Build · approach") with the plan folder, the research files and the repo path, asking for the approach only, before step 2b.

**Done when:** `prd.md` exists, built from the tickets. Go to step 2b at Polished, or to step 2c below it.

## 1b. From notes (only on a pass)
When `cairn status --json` shows `state.source` as `notes` (a plan started by `/cairn:pass`), the user's notes are the source: there was no discover. Run `cd <plan worktree> && cairn step drafting`, sent in the same message as the dispatch of one `prd-writer` agent (`model: opus`, `description` "Build · notes list") with paths only: the plan folder, `notes.md` in it, `decisions.md`, the repo path, `docs/cairn/product/PRD.md` when it exists, the level, and the template `${CLAUDE_PLUGIN_ROOT}/templates/prd.md`. Tell it this is a pass over the user's notes. Its prompt says how to sort them. Skip steps 2 and 2b.

At step 3, present the list instead of the usual summary: how many notes became bugs, changes, and moved out; each moved-out note in one line with why it is too big; and every `Assumed:` line (the writer's reading of an unclear note). The user approves or revises that list.

After the approval (step 4), before `cairn advance`, file each line under `## Moved out` as a follow-up: `cd <plan worktree> && cairn suggest add --kind moved --area ux --text "<the note>"` (another area when the note is plainly about tests, security, performance, quality or docs). Moved notes never count toward the close limit and never expire. In a repo set up for Linear they become Linear issues when the pass closes; otherwise they stay in cairn's follow-ups. Say in one line how many were moved out and where they go.

**Done when:** `prd.md` exists, written from the notes. Go to step 2c.

## 2. Brief the writer
Run `cd <plan worktree> && cairn step drafting` (so the pane does not offer the PRD for approval while it is written), sent in the same message as the dispatch of the `prd-writer` agent (`model: opus`, `description` "Build · PRD") with a brief of paths, no pasted content: the plan folder (`docs/cairn/plans/<date>-<slug>/` in the plan worktree), `decisions.md`, the research files in the work folder (`research/*.md`), `issues/` when `state.linear` is set, `docs/cairn/product/PRD.md` when it exists, the level, and the template `${CLAUDE_PLUGIN_ROOT}/templates/prd.md`. The writer reads them, writes `prd.md`, and returns at most 10 lines: a summary, any questions for the user, and the path.

You never edit `prd.md` yourself. The writer settles anything it lacks by taking the default easiest to undo and writing it under `## Assumptions`; run `cairn decide "Assumed: …"` for each line it lists.

**Done when:** the writer returned and every `Assumed:` line it added is recorded.

## 2b. Builder check
Run `cd <plan worktree> && cairn step checking`, sent in the same message as the dispatch of one `prd-checker` agent (`model: sonnet`, `description` "Review · PRD") with only the path to `prd.md`, the repo path, and the report path `<work folder>/reports/prd-check.md` (`<plan worktree>/.cairn/work/<slug>/`). Never give it `decisions.md`, the read-back card, or a summary: the PRD has to stand on its own, and a reader who knows the backstory cannot tell you whether it does.

It ends with the counts, the questions for the user, and the report path. Send that report path to the writer with SendMessage, together with the path of the read-back card (the `Read-back` decision in `decisions.md`): the writer applies the answered and minor items, compares the checker's restatement with the card, and settles what was for the user as `Assumed:` lines. Record each: `cairn decide "Assumed: <guess>" "<answer>" --why "PRD builder check"`.

Every guess the writer set aside gets a one-line reason: `cairn decide "Set aside: <guess>" "<reason>" --why "PRD builder check"`.

**Done when:** every guess is fixed in `prd.md`, recorded as an Assumed decision, or set aside with a reason, and the writer reports the restatement matches the card.

## 2c. Draw it (only with the visual brief on)
Skip this step when `visual.on` is false. Run `cd <plan worktree> && cairn step drawing`, sent in the same message as the dispatch of one `visual-writer` agent (`model: sonnet`, `description` "Build · visual brief") with paths only: the plan worktree, the plan folder in it, `prd.md`, `decisions.md` and the research files. It writes `visual.yaml` and runs `cairn visual build`, which refuses a page that leaves out a requirement or does not match `prd.md`.
- A hole it found in the PRD: send it to the `prd-writer` to settle (an `Assumed:` line or a clearer requirement, recorded as usual), then have the `visual-writer` build again. Do this once: a hole named after that goes to the user at step 3, in one line, and does not hold the approval.
- It could not build the page: dispatch a fresh one once, with what the refusal said. When that one fails too, run `cd <plan worktree> && cairn visual off --note "<why>"`, say in one line at step 3 that there is no visual brief and why, and go on: the PRD can always be approved from its text.

Any later edit to `prd.md` makes the page out of date, and the approval waits until it is built again.

**Done when:** `cairn visual build` exited 0, or the visual brief is off.

## 3. Stop for approval
Run `cd <plan worktree> && cairn step approving && cairn status --json` in one call; the pane offers the PRD for approval from here on. With the visual brief on, start with the page: its full path (`visual.page` in the status) on a line of its own, its private copy's link under it when `visual.copy.url` is set (when `visual.copy.due` is true, follow `references/visual-copy.md` first), and that feedback can name the numbers on it. Say when it holds something to decide, and that approving takes the recommended option. Then present about four lines from the writer's summary: the problem, the solution, the number of requirements, and the sharpest non-goal. The pane shows the document; do not read it into your context. Then list every `Assumed:` line the PRD carries, one line each ("Assumed (N): …"), so the user can change any of them under Revise. When step 2b set guesses aside, add `Set aside from the builder check (N):` with each guess and its reason on its own line, those touching the success answer or a non-goal first.

Say plainly that after the approval the run is hands-off: cairn will not ask anything again until the pull request is open, unless the tickets or the goal change. Then read `modActive` and ask right away, in the same turn. The pane shows Approve as well; one click in either place is enough, and it closes the other.
- True: ask with AskUserQuestion, one question. The question text includes `[cairn:approve prd <slug>]`, with the plan slug from the status output. Options:
  - Approve (Recommended)
  - Revise: run `cd <plan worktree> && cairn step drafting`, ask what to change, send it to a fresh `prd-writer` with the same paths (never resume the writer after the user was asked something), and return to step 2c. Notes that name a number come from the visual brief: before the writer changes anything, `cd <plan worktree> && cairn visual` lists what each number stands for; pass the writer the item's words and requirement ids, never the bare number. An option picked on the page replaces its `Assumed:` line, recorded with `cairn decide` as the user's answer
  - Pause: go to the pause procedure
  - Show me visually (only while the visual brief is off, unless it was turned off because the page could not be built): take the Visual path below
- False: the mod can't record a menu answer. Tell the user to run, in their own terminal, the full command `cd <planWorktree> && <plugin root>/cli/bin/cairn approve prd --human` (fill in `planWorktree` from `cairn status --json` and the plugin root, real paths, so it runs as printed), then wait for them to say it's done (the command asks them to press Enter).

**No answer:** the question closes by itself after 50 minutes, and a dialog can also answer itself while the user is away. Neither approves anything. Do not ask again: say in one or two lines that the PRD still waits, and that they can press Approve in the pane, run `/cairn-approve`, or reply "approve", "revise: <what to change>" or "pause". Then end your turn. The step `approving` stays set meanwhile.

When the next message or wake arrives, run `cairn status --json` before anything else. A reply that only says "approve", a pane press and `/cairn-approve` record the approval by themselves: when `state.approvals.prd` is there and `ready` is not, say it is approved and go on to step 4. Otherwise "revise: …" takes the Revise path, "pause" the Pause path and "show me visually" the Visual path, all without the menu. When the reply approves, in whatever words, and `ready` is still there, the approval was not recorded: ask the tagged question again, and its answer records it.

**Visual path:** run `cd <plan worktree> && cairn visual on && cairn step drafting`. When the work folder has no codebase research (a plan built from tickets, or a pass), dispatch one `researcher` first, as discover's step 2 describes. Then dispatch one `prd-writer` (`model: sonnet`, `description` "Build · approach") for the approach only, go through step 2c, and return to step 3.

Do not approve on the user's behalf.

**Done when:** the PRD approval is recorded, or the user said the terminal approval ran.

## 4. Confirm and advance
Run `cairn status --json` and check that the PRD approval is recorded. If it is not, say what the menu outcome or the terminal output reported, send what it names (a missing section, or an open `- [ ]` question) to the writer, tell the user what changed, and return to step 2c.

Once the approval is recorded, run `cairn advance`. Tell the user in one line that the run is hands-off from here and ends in a pull request.

**Done when:** the stage is `plan`. Then run `cairn next --json`. Follow the procedure it names.

## Tickets edited after the approval
For the build, not for this stage: ticket text in Linear changed after the PRD was approved (`procedures/phase-end.md` sends you here), or the user asked in the chat for a change to what is being built. First check whether a requirement no longer matches. When none does, say so in one line and carry on: there is nothing to approve.

The user is asked once, and that answer is the approval. Never ask whether to take the edits in and then ask for the PRD approval as well.
1. Keep the build moving: start every ready task the edits do not touch (`procedures/execute.md`) before you ask.
2. Copy the approved `prd.md` to `<work folder>/prd.approved.md`. Then have one fresh `prd-writer` (`model: sonnet`, `description` "Build · PRD edits") make all the edits in one write: give it the paths of `prd.md` and the changed `issues/<KEY>.md` files, or the user's own words, and tell it to change only the requirements they touch and to leave no open question. Do not touch `prd.md` again before the answer: an approval covers the exact text it was given for.
3. Ask one AskUserQuestion. Its text lists each difference in one line ("<KEY>: was …, now …"), says in one line what it adds to the build, and includes `[cairn:approve prd <slug>]`. Options:
   - Approve the changes (Recommended)
   - Keep the approved PRD
4. Approved: check with `cairn status --json` that `ready` is gone. Re-plan only what the edits touch (the `plan-writer` edits `plan.md` and runs `cd <plan worktree> && cairn plan load --replan --call "<what changed in the tickets>"`), then run `cairn next --json` and follow it.
5. Kept, or no answer: put the copy back over `prd.md` byte for byte, so the approved PRD is in force again, and record it: `cd <plan worktree> && cairn decide "Ticket edits left out: <KEYs>" "<each difference in a few words>" --why "<the user kept the approved PRD, or nobody answered>"`. The pull request lists it. Go on with the build, and never ask again about the same edits.

For ticket edits, do not ask at all, and take step 5 with the edits left out, when the plan belongs to a milestone run (`state.milestone` is set: its sessions have nobody to answer) or when `modActive` is false (no menu can record the answer). For a change the user asked for in the chat with `modActive` false, give them the terminal command from step 3 of this procedure in place of the menu, and keep building what the change does not touch.

**Done when:** the edits are approved and planned, or the approved PRD is back and the decision is recorded.

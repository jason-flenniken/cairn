# New plan

Start a feature plan: title, slug, repo config, branch and worktree. Then continue into discover.

Templates live in `templates/`, next to this `procedures/` folder (`${CLAUDE_PLUGIN_ROOT}/templates/<file>`). Talk to the user per `references/reporting.md`. `cairn` is on PATH; if not, run `node "${CLAUDE_PLUGIN_ROOT}/dist/cairn.mjs"`.

## Nothing before the plan exists
Until `cairn new` has exited 0, run only steps 1 to 5 (and 2a with `--from-linear`), in order. Apart from step 1a's short read to size the work, that means no reading of documents the arguments point at, no research, no agents, no edits, no tests, no brainstorming and no Claude Code plan-mode planning. The arguments are the plan's description, even when they ask to read, discuss or brainstorm something: take the title from them and hand them on to discover, whose interview and research are where that discussion happens (discover reads the documents they name). The level question (step 4) is always asked for a feature plan; the CLI refuses to create one without the answer. Several clear tickets are built as a batch instead, which asks nothing (step 2a).

If the session is in plan mode, say in one line that cairn writes the plan itself and ask the user to leave plan mode (shift+tab), then continue.

## 1. Check
Run `cairn status --json`.
- On a plan branch (one that holds `docs/cairn/plans/<date>-<slug>/state.json`, such as `feature/<slug>`, `fix/<slug>`, or `task/<slug>/<task>`), tell the user a plan is already active, name it, and stop. Offer `/cairn:next` to continue it.
- On any other branch, continue.

When `cairn next --json` outside a plan has `settle`, plans merged or closed and their Linear tickets have not been checked since: follow `procedures/linear-settle.md` (it runs in the background), and go on with the new plan.

**Done when:** you know the session is on a non-plan branch (main or similar).

## 1a. Size the work
Skip this step with `--from-linear` or `--after`, or when the arguments already say which kind of plan this is.

Otherwise read the code the request touches yourself, with Grep and Read, for a few minutes at most, only to judge how big the work is. Start no agent, and do not open documents the arguments point at: that is discover's job. Then pick the smallest route that holds the work:
- **Quick change:** not a bug; about 5 files and 150 lines at most, tests aside; no trust boundary (auth, money, deletes, migrations, a public API, untrusted input, personal data, a new dependency, model output, shell commands or paths built from data); and the request already says what the result is.
- **Fix:** a bug with a failure that can be reproduced.
- **Feature plan:** everything else, and anything you are unsure about.

Ask once with AskUserQuestion, "Which route should this take?", with your pick first and marked "(Recommended)", and one line of reason in its description naming the files you found. The user's answer decides.
- Quick change: follow `procedures/quick.md` from its step 2 and stop this procedure.
- Fix: follow `procedures/fix.md` from its step 2 and stop this procedure.
- Feature plan: continue with step 2.

**Done when:** the user picked a route, or the step was skipped.

## 2. Title and slug
When the arguments hold `--from-linear <selection>`, do step 2a first and take the title and slug from it.

Arguments that are only a Linear selection mean the same thing with no flag: an issue key with the team key from `.cairn/config.json` `linear.team` (`SAV-100`, any case), a comma list of keys, a Linear issue URL (`https://linear.app/<workspace>/issue/SAV-100/…`, use its key), `milestone:"<name>"` or `project:"<name>"`. Treat them as `--from-linear <selection>`: every step below that says `--from-linear` applies. When the repo has no `linear` block yet, a lone `<LETTERS>-<number>` may be a Linear issue or just words (`UTF-8`): ask the user whether it is a Linear issue before treating it as one; step 3 then adds the block. Anything else is a description of the work.

Otherwise ask with AskUserQuestion: "What are we building?" Offer 2-3 short title options derived from the user's request (the first marked "(Recommended)"), each with a kebab-case slug in its description. The user can type their own through "Other". When the level (step 4) is also still open, put that question in the same AskUserQuestion call, so the user answers once.

**Done when:** you have a title and a kebab-case slug of at most 40 characters.

## 2a. Linear selection (only with `--from-linear`)
The selection is one of `SAV-100`, `SAV-101,SAV-102`, `milestone:"<name>"`, or `project:"<name>"`. `.cairn/config.json` needs a `linear` block (`{ "team": "SAV", "workspace": "acme" }`; `statuses` is optional). When it has none, read it in step 3 and add the block there before importing, with `workspace` taken from an issue's link (`https://linear.app/<workspace>/issue/…`): it keeps updates out of another workspace that uses the same ticket numbers.

Fetch the selection through the Linear MCP (tools by base name; the prefix differs between installs):
- Issues by key: `get_issue`, with `relations` in its `fields` list (a `fields` list overrides `includeRelations`), which gives the blocked-by links.
- A milestone or a project: `list_issues` with the `project` filter, following `cursor` while `hasNextPage` is true. `list_issues` returns no relations, so then call `get_issue` (with `relations` in `fields`) for each issue kept, for its blocked-by links. There is no milestone filter, so keep the issues whose `projectMilestone` is the named one. Read the milestone list with `list_milestones` when the name is not exact.
- An issue with sub-issues is an epic and brings its whole subtree: read its children with `list_issues` and `parentId`, then theirs, level by level. A milestone that contains such a parent brings the parent's sub-issues too. A single sub-issue does not bring its parent or siblings, but its parent goes in `epic`.

Build one JSON object:

```json
{
  "project": "Checkout rewrite",
  "milestone": "M1 Payments",
  "epic": "SAV-100",
  "selection": "SAV-100",
  "issues": [
    { "key": "SAV-100", "title": "Checkout", "url": "https://linear.app/…", "stateType": "unstarted", "milestone": "M1 Payments" },
    { "key": "SAV-101", "title": "Card form", "url": "https://linear.app/…", "stateType": "unstarted", "milestone": "M1 Payments",
      "parent": "SAV-100", "blockedBy": ["SAV-099"] }
  ],
  "known": [
    { "key": "SAV-099", "title": "Payment schema", "stateType": "started" }
  ]
}
```

- `issues` are the ones this plan may build. `known` are issues outside the plan that matter: blockers of an in-plan issue, and the epic's other sub-issues, each with `stateType` (`backlog`, `unstarted`, `started`, `completed`, `canceled`) so cairn knows which are done. A blocker given as an object inside `blockedBy` is also treated as known.
- `team`, `project`, `milestone`, `epic` and `selection` are optional. Unknown fields are refused.
- Linear's field names differ from the import's. Ask `list_issues` for `fields: ["id", "title", "url", "status", "statusType", "projectMilestone", "parentId", "description", "labels"]` and `get_issue` for the same list plus `"relations"`, then map each issue: `key` is the issue identifier (`SAV-101`); `title` and `url` as given; `stateType` is `statusType`; `stateName` is `status`; `milestone` is the name of `projectMilestone`; `parent` is `parentId` written as the parent's identifier; `description` goes in as given (`null` when the ticket has none); `labels` is the list of label names. When `parentId` comes back as an internal id rather than `SAV-n`, find that parent in the same results (or with `get_issue`) and use its identifier. `blockedBy` lists the identifiers from the "blocked by" relations `get_issue` returns with `includeRelations: true`. For every issue you read in full, always give `parent` (`null` when it has none) and `blockedBy` (`[]` when nothing blocks it): on a refresh, a missing field means "not read" and keeps the old value, while `null` or `[]` means the link is gone. Leave out every other field: the import refuses fields it does not know.

**Batch or plan.** With two or more tickets to build (an epic itself does not count), decide now from their texts and links, before any question. Never ask the user which. A **batch** (`procedures/batch.md`) builds them side by side with no PRD, and is the default. Take a **feature plan** only when one of these holds:
- The user asked for one: a PRD, a level, a visual brief, `--after`, or words such as "as one plan".
- The tickets are steps of one new thing that needs a shared design first: a new subsystem, a data model most of them build on, or a chain of blocked-by links through most of them.
- A ticket carries the foundational label.
- Half of them or more leave open what the product should do. A batch leaves such a ticket out, so with a few of them it is still a batch.

For a batch, tell the user in one line, for example "9 separate tickets, so I'm building them together in one run, with no PRD. Say so if you want a full plan instead.", and go on without waiting: follow `procedures/batch.md` from its step 2 with what you fetched, and stop this procedure. For a feature plan with several tickets, say the reason in one line and continue here.

Name the plan. When the selection is exactly one issue, put its key in the slug so the branch carries it (`feature/sav-101-card-form`); the slug stays kebab-case and at most 40 characters. Otherwise derive the title from the epic, milestone or project. Confirm the title and slug with AskUserQuestion as in step 2, the first option marked "(Recommended)".

**Done when:** you hold the import JSON, a title and a slug, or the tickets went on as a batch.

## 3. Repo config
Check for `.cairn/config.json`, then for the legacy `.sdlc/config.json`.
- Either present: read it and move on; never write a second config. When only `.sdlc/config.json` exists, say once that `cairn migrate` (on main, with no plan in flight) moves the repo to `.cairn/` and `docs/cairn/`.
- Neither present: detect commands from `package.json` scripts, `Makefile`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `app.json` (Expo), and similar. Fill the shape of `${CLAUDE_PLUGIN_ROOT}/templates/config.json` (`test`, `build`, `start`, `seed`, `appTypes`, `maxParallel`, `autoCommit`). Ask with AskUserQuestion, one question per uncertain field (test command first), recommended detection first, with the proposed JSON as a preview. Write `.cairn/config.json`, then commit it on the current branch: `git add .cairn/config.json && git commit -m "chore: add cairn config"`. Propose `testQuick` only when the test runner can run the tests related to a list of files, passed in `$CAIRN_CHANGED_FILES` (for example `npx vitest related --run $CAIRN_CHANGED_FILES`, `npx jest --findRelatedTests $CAIRN_CHANGED_FILES`); otherwise leave it out, and Standard merges run the full suite. When the repo has a separate suite that is slow or needs a local stack, and `test` leaves it out, propose it as `testSlow` with the paths that need it as `testSlowPaths`. When it has several parts, or its runner takes file names, write it as steps with a `rerun` each (`references/cli.md`), so a fix reruns only the files that failed. Set `base` when pull requests go into a branch other than the repo's default one (a `develop` the recent merges went into, for example); otherwise leave it out.

**Done when:** `.cairn/config.json` (or the legacy `.sdlc/config.json`) exists and is committed, and its `test` command is non-empty.

## 4. Level
Ask once with AskUserQuestion, a plain choice and not an approval, with two questions in the one call. The first: "How much effort should this build spend?" Options, with the repo's default first and marked "(Recommended)" (`defaultLevel` in `.cairn/config.json`, Standard when unset):
- MVP: a short interview, few large tasks, no per-task review, red tests warn; shortcuts go on a hardening list for later.
- Standard: the full interview and PRD; reviews and tests go where the risk is (risky and complex tasks reviewed, one branch review for the rest, quick tests per task, the full suite each phase). No proofs.
- Polished: proofs of the end state written and seen failing before the build, every task reviewed, an Opus branch review, the full suite at every task, test-first, a fresh read of the plan, and the on-track check after every phase.

The second question: "Do you want a visual brief to approve from?" Say in it that this is a page of simple drawings (what changes, how it fits the system, the path a user takes, what was chosen over what), that the architecture is then settled before the approval instead of after it, and that it adds a few minutes. Options:
- No: approve from the PRD's text, as usual. First and marked "(Recommended)", unless the plan is foundational.
- Yes: first and marked "(Recommended)" when a ticket carries the foundational label.

The user can still ask for it later, when the PRD is up for approval.

`references/levels.md` has the full table. The level decides proofs: Polished proves its end state, MVP and Standard don't, and there is no separate proofs question. A ticket carrying the foundational label (`linear.foundationalLabel` in `.cairn/config.json`, default `foundational`, any case) does not change the recommendation: at any level, a foundational plan always gets the fresh-eyes challenge and names the approaches it considered. The user still picks; never change the level yourself.

Security review of risky work and the PRD approval stay at every level. The run is hands-off after that approval. This answer is applied as given; changing the level later needs the user's own proof. A fix plan (`--track fix`) has no level and no PRD: skip this step for it.

**Done when:** you hold the level the user picked, and whether they want the visual brief.

## 5. Create the plan
With `--from-linear`, first check whether the work can start alongside another plan. Run `cairn linear board --json` (skip this when it refuses because no project has been read). Look in `data.alongside` for the selection: the epic key, or each selected issue key. When every one of them is listed and all name the same plan in `after` (`after[].slug`), the outside blockers are built (the plan is in verify or later, or every task is done) and in review or built in that one plan, so the new plan can start on that plan's branch instead of waiting. Ask with AskUserQuestion, the first option marked "(Recommended)":
- Start on `<after branch>` (Recommended): the new plan begins with that plan's code, and moves onto main once that plan has merged. It cannot ship before then.
- Wait for it to merge: start from main as usual.
When the work does not fit one plan (its blockers sit in several plans), or the user waits, start from main.

Run `cairn new <slug> --title "<title>" --level <mvp|standard|polished>`. The level is required for a feature plan: the command refuses without the answer from step 4, so do not run it before you hold it. Proofs follow the level; pass no proofs flag. Add `--visual` when the user wants the visual brief. Add `--after <plan slug>` when the user chose to start on that plan's branch. `--after` refuses unless that plan is built (verify or later, or every task done) and not closed, and with `--track fix`; pass on its message when it refuses. The output prints the plan worktree path.

**Done when:** the command exits 0 and you have the worktree path.

## 5a. Pull the issues in (only with `--from-linear`)
Pipe the JSON from step 2a into the new plan: `cd <plan worktree> && cairn linear import` (or save it to a file and pass `--file <path>`). Report its message in your own words, in a few lines: how many issues came in, the epic and its sub-issue count, blockers outside the plan, issues already in another active plan, and a loop in the blocked-by links when there is one. When there are more than about 8 leaf issues, say that discover will offer a subset. A refusal names the fix (a bad key, an unknown field): correct the JSON and run it again.

When the import says the issues are **specced** (`data.spec.ok` is true: every issue carries the `cairn-spec` label and its sections), ask once with AskUserQuestion, a plain choice:
- Build from the tickets (Recommended): the tickets were specced with /cairn:spec, so discover only settles what they can't (outside blockers, a subset) and the PRD is built from them.
- Run the full discover: the interview and PRD writing as for any plan.

Record the answer: `cd <plan worktree> && cairn decide "Spec from tickets" "<Build from the tickets | Run the full discover>" --why "<the user's reason, or: the tickets were specced with /cairn:spec>"`. When the import says the issues are specced but not all of it, report the gaps in a line and carry on: discover runs as usual.

**Done when:** `cairn linear import` exited 0, and for specced issues the user's choice is recorded.

## 6. Tell the user where the plan lives
Tell the user the plan worktree path, the level and whether proofs are on in one line. Never move the session into the worktree with a worktree-entering tool: a session locked to a worktree blocks its subagents from editing and committing in task worktrees. You stay at the repo root, and every later `cairn` command runs as `cd <plan worktree> && cairn <command>`.

Confirm with `cd <plan worktree> && cairn status --json` that the stage is `discover`.

**Done when:** the user has the worktree path and the stage is `discover`.

## 7. Continue
Tell the user in one line that the plan exists and discovery starts. Run `cd <plan worktree> && cairn next --json` and follow the procedure it names (discover). The setup report is not a stop: send it in the same reply as your next tool call.

**Done when:** the discover procedure is running.

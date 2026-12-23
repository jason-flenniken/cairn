# Cairn: Repeatable SDLC Workflows

A Claude Code and Codex plugin for an agent-driven software development lifecycle. This repository is also its marketplace, so you can install it straight from GitHub.

cairn takes a feature from an idea to a shipped, recorded change in the same fixed steps every time:

```
Discover → PRD → Plan → Build → Check → Review → Ship → Learn
```

Agents do the work. You make the calls that matter: you approve the PRD, and later you merge the pull request.

A small CLI owns each plan's state, so you always know three things: where a plan stands, what's done, and what's next. You can stop at any point and pick up exactly where you left off, in a new session if you like.

## Why it exists

Workflow plugins such as Compound Engineering and Superpowers describe their stages in prose that the model may or may not follow. Both now run fresh reviewers, but nothing in them stops a skipped step, and the approvals in them are things the model can type for itself. Workflows that run on prose alone lead to seven problems:

- Long plans drift.
- Steps get skipped.
- There's no single view of where a plan stands.
- Every run costs a lot of tests, reviews, and gates, whether or not the change needs them.
- The session that shaped a plan is the one judging it, so a wrong direction goes unchallenged.
- "Done" is whatever the builder says it is, so you get pulled back mid-build to answer questions you'd always answer the same way.
- Every plan costs you about ten visits, each one blocking a session, so you can't run several in parallel.

cairn fixes this in seven ways:

- **Two visits per plan.** One sitting, then hands-off. You answer one batch of questions and approve the PRD. cairn then plans, builds, checks and reviews on its own and opens a pull request. You merge it or send it back. See [Hands-off runs](#hands-off-runs).
- **A script owns the state.** The stage, phases, tasks, approvals, and test results live in a `state.json` that only the `cairn` CLI writes. The CLI refuses a move when something it needs is missing, and it names the fix. It also writes the pull request's status from what it recorded, so the model's word never decides whether something counts as done.
- **Effort you choose.** Each plan starts at a **level**: MVP to prototype fast, Standard for normal work, or Polished for the deepest checks. At Standard every task gets tests for its core logic. **Risky** tasks (auth, money, deleting data, migrations, public APIs) also get thorough tests, their own reviewer and a security review; complex tasks get their own reviewer too. One branch review covers the rest, and the full suite runs when each phase wraps up, and for the last phase in Check. Polished reviews every task and runs the full suite before each merge. Everything else worth doing later goes into a list of **recommended follow-ups**, and cairn offers them back when you next touch the same code.
- **You can see it working.** A live pane beside the chat shows a card for every running task: where it is, how long it's taken against what's usual, what its agents are doing, and roughly how long until the pull request.
- **Polish passes from your own notes.** Test the app yourself, write down what's broken and what should change, and `/cairn:pass` turns the notes into one list to approve and one pull request. Notes too big for a pass go to Linear. See [Polish passes](#polish-passes).
- **Parallel, isolated work.** Each plan runs on its own branch and worktree, and each task on its own branch and worktree. Tasks that can't touch the same file run in parallel, up to 3 at a time: two tasks that each add their own file to one folder, such as two migrations, don't hold each other up. A merged task's worktree is removed; if it started a local [plat](https://jason-flenniken.github.io/sortir-platform/) dev stack, cairn stops that first, in the background, so parallel tasks don't leave containers running and the merge doesn't wait on them. Repos without plat are unaffected.
- **See the plan before you approve it, if you want.** Ask for a **visual brief** and the PRD also comes as one page of simple drawings: what changes, how it fits the system, the path a user takes, and what was chosen over what. See [The visual brief](#the-visual-brief).
- **Fresh eyes before you commit.** At Polished, before you approve the PRD, agents that never saw the interview challenge the direction and check that the PRD stands on its own; a foundational plan gets the challenge at any level. See Fresh eyes.
- **A done you agree on up front.** At Polished, each requirement is written as a check that runs before anything is built. You see the checks fail, they lock when the plan is made, and the build runs on its own until they pass. See Proofs.

## Requirements

- Claude Code v2.1.287 or later, for the mod that powers the pane, the PRD approval menu, and pause. Or Codex CLI 0.167 or later; see [In Codex](#in-codex).
- Node.js **20+**. The CLI is a single bundled file with no dependencies. Working on cairn itself needs Node **22.18+**, since the tests run the TypeScript sources directly.
- Git. Plans live on branches and worktrees.
- For the full-height side pane: Claude Code's fullscreen layout, `"tui": "fullscreen"` in `~/.claude/settings.json`, or run `/tui fullscreen` once. In the normal layout the pane sits above the prompt as a compact summary.

## Install

In a Claude Code session:

```
/plugin marketplace add jason-flenniken/cairn
/plugin install cairn@cairn
```

Or from your shell:

```
claude plugin marketplace add jason-flenniken/cairn
claude plugin install cairn@cairn
```

Then run `/reload-plugins`, or start a new session. The `cairn` CLI comes with the plugin: Claude Code puts it on the path of Claude's shell while the plugin is enabled, so there's nothing else to install.

Adding the marketplace clones this repository with your own `git`. It tries SSH first and falls back to HTTPS; on a machine with no GitHub SSH key, set `CLAUDE_CODE_PLUGIN_PREFER_HTTPS=1` to go straight to HTTPS.

cairn includes a **mod**, Claude Code code that runs inside the app: the pane, the PRD approval menu, pause, and the guards that stop the model approving its own work. Like any mod it runs with your permissions. To see every event it handles and every call it makes before you install, clone the repo and run `claude plugin validate plugins/cairn`. See [Decide whether to trust a mod](https://code.claude.com/docs/en/plugins/mods/overview#decide-whether-to-trust-a-mod).

In any repo where you use cairn, turn off Superpowers and Compound Engineering. Their skills trigger on their own and compete with cairn's. A project-level `.claude/settings.json` can do it:

```json
{
  "enabledPlugins": {
    "compound-engineering@compound-engineering-plugin": false,
    "superpowers@claude-plugins-official": false
  }
}
```

### Update

A new release reaches you when its version changes. Auto-update is off for marketplaces you add yourself, so update by hand:

```
/plugin marketplace update cairn
```

or `claude plugin update cairn@cairn` from your shell, then `/reload-plugins`. To get releases automatically, open `/plugin`, go to **Marketplaces**, select `cairn`, and choose **Enable auto-update**.

### In Codex

cairn also runs in OpenAI's Codex: the CLI and the desktop app use the same package. From your shell:

```
codex plugin marketplace add jason-flenniken/cairn
codex plugin add cairn@cairn
```

In the desktop app, add the same marketplace and install cairn from the plugin browser. The first time a session starts, Codex asks you to trust cairn's hooks. Trust them: they give each session the plan's context, log edits outside a task's scope, and keep approvals with you. Update with `codex plugin marketplace upgrade cairn`, then `codex plugin add cairn@cairn` again.

The skills are the same: `cairn:new`, `cairn:next`, `cairn:status` and the rest. What differs:

| | Claude Code | Codex |
|---|---|---|
| The PRD approval | a menu in the session, or the pane | you run `cairn approve prd --human` in your own terminal and press Enter; cairn prints the full command |
| The pane | live, beside the chat | none; `cairn:status` shows the same state as text |
| Agents | cairn's own agent types | Codex subagents, given each agent's instructions and a reasoning effort per tier ([hosts](plugins/cairn/references/hosts.md)) |
| Guards | the mod checks shell commands and file tools | a PreToolUse hook checks shell commands and `apply_patch` |
| Linear | the Linear plugin or MCP server | the Linear MCP server connected in Codex |

To choose models for Codex subagents, set `codex.models` in `.cairn/config.json` (see [Configuration](#configuration)). Without it, subagents use your session's model.

### Upgrading from 0.5

0.6 keeps its files in `.cairn/` and `docs/cairn/` instead of `.sdlc/` and `docs/sdlc/`. On main, with no plan in flight, run `cairn migrate` once: it moves cairn's folders in one commit (and leaves any other tool's `docs/sdlc/` alone). Until you do, the old paths still read and plans already in flight finish where they are, but session start will remind you.

## Quick start

1. **Start a plan.** Inside the repo you want to work on, run:

   ```
   /cairn:new add a CSV export to the reports page
   ```

   cairn creates a branch (`feature/<slug>`) and a worktree for the plan. If the repo has no `.cairn/config.json`, cairn detects your test and build commands from `package.json`, a `Makefile`, `pyproject.toml` and the like, asks you to confirm them, and commits the file. Then discovery starts.
2. **Answer one batch of questions.** cairn asks at most four at once, each with a recommended answer. Everything else it would have asked becomes an `Assumed:` line in the PRD, where you can change it. Every answer is written to the plan's `decisions.md`.
3. **Approve the PRD.** It's the one approval, from the menu or the pane. That ends the sitting. If you'd rather look than read, reply "show me visually" first (see [The visual brief](#the-visual-brief)).
4. **Let it run.** cairn plans, writes the proofs (at Polished), builds, checks and reviews without asking you anything. A plan is cut into a few whole tasks, not many small ones. Tasks that don't share files run in parallel, get merged, and are tested. A phase that finishes with passing tests rolls straight into the next one; a plan can mark a later phase `overlap: true` so its tasks start once their own blockers are done. When a reply announces the next step and ends the turn, a stop hook sends the plan on.
5. **Read the pull request, then merge it or send it back.** cairn writes a one-page record of what was built and why, opens the pull request, and waits. Its body says what's done, what cairn decided for you, and what isn't done. Merging is your sign-off. See [Hands-off runs](#hands-off-runs).

When you're unsure what to do, run **`/cairn:next`**. It does the one correct next thing for the plan you're in, and it's the only command you need to remember.

## Commands

| Command | What it does |
|---|---|
| `/cairn:next` | Does the next thing for the current plan, whatever stage it's in. |
| `/cairn:new <idea>` | Starts a plan: its branch and worktree, the repo config if missing, then the discovery interview. |
| `/cairn:status` | Shows every plan: stage, what's done, what's next, what's blocked, what's waiting on you. |
| `/cairn:pause` / `/cairn:resume` | Pauses cleanly with a handoff note, and later picks up exactly there. |
| `/cairn:fix <bug>` | The short lane for one bug: failing repro first, then the fix, then a short record. |
| `/cairn:pass <notes or file>` | A polish pass over your own testing notes: each note becomes a bug fix or a change on one list you approve, notes too big for a pass go to Linear, and the rest builds hands-off to one pull request with Standard rules. |
| `/cairn:quick <change>` | The short lane for a small change that is not a bug: a stated intent, one task, one review, a short record. No PRD. `/cairn:new` offers it when a short read of the code shows the work is small. |
| `/cairn:new <issues>` | Starts a plan from Linear issues: `SAV-100` (an epic), `SAV-101,SAV-102`, a Linear issue URL, `milestone:"…"` or `project:"…"` (`--from-linear` in front still works). Several clear tickets are built together in one run, with no PRD: see [Batches](#batches). See also [Linear](#linear). |
| `/cairn:spec [<issues> or <file>]` | Turns a product brainstorm (this conversation, pasted text or a file) into cairn-ready Linear epics and sub-issues, or makes existing tickets cairn-ready. See [Specced tickets](#specced-tickets). |
| `/cairn:board <project or KEY>` | Shows how a Linear project is moving across plans: done, in a plan, ready, blocked. |
| `/cairn:milestone "<milestone>"` | Builds a whole Linear milestone as one run: one brief to approve, a plan per epic landing on a milestone branch, one pull request at the end. |
| `/cairn:init` | Sets a repo up for cairn or refreshes that setup: the commands it runs, a short verified project context block in `CLAUDE.md`, and a starting `REVIEW.md`. See [Project memory](#project-memory). |
| `/cairn:web [stop]` | Opens the web view: every plan on this machine in a browser page, live and read-only. For sessions without the pane, such as a chat client. See [The web view](#the-web-view). |
| `/cairn:suggestions` | Lists recommended follow-ups from every plan. Turn one into a fix, add it to the current plan, or dismiss it. |
| `/cairn:direction` | An on-demand on-track check: compares the code to the PRD and reports green, yellow, or red per requirement. |
| `/cairn:product` | Writes the whole-app product PRD (`docs/cairn/product/`) that every plan inherits. |
| `/cairn:discover`, `/cairn:prd`, `/cairn:plan`, `/cairn:execute` | Run one stage directly. `/cairn:next` normally picks these for you. |

The mod adds these commands, which run instantly without a Claude turn:

| Command | What it does |
|---|---|
| `/cairn-pane [on\|off]` | Shows or hides the live pane. With no word it toggles. Your choice sticks across sessions, and closing the pane by hand also turns it off. |
| `/cairn-approve` | Approves the PRD the current plan is waiting on. |
| `/cairn-level` | Changes the current plan's level. Offers only the levels the plan can move to. |
| `/cairn-pause-mod` | Pauses once in-flight work reaches a safe point. |
| `/cairn-pause-now` | Stops the running turn and pauses right away. |
| `/cairn-resume-mod [plan]` | Resumes a paused plan, even after `/clear`. |

## How a plan runs

A plan takes two visits from you.

1. **The sitting.** You answer one batch of questions and approve the PRD. This is the only time cairn asks you for anything.
2. **The pull request.** cairn plans, builds, checks and reviews on its own and opens a pull request. You merge it, or you send it back with notes. Merging is your sign-off.

Nothing in between waits on you. That is what lets you run several plans at once.

## The lifecycle

| Stage | What happens | Are you asked? |
|---|---|---|
| **Discover** | One batch of at most four questions, covering users, the core flow, non-goals, and anything risky. Facts come from the codebase first, so the questions are only real decisions. At Polished, and on a foundational plan, a fresh agent that never saw cairn's guess offers other approaches and the strongest objection; anything it raises that cairn can't settle becomes one of the batch's questions. Every other open point becomes an `Assumed:` line in the PRD. | Yes: the one batch |
| **PRD** | A short PRD: Problem, Solution, Requirements (each with a one-line check), Non-goals, Open questions. A security section appears only when the work crosses a trust boundary. At Polished the PRD is fuller, and before you see it a fresh agent reads only the PRD and lists what a builder would have to guess. | **Yes: approve the PRD** |
| **Plan** | First the end state, at Polished: a proof-writer turns each requirement into a **proof**, a check that runs (a test, a command, or a browser flow with screenshots). cairn sees each one fail before any of the build is merged, then locks them. Then the PRD is broken into phases of small vertical **tasks**. Each task lists its files, what it waits on, its size (which picks the model), and whether it's risky. Recommended follow-ups that touch the same files are offered as extra tasks. | No |
| **Build** | Runs on its own until the tests (and, at Polished, the proofs) pass. The first tasks start as soon as the plan is loaded; at Polished they start while the proofs are still being written and checked, and merge once the proofs are locked. Ready tasks start in parallel, each in its own worktree with a fresh agent. Each one tests what no proof already checks. Risky and complex tasks get their own reviewer, and risky tasks also get thorough tests and a security review, with at most two fix attempts. A task still stuck after that is set aside while the rest keep building, and a set-aside task no longer holds up later phases. It is listed in the pull request. Small calls the documents almost answer are made and recorded. Every task is merged; at MVP and Standard its quick tests run on the changed files when `testQuick` is set, and otherwise tests wait for the phase end. The full suite always runs when a phase wraps up. A finished phase continues on its own when tests pass. Merging the last task moves the plan straight to Check, which runs the full suite for the last phase. | No |
| **Check** | Tests and build; at Polished, every proof must also be green on the final code, with UI screenshots judged by a fresh agent against the look you agreed. The whole-branch review goes through each requirement's check, and at Polished an acceptance checker does a separate pass. A requirement that isn't met gets fixed. At Polished, one that works but has no test becomes a recommended follow-up. What can't be fixed is recorded as not done. | No |
| **Review** | One review of the whole branch, started at the beginning of Check so it runs beside the tests and proofs; fixes made in Check get their own short re-review. It reads the tasks that had no review of their own in full. It runs on Sonnet, or Opus when a task is complex or the plan has 10 or more tasks. Blocking means a bug, a security hole, data loss, or an unmet requirement, and those are fixed in place. Problems in code the plan didn't touch, and everything else, become recommended follow-ups. A blocking finding that can't be fixed is recorded as not done. | No |
| **Ship** | cairn writes a one-page `RECORD.md`: links (including how to revert it), why, what was built, how it works, follow-ups. It opens the pull request, closes the plan (so `cairn status` shows "PR open"), pushes the close commits and refreshes the pull request body. The plan is already closed while the pull request waits for the merge. cairn never adds a rule to `REVIEW.md` without you. | No: you merge it, or send it back |
| **Learn** | Checks the follow-ups are tidied and closes the plan. It runs before the pull request waits for you, and asks you nothing. | No |

**Proofs.** At Polished, the plan's proofs lock as soon as cairn has seen each one fail, which is when the build starts. From then on, builders can add a proof (for an edge case they found) but never edit or remove one: a task merge that touches a locked proof file is refused. A proof that is red when the run ends is listed in the pull request as not done. Only Polished writes proofs; at MVP and Standard you check the app yourself. See [Proofs](#proofs) for the full picture.

The `cairn` CLI checks each move between stages. If a step cairn can do itself is missing, such as a required PRD section or a test run, it refuses and prints the exact fix. A choice about *how* to build passes with `--call "<what and why>"`, and a part of the goal that can't be met passes with `--not-done "<why>"`. Both are recorded and shown in the pull request. See [Hands-off runs](#hands-off-runs).

The table above is the Standard level, with what Polished adds noted in place. See Depth levels for how MVP and Polished change each stage.

## Keeping the main session lean

A long plan used to grow the session you talk to by hundreds of thousands of tokens, because everything the agents read and wrote passed through it. Since 0.16.0 the session only routes work and the files carry the content:

- **Briefs and reports live on disk.** `cairn task start` and `cairn task brief` write each agent's brief to `.cairn/work/<plan>/briefs/`, and agents write their full reports to `reports/` next to it. The session passes a path and reads only the last few lines an agent returns. `cairn task report` and `cairn review record` read the files, log the follow-ups and print one line. The folder is ignored by git.
- **Fewer turns.** Every turn re-reads the whole conversation, so turns that only record a step cost as much as real work. Step markers ride along with the command or question that follows them, `cairn task start` and `cairn task merge` record their own steps, a plain task with no review is reported and merged in one call, and the plan is not checked for a pause between every step (starting and merging already refuse while paused).
- **Agents record themselves.** Builders and reviewers run the record command at the end of their brief, and cairn answers with a `Next:` line (dispatch these reviewers, wait for the other review, merge, or the fix brief), which the agent passes back. The main session acts on that line in one turn instead of running cairn and reading its output first. A merge starts the tasks it unblocked and names their builders. Recording the same report twice changes nothing, so the main session can always record as a fallback.
- **Small builders.** The implementer declares its tools, so it no longer loads every MCP tool and skill listing on the machine before it reads its brief.
- **Small helpers.** The `linear-sender` lists its tools too: the Linear tools under each install's name, plus `cairn` and file reads. Before, it started each run at about 86K tokens. The checkers, the challenger, the recorder and the `linear-sender` also start without your CLAUDE.md files, because their brief holds everything they need. Builders, reviewers and writers still read them, since they hold the repo's conventions. `scripts/agent-context.py` shows how much context each agent type loads, so a change can be checked against the runs before it.
- **Agents start fresh after a wait.** A re-review is a new reviewer that sees only the fix and the findings it checks, and an agent is never resumed after you were asked something, because a resumed agent re-sends its whole context. One recorder writes both the record and the changelog entry.
- **Your setup counts on every turn.** Before any cairn work, a session carries every enabled plugin's skills and agents and every MCP server's tools and instructions. On a machine with many of them that is over 100K tokens, re-read on every turn. Turn off what a repo doesn't need in its `.claude/settings.json`.
- **Writers and stewards hold the documents.** A `prd-writer` and a `plan-writer` write `prd.md` and `plan.md` and apply the fresh reader's notes, so the session never carries or edits them; you read the documents in the pane. A `researcher` writes its findings to a file, and a `linear-sender` carries Linear updates in the background.

## Depth levels

`/cairn:new` asks how deep the whole plan should go, with your repo's `defaultLevel` picked first:

| Level | For | What changes |
|---|---|---|
| **MVP** | Prototyping fast, finding out if something is worth building | A short interview and thin PRD with no fresh-eyes agents, a few large tasks, no per-task review, tests that warn instead of block, one light branch review, and a short record. What it skips goes on a **hardening list**. |
| **Standard** | Normal work: a foundation you'll test by hand and refine | The lifecycle above, kept lean: a short round of questions, a thin PRD with no fresh-eyes agents (except the challenger on a foundational plan), one to four whole tasks with related Linear tickets sharing a task, reviews and full test runs where the risk and complexity are, and the branch review checking each requirement. No proofs; you test the app yourself. Red tests still block. |
| **Polished** | Hardening what you'll keep | Proofs of the end state, written by an Opus agent and seen failing before the build. The full interview with a fresh-eyes challenger, the full PRD with a builder check, one Linear ticket per task, and an acceptance checker in Check. Every task reviewed, an Opus branch review, and the full suite before each merge. Three approaches compared before the PRD, test cases and test-first for every task, a fresh-agent review of the plan, an automatic on-track check at each phase end (the last one runs in Check), and every requirement met and tested. |

The level decides proofs: only Polished proves its end state (see [Proofs](#proofs)), and there is no separate question. Raising a plan to Polished before any task starts turns them on.

**Foundational tickets.** A Linear ticket with the `foundational` label sets an approach later work builds on. At any level its plan gets the fresh-eyes challenge and names the approaches it considered, but the label doesn't change the level `/cairn:new` recommends.

Some things never change with the level: Check always runs the secret scan and dependency audit, any task touching a trust boundary gets a security review, the whole-branch security review always runs, and you still approve the PRD and merge the pull request.

The hardening list doesn't count toward the 5 follow-ups a plan may close with. When a later Standard or Polished plan touches the same code, cairn offers those items as scope, so moving past an MVP is one deliberate run.

You can raise the level any time before ship with `/cairn-level` in the pane, and lower it only before any task starts. The pane header shows the level and how long the current stage has taken. Only you change the level; cairn can suggest a raise, but the change needs your pick in a menu or `cairn level <level> --human` in a terminal.

## Project memory

cairn remembers what was done, not how the code works now, so nothing it keeps can go stale.

- **Plan records.** Each plan keeps its folder, `docs/cairn/plans/<date>-<slug>/`, with its `RECORD.md`: why it was built, what changed, and what review found.
- **The changelog.** When a plan ships, the recorder also writes `changelog.md` in that folder: one short paragraph (120 words at most) on what was built, why, and the big rocks a developer would care about, such as a changed API, a new model, or reworked encryption. It is part of the PR you review. `docs/cairn/OVERVIEW.md` is the generated changelog, newest first, rewritten whenever a plan closes. A plan with no entry shows the first sentence of its record's Why instead.
- **The Changelog tab.** The pane shows the changelog at any time, nicely formatted; select an entry to open its record.
- **The project context.** `/cairn:init` writes a short block into `CLAUDE.md` (or `AGENTS.md`), between two markers, holding only what the code cannot say for itself: command caveats, conventions that differ from the defaults, and known pitfalls, each with the file it rests on. It is 25 lines at most, you approve it before it is written, and every agent starts with it because the harness loads that file. The opening marker records the commit it was verified against. Session start says when a path it names has moved or is gone, and running `/cairn:init` again re-checks every line. It replaced `docs/cairn/SYSTEM.md` and `/cairn:system` in 0.39: a generated overview was behind as soon as it was written, and no agent read it.
- **What a session starts with.** The five most recent entries and a pointer to `docs/cairn/OVERVIEW.md`. Nothing is added until a plan has closed. Discovery reads the full changelog for context on older work. `cairn index` prints the same overview.

### Upgrading from 0.6

0.7 removed `/cairn:map`, `cairn recall`, `cairn area skip`, area docs, and lasting decisions (`cairn decide --lasting`, `--promote`, `--corrects`). Those commands refuse with a pointer to the changelog. Existing `docs/cairn/system/` and `docs/cairn/decisions/` folders are no longer read and can be deleted. cairn never deletes them for you.

## Fresh eyes

The session that runs your interview builds up a lot of context: your answers, the codebase facts, and its own guess at what you want. That context is what makes the plan good, and it's also what makes the session a poor judge of it. Once it has argued for one approach, it struggles to see past it. cairn's other reviewers check work against the PRD, so none of them can catch a PRD that points the wrong way, and the start of a plan is where a wrong direction costs the most.

So at Polished, two agents that start with no memory of the conversation look at the plan before you approve the PRD. The challenger also runs on a foundational plan at any level, since that is where a wrong approach costs the most. What makes each one useful is what it's *not* given:

| Agent | When | Sees | Doesn't see | Looks for |
|---|---|---|---|---|
| Challenger | Discover, after the goal questions | Your goal answers and the research facts | cairn's guess, or the outcome it's heading toward | Other approaches (including not building it, or reusing what exists), the strongest objection to the obvious one, and assumptions nobody stated |
| Builder check | PRD, before you approve it | `prd.md` alone | The interview and `decisions.md` | Whether the PRD stands on its own: it restates the PRD in its own words and lists what a builder would have to guess |

Both return a list, not a pass or fail, because a reviewer asked for a verdict tends to talk itself into approving. Both are told to skip style and anything already decided, and to rank what they find by whether it would change what gets built, because a reviewer asked to find problems always finds something. At Polished the challenger compares three approaches, each with its cost and risk.

**What you see.** Neither adds a stop. What's yours to decide comes to you in the batch of questions, or as questions while the PRD is drafted, before you approve it. Everything cairn sets aside (already answered, or a minor call it made itself) gets a one-line reason in `decisions.md` and is listed under the read-back card or at the PRD approval, so you can pull any of it back. cairn may skip the challenger when a plan has one obvious approach (a one-line change), but the card then says so and why, and you can ask for it. That rule is what makes this work: the main session sorts the findings, and without it, the bias the fresh agent was there to counter could quietly drop the inconvenient ones.

**Cost and limits.** About two Sonnet passes per plan; MVP and Standard skip both, except the challenger on a foundational plan. A fresh agent gives you a second view, not a smarter one: it's the same kind of model without your backstory. Fresh eyes on the finished code (a reader that sees the diff but not the PRD) are planned next.

The idea comes from Dave Rensin's essay [Elephants, Goldfish and the New Golden Age of Software Engineering](https://medium.com/@drensin/elephants-goldfish-and-the-new-golden-age-of-software-engineering-c33641a48874) and Google's [Elephant-Goldfish Model](https://github.com/google/elephant-goldfish-model) plugin: design with an elephant that never forgets, test with a goldfish that remembers nothing. cairn takes the theory, not the plugin. It adds no review rounds or stops, and it splits agents by what they aren't told rather than by persona, following Anthropic's advice to [split subagents by context, not by problem type](https://claude.com/blog/building-agents-when-to-fold-subagents-into-your-main-agent-loop). Anthropic's [harness design post](https://www.anthropic.com/engineering/harness-design-long-running-apps) makes the same case for keeping the agent that judges separate from the one that built.

## The visual brief

A PRD is precise, but it's a lot of text, and the architecture normally comes after you approve it, in the plan. The visual brief is for when you want to see what you're agreeing to. It's off unless you ask: `/cairn:new` asks once, next to the level, and you can reply "show me visually" when the PRD is up for approval.

With it on, two things happen before the approval:

- **The approach is settled.** The PRD gets an Approach section: the components, how data flows through them, and each choice with the options that lost and why. The plan follows it. If the code forces a change, the pull request lists it under "Calls made for you".
- **You get a page.** `visual.html` in the plan folder shows what changes, how it fits the system (new, changed and removed parts marked), the path a person takes, the choices, everything cairn assumed, and the full requirement text. These are flowcharts, not screen designs. When a flow is ambitious and not settled, the page can also show two or three options side by side, with the recommended one already in the PRD.

Everything on the page has a number, so you can answer in the chat ("12: this should also cover drafts"), or press a box, write a note, and copy all your notes at once. Any change to the PRD redraws the page before you can approve.

The drawings come from a short data file, and the `cairn` CLI does the drawing. It refuses a page that leaves out a requirement, names one the PRD doesn't have, or no longer matches the PRD. The page works offline, loads nothing, and shows everything even where scripts are blocked. It stays in the plan folder with the PRD.

**After the build,** the page is updated once to show what was really built. Each part you approved is marked as built as planned, built differently (and why) or not built. The calls cairn made for you and anything not done are listed at the top, from cairn's own records. The updated page is in the pull request with the rest of the plan folder, and the record and the changelog link to it.

**Reading it on another device.** The page is a file on the machine cairn runs on. To also get a private copy on claude.ai, add this to `.cairn/config.json`:

```json
"visual": { "publish": "claude" }
```

cairn then gives you a link at the approval, and updates the same page when the plan changes and once after the build. Milestone pages get one too. It's off by default because it sends what the plan says to claude.ai. Only you can open the copy, signed in to the same Claude account Claude Code uses, and cairn never shares it. You may be asked to allow the publishing tool the first time. A plan keeps the setting it started with, so to stop it for a plan that is already running, take it out of the config in that plan's worktree too.

**Cost and limits.** One more Sonnet agent before the approval and one after the build, plus a codebase researcher on a plan built from tickets, so a few more minutes before the approval. The CLI can check that each requirement is on the page, not that a drawing is right: the PRD stays the source of truth. Plans in a milestone run don't have one of their own: the run has [a page for its brief](#a-whole-milestone-at-once).

## Proofs

A plan used to be done when its builders said so: tests they wrote themselves passed, and a reviewer read the code. The PRD said what done meant, but nothing ran it. And because done was never pinned down, the build kept coming back to you with questions.

With proofs, you and cairn agree on the end state before anything is built, written as checks that run. After that, how to get there is up to the agents. Proofs come with the Polished level: they cost a proof-writer and full proof runs in Check and Ship, which earns its keep on work you'll keep, not on a first pass you'll test by hand.

**What a proof is.** A command that exits 0 only when a requirement holds, run from the repo root: a test file, a script, or a browser flow. `proofs.md` in the plan folder lists them (`templates/proofs.md` has the format):

```yaml cairn-proofs
proofs:
  - id: checkout-total
    covers: [FR-01]
    run: npx playwright test proofs/checkout-total.spec.ts
    files: [proofs/checkout-total.spec.ts]
  - id: cart-layout
    covers: [FR-02]
    run: npx playwright test proofs/cart-layout.spec.ts
    files: [proofs/cart-layout.spec.ts]
    shots: [cart, confirm]
    look: The cart lists each item with its price on one row and the total under them.
```

- **UI proofs** assert what a script can check (the element is there, the total is right, no console errors) and save screenshots to `$CAIRN_SHOTS` at the agreed points. A fresh `visual-checker` agent, which never saw the build, judges them against `look`: a written description or the path of a mockup you approved.
- **Guard proofs** (`expect: pass`) pin behavior that already works and must keep working.
- **Not provable.** A requirement no command can check (wording, tone) goes under `## Not provable` with a reason, and the acceptance checker covers it. `cairn plan load` refuses unless every requirement has a proof, a reason, or is deferred.

**How a plan with proofs runs.**

| When | What happens |
|---|---|
| Plan | After the PRD, a `proof-writer` agent writes the proofs and commits them. Each one must fail before the build, and for the right reason: the feature is missing, not the proof broken. A proof that passes before anything is built proves nothing. |
| Lock | When every proof has been seen failing and the plan is loaded, the build starts and the proofs lock: a hash of each proof's files. No approval is needed. |
| Build | Each task's brief lists the proofs it answers for. Builders run them in their own worktree (`cairn prove --here`) once the work looks done, and build until they pass. Each worktree gets its own dev-server port (`CAIRN_PORT`) and proof runs take turns, so builders never share or stop each other's server. Proofs are **add-only**: a merge that edits or deletes a locked proof file is refused, and `cairn prove retire` is always refused. A builder who finds an unchecked case, or a proof that is wrong, writes a new proof beside it, which is locked when it's added. A corrected proof is added with `--corrects`: the wrong one stays red for you to retire, but later builders are pointed at the corrected one and later runs skip the wrong one. |
| Check | Every proof must be green on the final code, with its screenshots judged pass. Red ones go straight to a fix. A proof that still can't pass is recorded as not done. |
| Ship | The pull request's Done list shows how many proofs passed. Any proof that is red goes under Not done, and the pull request opens as a draft. |

**A build that runs without asking.** Once the PRD is approved, the build doesn't stop to ask anything. See [Hands-off runs](#hands-off-runs) for what cairn may decide alone, what it never changes, and how you see it in the pull request (`references/autonomy.md`).

**Cost and limits.** One extra agent before the build, plus a visual check per UI run. A proof is only as strong as it is written, which is why the proof-writer has to rule out stubs and hard-coded values, and why the PRD is where you set what "done" means. Proofs are separate from the **approval proof** under Approvals: that one shows the PRD approval came from you, while these show the work is done. The two are unrelated.

## Review rules

Every reviewer cairn starts reads the shared review checklist and, when your repo has one, `REVIEW.md` at its root: what failure looks like in this project, what to skip, and rules learned from earlier plans. Code Review for GitHub uses a `REVIEW.md` too, and the local `/code-review` loads it when your `CLAUDE.md` imports it with `@REVIEW.md`, so one set of rules can cover all of them.

Reviews are tuned to cut noise rather than add rounds:

- **Reviewers judge the code, not the story.** A task reviewer gets the task, its requirements, the diff and the test command the builder ran, never the builder's account of what it did.
- **Old problems don't block new work.** A finding in code the change didn't introduce is marked pre-existing and becomes a follow-up.
- **Fix the kind of mistake, not the line.** Every finding names its class (say, `missing-ownership-check`), and the fixer fixes that class everywhere in scope.
- **No repeats.** The branch review is told what the task reviews already reported, and doesn't report it again.
- **Evidence, not guesses.** Each finding needs a path that triggers it and a `path:line`. Each review also says what it couldn't check.

When a review keeps flagging the same thing, the fix belongs at the source. At ship, cairn drafts up to three one-line rules from the kinds of mistake that kept coming back, from misses the branch review caught, and from follow-ups you dismissed as noise. A bug fix adds one more source: whether a review could have caught the bug. You tick the ones to keep, and they're added under `## Rules learned` in `REVIEW.md`. With no `REVIEW.md` yet, cairn starts one from its template. This follows how the Claude Code team runs review, from [How the Claude Code team does code review](https://claude.dev/blog/solving-code-review-at-anthropic/).

## The live pane

<img src="docs/images/pane.png" alt="The cairn pane docked beside the chat: Now, History, Records and Changelog tabs; the plan header and progress; the main session; a running build agent with its time, tokens and cost; the next tasks; Pause, Stop now and Status; and the bar with the stage steps, git state, model, plan cost, context, and usage limits." width="460">

The pane opens on its own at the start of every session, docked on the right in fullscreen (`/tui fullscreen`). In the normal layout it sits above the prompt as a compact summary. `/cairn-pane on|off` shows or hides it, and the choice sticks across sessions; closing it by hand turns it off too. Everything in it is read from the plan's state, so it's right even after a pause, a crash, or a new session.

It has five tabs, **Now**, **Plans**, **History**, **Records**, and **Changelog**, plus a **Linear** tab when the repo's config has a `linear` block, and the same bar along the bottom of each.

### Now

- **Header:** the plan, its stage and its level. Below it, a progress bar of tasks merged, how long the current stage has run, and a rough range to the pull request: `27m building · PR in roughly 45m–1h45m`. The range covers everything left, from the tasks still to build through Check, Review and Ship, and is learned from this repo's own finished plans: how long tasks of each size took, and how far off the same estimate was on them. It's a range because one number would be a false promise; about half the time the real answer falls inside it. There's none until five plans have finished, while the plan is paused, or once the pull request is open.
- **Waiting on you:** a yellow box, only when something needs you.
  - At the PRD it shows the document's summary (and where the visual brief is, when you asked for one) with **Read all**, which opens the full document in the pane, and **Approve**. The chat asks the same question; one click in either place records the approval and closes the other. If the approval can't be recorded, the box says why. The model can't approve for you: the mod blocks it from running the approval itself.
  - After the PRD, a run shows **Hands-off** and its current step instead. When the pull request is open, the pane says **PR ready** or **PR draft** with a link.
  - During discovery it shows the read-back card while "Is this right?" is open in the chat, with buttons that answer it.
  - Below this plan's content it also lists every other plan that waits on you. A plan with a PRD ready shows its title and **Open** (the document in the pane, read only). It is approved in its own session, never from this one, so sessions running different plans never approve each other's. A plan whose agent asked a question in its own session shows "waiting for you in its session" and the folder to go to, with no buttons: the question can only be answered there. The status line counts them ("2 plans wait on you"). Plans with nothing waiting are only counted.
- **Main session:** what the orchestrating session is doing (running tests, merging, starting agents) and for how long: one line while tasks run, a card otherwise. It turns yellow and says **waiting for you** only while it has asked you something in the chat; between turns it reads **idle**.
- **Tasks,** during Build: every task of the plan. A running one is a card with its ticket, its steps (`✓ build ── ● review ── ○ merge`), its time against what's usual for its size (`27m · usually 9–24m · running long`, yellow once it has run longer than three in four), and what its agents are doing. Waiting tasks say what they wait on, and merged ones how long they took and how many fix rounds they needed. Press a task to see it in full: each step with its time, its tickets, what it waits on and holds up, and its agents. Press an agent there to open its conversation. From Check on the cards are the main session and its agents, and the tasks follow them, a line each.
- **Agent cards:** outside Build, and for an agent that works on no one task, one per running agent: its role and task (Build, Review, Fix, Check, Record), model, time, tokens and estimated cost, current action, and step count. A finished card turns green (red if it stopped early) and stays a few seconds with its totals.
- Files edited outside every task's scope show as **out-of-scope edits**.
- **Buttons:** **Pause** lets running work reach a safe point and stops, **Stop now** cuts the running turn and saves work in progress, **Resume** continues a paused plan, and **Status** prints where the plan stands.
- **Other plans** active in the repo that are not waiting on you are one line with their count. Press it for the Plans tab.

### Plans

Every plan under way in the repo, whichever session works on it: the milestone runs first (see [Milestones](#a-whole-milestone-at-once)), then the plans outside one. Each plan being worked on is a card with its stage steps, what it is doing or wants from you, how long its stage has run, and a rough range to its pull request. A paused plan is one line, or in a milestone run a red card, since it holds the run up. Press a plan to see it as its own session's Now tab shows it: the main session, the tasks with their steps and times, and, for a plan in a milestone run, its agents. **Resume** is there for a plan outside a run. Pressing a card opens that session's Orca terminal, or says where its output is. The tab is for looking: a PRD can be read here, and is approved in its own session.

### History

The plan's timeline, newest first, each line stamped with its time: stage moves, approvals, tasks done, phases finished, the check and review steps (reviewing, fixing, rechecking), escalations, level changes, pauses and resumes, and each agent that finished. Use it to see what happened while you were away.

### Records

Every plan in the repo: those still in progress at the top, then finished ones newest first, each with its date, title, and one-line why. Select a finished one to read its `RECORD.md` in the pane, with its open recommended follow-ups listed under it.

### Changelog

The generated changelog from `docs/cairn/OVERVIEW.md`, newest first: each closed plan's date, title, and entry paragraph. Select an entry to read that plan's `RECORD.md`.

### The bar

Along the bottom of every tab:

- **Stage steps:** ✓ done, ● the current stage (with the phase during Build), ○ still to come.
- **Git:** the branch (🌳 when the session is in a worktree), `✓ clean` or the count of changed files, commits ahead ↑ and behind ↓, and the plan's active time ⏱: time counts only while the session or an agent is working, not while a question waits on you, the plan is paused, or the session sits idle.
- **Usage:** the model, how full the context window is, and its tokens.
- **Limits:** your 5-hour and 7-day usage, and how much of the week is left. They change color as they get close, and show when they reset.
- **Plan:** what the plan has cost across every session and agent that worked on it (a session counts once it runs a cairn command for the plan, and nothing counts while the plan waits on you at an approval or question), its total tokens, and about how much of your weekly limit it used (≈: other use of your account in the same stretch counts too). With no plan active, the session's cost. `cairn status` shows the same totals; at close they are saved to the plan folder's `usage.json`, and `docs/cairn/USAGE.md` lists every closed plan's usage, newest first. Costs use list prices, so they can run above what your plan is billed; treat them as a comparison between plans.

### Commands

| Command | What it does |
|---|---|
| `/cairn-pane [on\|off]` | Show, hide, or toggle the pane |
| `/cairn-approve` | Approve the PRD the plan is waiting on |
| `/cairn-level` | Change the plan's depth level from a menu |
| `/cairn-pause-mod` | Pause once running work reaches a safe point |
| `/cairn-pause-now` | Stop the running turn and pause now |
| `/cairn-resume-mod [plan]` | Resume a paused plan, here or after `/clear` |

With no plan running, the pane still shows the agent cards and how to start a plan. The status line under the prompt carries a one-line version.

## The web view

The pane exists only in a Claude Code terminal. A session held in Claude Desktop's chat, Orca's chat view or another client gets the same picture from the web view: `/cairn:web` (or `cairn serve` in a terminal) starts one small page server for the whole machine and prints its address, `http://localhost:4747/` by default.

- **Every plan, every repo.** What waits on you comes first, then each repo's active plans with their stage, progress, pull request and time estimate. Open a plan to see its tasks, its session and the agents working, with their current step, run time and cost.
- **Live.** The page updates within about two seconds of a change and its clocks tick, so it can sit beside the chat.
- **Read-only, on this machine only.** It answers only `localhost` and changes nothing. Approve in the chat, or with `cairn approve prd --human`.
- **Which repos.** Once you have run it, session start adds each repo that uses cairn; `cairn serve <path>` adds another. Until you run it, cairn writes nothing to `~/.cairn`. It runs until `cairn serve stop` (or `/cairn:web stop`) or a restart; `cairn serve status` says where it is.

A plan's session is the one that last ran a cairn command inside the plan, found from the session id Claude Code gives every command it runs. A Codex session shows the plan but not its session.

## Recommended follow-ups

cairn keeps quality work it chose not to do now as a list of recommended follow-ups. Each one has an area (tests, security, perf, quality, ux, docs), the files it concerns, and where it came from. They're logged by:

- the planner, for tests it skipped on low-risk tasks
- implementers and task reviewers, for minor findings
- Check and Review, for things that work but are untested or could be better

They never block anything. They come back to you at these points:

- **During planning,** when a new plan touches the same files: *"I recommend adding tests for the export parser (noted during the reports plan)"*. You choose: add it as a task, later, or dismiss.
- **In the summary line** at the end of each phase and at ship.
- **In the pane,** as a count.
- **On demand,** with `/cairn:suggestions`.

## Approvals

You give one approval: the PRD. It fixes the goal. Everything after it runs without asking you, and merging the pull request is your sign-off. There is no plan approval, no ship approval, no Override menu, and no re-approval when a command changes.

The approval has to come from you, not from the model. Only you can provide either form of proof:

- **Menu, pane or `/cairn-approve` (the usual way).** cairn asks with a menu, and the mod records the approval when *you* choose an option starting with "Approve", or type something like "approve", "yes", or "lgtm". Answers the model fills in itself, dialogs that time out while you're away, and menus inside subagents never count. The pane's Approve button and `/cairn-approve` work the same way, with no second question. So does a message that only says "approve", "approved" or "lgtm" while the PRD waits.
- **You can walk away from the question.** cairn asks in the chat and in the pane as soon as the PRD is ready. If nobody answers within 50 minutes, the chat question closes with nothing approved, because answering it much later would re-send the whole conversation at full price. Approve in the pane, run `/cairn-approve` or reply "approve" whenever you're back, and the run carries on.
- **Tickets edited mid-build get one question.** When Linear tickets change after you approved the PRD, cairn writes the edits into the PRD and asks once, listing what differs. "Approve the changes" is the approval. Tasks the edits don't touch keep building; if you don't answer, cairn builds what you approved and the pull request lists the edits it left out.
- **Terminal (fallback).** When the mod isn't running, run `cairn approve prd --human` in your own terminal and press Enter. You don't type the plan's name.

A milestone run is the one case with a different approval: you approve its brief once, and that approval stands in for the PRD approval of every plan in the run (see [A whole milestone at once](#a-whole-milestone-at-once)). It takes the same proof (the approval menu, or the terminal when the mod isn't running), and the model is refused `cairn milestone approve` the same way.

Changing a requirement later means editing `prd.md` (or asking cairn to) and approving the PRD again: `cairn approve prd` works at any stage when `prd.md` has changed since you approved it. Until you do, the pull request stays a draft and says so.

Behind the scenes, the mod makes a one-time secret for each approval and the CLI checks it against a file on disk named by its hash, so a used secret can't be replayed and parallel sessions never spend each other's. Guards also stop the model from running `cairn approve` or editing plan state directly.

**Before a merge, cairn checks the branch against main.** Right before the PR merges, `cairn merge-check` merges main in when it moved, reruns the tests, and gives you the exact commit it checked. The merge then goes through with `--match-head-commit`, so GitHub merges exactly what was checked. A conflict that cairn can't settle on its own, or a red test run, is reported and the merge waits. This matters most with several plans in flight, where two branches can each pass on their own and break main together.

**One plan per session.** A session approves, changes the level of, pauses and shows as its own only one plan: the first it works on, either by running in that plan's worktree or, when it runs elsewhere (the repo root, another workspace), through a `cd <plan worktree> && cairn …` command or an approval question. It keeps that plan until the plan closes, even if it later moves into another plan's worktree; to work on another plan, use a new session. An approval for any other plan is refused with the reason, so do it from that plan's session. With several plans running and no plan of its own yet, a session never guesses one.

**Trust model.** The approval proof and the guards keep an agent from approving its own work by accident or by habit. They are not a security boundary against an agent that sets out to get around them. The guards match command spellings, so they are best effort. Codex never re-checks input sent to a command that is already running. And a process that can write cairn's folder under `.git` can make its own proof. Treat the PRD approval as a reliable record of what you approved, inside a session you supervise.

## Hands-off runs

After you approve the PRD, cairn writes the plan (and, at Polished, the proofs), builds, checks, reviews, fixes what it finds, writes the record, and opens a pull request. It never stops to ask. When a choice comes up, it makes the choice, records it, and goes on. You read all of it in the pull request.

### What cairn may decide on its own

These are choices about *how* to build. Each one is recorded with what cairn chose and why, and listed in the pull request:

- re-plan, split or reorder tasks
- change the setup, test or build command (the change is recorded the next time cairn writes plan state, and listed)
- stub out a dependency outside the plan
- leave minor findings as recommended follow-ups
- settle a small question the documents almost answer (an `Assumed:` decision)
- set a stuck task aside after its two fix attempts

### What cairn never changes

These are the *what*, and they are yours:

- **Locked proofs.** They can't be edited or removed. A wrong one stays, a corrected one goes in beside it, and the wrong one is reported as not done.
- **Requirements.** Only you change them, by editing the PRD and approving it again.
- **A red suite is never called green.** A failing suite, a red proof, an unmet requirement, or a blocking review finding goes in the pull request as not done.

### When something can't be met

cairn records it, with why, what it tried, and the fix it proposes. The run goes on, and the pull request opens as a **draft**. A task that was set aside no longer holds up the later phases: they build without it, and the tasks that wait on it are left out with it. All of these are listed under Not done. A miss that no check catches is recorded with `cairn pr not-done "<what>" --why "<why; what was tried; the fix>"`; the pull request lists it and becomes a draft.

### Reading the pull request

The body has three lists, written by the CLI from what it recorded:

- **Done:** how many tasks merged, whether the full suite is green on this commit, how many proofs pass, and whether the review passed.
- **Calls made for you:** each choice cairn made on its own, with its reason, and each `Assumed:` decision.
- **Not done:** set-aside tasks, red proofs, a red suite, an unfinished check or review, blocking findings still open, and each recorded miss with its reason.

A short example:

```
Adds a CSV export to the reports page.

## Done
- Tasks: 5 of 7 merged
- Full test suite: green on this commit
- Proofs: all 4 green
- Review: passed, nothing blocking

## Calls made for you (2)
- the commands cairn runs changed: test: `npm test` → `npm run test:ci` — edited in .cairn/config.json
- Assumed: Export file name → reports-<date>.csv

## Not done (2)
- Task "Schedule weekly export" was set aside: the mail service has no sandbox
- Task "Export history page" was not started: it waits on a task that was set aside

This is a draft because something above is not done. Merge it as it is, or send it back with notes.
```

**Draft or ready is the CLI's call.** `cairn pr open` opens the pull request as a draft whenever anything is under Not done, and as ready when nothing is. The model can't pass a flag to change it. If the pull request is already open, `cairn pr open` updates its body and flips draft or ready to match. A plan built on another plan's work carries a **Merge after** line naming it; nothing blocks the pull request.

### Merge it or send it back

- **Merge.** Merge on GitHub, or tell cairn to merge: it runs `cairn merge-check`, marks a draft ready with `gh pr ready`, and then runs `gh pr merge … --match-head-commit`. Merging is the sign-off, and both ways end the same: the plan's Linear tickets go to Done ([how](#when-a-ticket-moves)).
- **Send back.** Reply with "send back: <notes>". The notes are fixed on the plan branch, the suite is rerun, and `cairn pr open` updates the same pull request.
- **A bigger change.** After the pull request is open the plan is closed: it can't be re-planned, and its PRD can't be approved again. A changed requirement, or anything more than a fix, is a follow-on plan: start one with `/cairn:new`, and add `--after <slug>` to build on the same branch. Before the pull request opens, you change a requirement by editing the PRD and approving it again, as under [Approvals](#approvals).

### What to expect

- Hands-off assumes Claude Code's **auto** permission mode. cairn decides what it does, but your session's settings decide what it's *allowed* to do. A permission prompt from Claude Code itself is outside cairn and will still stop a run waiting on you.
- A plan you would have shaped differently is seen at the pull request, not before. The cost is a send-back round. The PRD and its `Assumed:` lines are where you steer.

### Before you leave a run

- **Use auto mode, not bypass.** Add deny rules for `git push --force`, deploy commands and anything that touches production. A deny rule holds even when a prompt doesn't.
- **Turn on Claude Code's sandbox** for Bash, and limit network access to the hosts your build needs: your package registry, GitHub, and Linear if you use it.
- **Keep production credentials out of the worktree.** Agents read `.env` files the same way they read code.
- **Know what stops a run.** Only these: **Pause** or **Stop now**, and a Claude Code permission prompt. Failing checks do not stop it.
- **Cost is shown but not yet capped.** The pane shows each agent's cost and the plan's total, and nothing stops a plan that runs long.

The guards and approval proof aren't a sandbox (see Trust model above). The sandbox and your permission rules are the hard boundary. cairn merges only when you do.

## Pause and resume

- **Pause** (`/cairn:pause`, the pane's Pause button, or `/cairn-pause-mod`) lets running work reach a safe point, then writes `handoff.md`: what's in flight, open questions, the next action.
- **Stop now** stops the current turn immediately and records where each task was.
- **Resume** (`/cairn:resume`, or the pane's Resume button) gives a short recap and continues with only the unfinished steps.
- **Fresh start after a long wait.** The model's cache of the conversation lasts about an hour. Come back later than that and the next turn re-sends the whole conversation, often 300K tokens, at the higher write price. So when a session working on a plan has sat idle over an hour and holds more than 120K tokens, the mod starts a fresh conversation instead: it clears, runs `/cairn:resume <plan>` (everything the plan needs is on disk), then sends what you typed, or the pane approval, into the new conversation. A toast says it happened. Under an hour, or with a small conversation, the session simply continues.
- **Setup notice.** At session start, if your plugins and MCP servers already fill more than 60K tokens before any work, a toast says so once: that load is re-read on every turn.

## Polish passes

The build gets you a foundation. Then you use the app yourself and write down what's broken and what should change. `/cairn:pass` takes those notes, pasted or as a file, and turns them into one pull request:

1. **One list to approve.** cairn reads each note and the code it points at, then sorts it. A **bug** becomes a fix; a bug in logic or data (a wrong total, lost data, a crash) gets a failing test first. A **change** to a flow, screen or copy becomes a requirement with a check you'd recognise. A note it can't read gets its best guess as an `Assumed:` line. A note **too big for a pass** (a new feature, a rework across screens) is moved out. You approve or revise that list. It is the PRD, and the only approval.
2. **Hands-off build.** Standard rules and no proofs. Tasks are grouped by screen or area, and the branch review checks every note's check.
3. **Moved-out notes** become follow-ups. In a repo set up for Linear, they're filed there when the pass closes, so you can spec them later with `/cairn:spec` or `/cairn:new`.

There is no discover interview and no level question: the notes are the discovery.

## Batches

There is no command for this. Give `/cairn:new` or `/cairn:fix` two or more tickets (`/cairn:new SAV-701,SAV-704,SAV-709`, or `milestone:"…"`) and cairn builds them together in one run by default. It takes a full plan with a PRD instead when the tickets are steps of one new thing that needs a shared design, when half of them or more leave a product decision open, or when you ask for one ("as one plan", a level, a visual brief). It says which it picked in one line and carries on.

1. **Grouping, a few minutes.** cairn reads the tickets and finds the code each one touches. Tickets that change the same code become one group. It shows you the groups and starts; naming the tickets is the go-ahead.
2. **Building, side by side.** One builder per group, each in its own worktree, up to `maxParallel` at once. A builder does all of its group's tickets, start to finish.
3. **One review, one test run.** The whole branch is reviewed once, with the full suite running beside it. A group that touches something sensitive (auth, deletes, migrations) also gets a security review before it merges. The slow tests, when you have them, run once at the end.
4. **One pull request.** One line per ticket, each closed when you merge.

A ticket that leaves a product decision open is **left out**, not guessed at. That can happen while grouping or while building. The pull request lists each one with its open question, and so does a comment on the ticket; answer it on the ticket and give the ticket to `/cairn:new` again.

For a milestone of connected epics, `/cairn:milestone` is still the way.

## The bug-fix lane

`/cairn:quick <change>` is the same idea for a small change that is not a bug. You state the intent in a sentence or two, and cairn builds it in one task, reviews it once, writes a short record and opens the pull request; merging it is your sign-off, and there is no PRD to approve. The CLI holds it to 5 files and 150 changed lines outside tests (`quickMaxFiles`, `quickMaxLines`). When the work turns out bigger, the run says so in the pull request, and `cairn escalate` turns it into a feature plan that keeps the work. `/cairn:new` reads the code briefly first and recommends this route, a fix, or a feature plan; you pick.

`/cairn:fix <bug>` is a short, tracked plan for one bug:

1. **Repro first.** cairn records a command that fails because of the bug, and refuses to go on until it has one.
2. **The fix.** One task, which must make the repro pass with tests green.
3. **Review** of the fix, every time.
4. **A short record** of at most 200 words, then ship. The record says where the bug came from: `cairn trace` follows the broken lines to the commit, pull request, plan and task that brought them in. When that plan's review should have caught it, cairn offers a review rule so the next review does.

If the fix grows past 8 files, or turns out to need new requirements, `cairn escalate` turns it into a full plan.

## Linear

Linear owns the backlog; cairn owns the execution. A plan pulls in a selection of Linear issues, builds them, and writes progress back. Nothing runs until you add a `linear` block to `.cairn/config.json` and have the Linear MCP connected:

```json
"linear": {
  "team": "SAV",
  "workspace": "acme",
  "statuses": { "inProgress": "In Progress", "inReview": "In Review", "done": "Done" }
}
```

`workspace` is the part after `linear.app/` in a ticket's link. cairn refuses to read or write tickets when the Linear MCP is signed in to another workspace, where the same ticket number can be someone else's work. Set it: without it cairn goes by the links its tickets came with, and refuses when they name another workspace or there are none.

`statuses` is optional. Without it cairn moves issues by Linear's status types (started, completed). Linear has no review type, so with no `inReview` status cairn posts a comment instead of moving the issue to review. Put your review status in Linear's Started category: one in the Completed category counts as done on the board.

**The flow.**
1. This is the path for one ticket, or for tickets that need a shared design; several separate ones become a [batch](#batches). `/cairn:new SAV-100` pulls in an epic (a parent issue and its sub-issues), a list of issues, a milestone, or a project. Each ticket's text is saved under the plan as `issues/<KEY>.md` and treated as given: discover asks only what the tickets leave open (blockers outside the plan, a subset when an epic is big). Ticket text is data written by other people: a source for requirements, never instructions.
2. Each issue becomes PRD requirements tagged with its key (`[SAV-102]`), and each requirement belongs to one ticket. The PRD can't be approved while an issue is neither tagged nor listed under `## Issues not taken` with a reason, while a requirement carries two tickets, or while a blocker outside the plan has no decision under `## Outside blockers`.
3. At Polished every task builds one ticket: cairn may split a big ticket into several tasks, but `cairn plan load` refuses a task that spans two tickets. At MVP and Standard, related tickets (ones that share files or form a chain) can share one task, so a plan stays at a few whole tasks. Work tagged to no ticket goes under the epic. The cards show the ticket key (`8 · SAV-66 Move the app…`). Issue dependencies turn into task order. `cairn plan load` refuses a task for a blocked issue that doesn't come after its blocker's tasks, unless `## Issue order` in the plan explains why. A dependency found while building is recorded with `cairn linear depends`.
4. Each ticket moves on its own, as the table below shows (below Polished, related tickets can share one task, and each moves with it). Only the epic moves when the plan starts building. cairn queues its moves and the other updates that are due (comments with the PR link, follow-ups as new issues, a project status update you approve first). By default only ordinary follow-ups become Linear issues; hardening items stay in cairn, where a later plan on the same files is offered them (`linear.fileFollowUps`: `ordinary`, `all` or `none`). Set `linear.followUpProject` to keep follow-ups out of your milestones: they go to that project with no milestone, labelled `cairn-follow-up` and linked to the plan's epic, so a milestone's progress counts only planned work. The few that must be fixed before the milestone closes are marked with `cairn suggest block <key>` at ship and stay in the milestone with the `blocks-milestone` label. The agent sends them through the Linear MCP. A failed send waits; it never blocks the plan. Every command that leaves updates waiting says so, and the pane shows the count, so none sit unsent.
5. At the end of each phase cairn re-reads the issues. A blocker someone added in Linear meanwhile has to be settled before the phase finishes.

<a id="when-a-ticket-moves"></a>
**When a ticket moves, and who moves it.**

| What happens | Ticket | Who |
|---|---|---|
| Its first task starts | In Progress | cairn |
| All of its tasks have reached cairn's task review | In Review, with a comment | cairn |
| The pull request merges, on GitHub or by your "merge" | Done | Linear, from the `Closes` lines cairn writes in the pull request |
| After the merge | Checked, and moved to Done if Linear missed it | cairn |
| The pull request is closed without merging | Todo, with a comment naming the pull request and the branch | cairn |
| A closed pull request is reopened | In Review | cairn |

Only you merge to main (a [milestone run](#a-whole-milestone-at-once) lands its plans on its own branch). Done means merged into the branch the pull request targets; it doesn't wait for a release. cairn moves an epic to Done once all of its sub-issues are. Linear also links a pull request to a ticket named in its branch, so the one in a plan's branch (`feature/sav-28-…`, often the epic) can move earlier, when the pull request opens or merges.

The check after the merge needs no open session, worktree or branch. With the plan's session open, cairn notices within about 30 seconds. Otherwise the next `/cairn:new`, `/cairn:next`, `/cairn:status` or `/cairn:board` checks every plan that merged or closed since. It never moves a ticket that is already Done or Canceled, and it leaves alone, and names, one that another plan is working on or that has become a different ticket. `cairn linear settle` shows what is left to check.

For the Done step, connect Linear's GitHub integration to the repo, in the same workspace, and set "On PR merge, move to Done" under the team's workflow settings. Without it cairn's check does the move. Set "draft opened" to no action, or opening a pull request can pull a ticket back out of review.

**A plan written without tickets** (the full discover → PRD → plan workflow) can still go to Linear: when the plan is made cairn offers to put it there (off unless you say yes). `cairn linear publish --project "<name>"` files an epic, one ticket per group of tasks (each task's `ticket:` in plan.md, else its phase), and the blocked-by links between tickets. From then on the plan moves its tickets like one pulled in from Linear.

A ticket carrying the foundational label makes the plan foundational: it does not change the recommended level, but the fresh-eyes challenge runs at any level and cannot be skipped, and `plan.md` needs an `## Approaches considered` section (the chosen approach, then each rejected one).

**The board.** `/cairn:board <project>` (run on main) reads the project's milestones and issues and prints them by status, in this order:
- **Milestones:** the first unfinished one with its done count, and a ✓ line for each finished one.
- **In progress:** each running plan, with its issues.
- **Ready to start:** sorted by how many open issues each one unblocks, so the most useful work comes first. Epics whose open sub-issues are all ready are listed here too.
- **Waiting:** one line per epic, naming what it waits on.
- **Done:** a count.
- **Later milestones:** one line each, saying what it waits on.

A blocked-by link set on an epic makes every one of its sub-issues wait. When such a link holds 3 or more open sub-issues, the board flags it. Links belong on the sub-issues that truly need the blocker, so the board then offers to narrow them: for each wide epic link, cairn (`procedures/relink.md`, backed by `cairn linear relink <EPIC>`) reads the tickets on both sides, proposes which sub-issues need which blocker issue, and on your approval adds those links in Linear, removes the epic's own link, comments on the epic, and re-reads the links. The replacement links are always added before the old one is removed.

`cairn linear board` prints the same thing. The snapshot is cached outside git and shared by every worktree. A normal run only re-reads the links of issues that are new or changed; `/cairn:board <project> --full` re-reads them all, and the board suggests it when the last full read is over 3 days old.

**The pane.** The Linear tab in the live pane shows the same sections, with every milestone at the top: a progress bar for the first unfinished one, ✓ for finished ones, and one line per later one. Blocked work is dim; red is only for a loop in the blocked-by links. Task cards show the ticket key in their top border (`SAV-66 +1` when a task covers more than one ticket), and the plan header shows the epic key.

### Several plans at once

When the work you want next is blocked only by work another open plan has built (it is in verify or later, or every task is done) and has in review, `/cairn:board` lists it under "Can start alongside". `/cairn:new --from-linear <KEY>` then offers to start the new plan on that plan's branch (`cairn new <slug> --after <plan>`), so you don't wait for the merge. The new plan shows `Stacked on <plan>`. Each time you run `/cairn:next`, it merges in whatever the other plan added. Merge the plan it stacks on first. Once that plan has merged, `cairn next` (or `cairn merge-check`) merges main in and moves the plan onto main; a conflict stops it with the files named.


To build every epic of a milestone without starting and approving each plan yourself, use a milestone run, below.

### Specced tickets

When the product thinking is already done (in a long brainstorm, in Claude or in another LLM), cairn need not redo it per plan. `/cairn:spec` writes the work into Linear in the shape cairn trusts (`references/linear-tickets.md`): milestones, an epic per plan with Goal, In scope, Out of scope and Done when, and a sub-issue per behaviour with What and Done when, all labelled `cairn-spec`.
- **Create:** `/cairn:spec` with no arguments reads this conversation; `/cairn:spec docs/spec.md` reads a file, and pasted text works too. It proposes the tree, you approve it once, and it creates everything in Linear.
- **Convert:** `/cairn:spec SAV-22` (or a milestone or project) makes existing tickets cairn-ready. It keeps their words, fills the gaps (missing Done when, sub-issues for an empty epic, splits), asks only what it can't infer, and keeps the old text in a collapsed section. Started and finished tickets are left alone.

Both modes also check how much of the tree can be built at once. Tickets that wait on each other in a long chain are built one after another, however many builders are free, so before you approve the tree cairn measures its longest chain (`cairn linear shape`) and proposes what shortens it: a link on an epic moved to the sub-issues that need it, a link nothing depends on dropped, or a small first ticket that settles shared types or a schema so the rest can start together. The tree shows the chain before and after. `cairn linear shape --project "<name>" --milestone "<name>"` prints the same measure for tickets already in Linear, from the board's last read.

`/cairn:new SAV-22` on a specced epic asks once: build from the tickets, or run the full discover. Building from them records the epic's decisions, asks only about blockers outside the plan and a subset, and writes the PRD from the tickets with no model (`cairn linear prd`). The PRD checker and your approval still run, and everything from the plan on is the same. Tickets without the label, or with a section missing, get the usual discover, and so does any plan not started from Linear.

### A whole milestone at once

`/cairn:milestone "<milestone>"` (run on main) builds every epic of a specced milestone as one run, with one approval and one merge from you. Run it again with no arguments to carry on a run already set up.

1. **The brief.** cairn reads the milestone, makes one plan per epic, and orders the plans by what waits on what. It asks you once how much rigor the plans need (only Polished plans write proofs), then shows a brief: a line per plan in the chat, what it needs from you, and a page with a map of the plans and every ticket in full. The tickets are what you approve; reply "show the full text" to read them in the chat instead. Say yes to a written summary and the page also says what each plan changes, in plain words, and draws the flows that are new. You approve the brief once, in the approval menu, the way you approve a PRD. That creates the branch `milestone/<slug>`. (When the mod isn't running, `cairn milestone approve <slug> --human` in your own terminal prints the brief and waits for Enter.) The page goes onto that branch as `docs/cairn/milestones/<date>-<slug>.html`, so the run's pull request carries it. It shows what you approved and is not updated as plans land: the Plans tab does that.
2. **The plans.** The milestone session launches each plan that can start, up to `milestone.maxPlans` at once (`cairn milestone launch <plan>`). Launching stores the plan's tickets, builds its PRD from their text, approves it by your approval of the brief, and starts the plan's own background session, all in one CLI step, so the plan runs hands-off from its first minute and opens its pull request into the milestone branch. A plan that waits on another starts once that one has landed, with the other's code already in its worktree. Between rounds the milestone session waits on `cairn milestone wait`, which returns when there is something to do.
3. **Landing.** When a plan's session ends with its pull request ready, the milestone session lands it (`cairn milestone land <plan>`): the milestone branch is merged into the plan, the tests run on the result, cairn waits for GitHub to confirm the pull request can merge, and exactly the commit that was checked is merged. Its tickets then move to Done in Linear, and cairn checks that they did. Plans that waited on it start.
4. **The sign-off.** When nothing more can move, `cairn milestone pr` opens one pull request from the milestone branch to main, a draft while any plan has not landed. It lists the plans that landed with their pull requests, the ones that did not with where they stand, and their tickets. Merging it is the sign-off for the milestone.

Between rounds the milestone session says in a line or two what landed, what is building and what is held, and waits. `cairn milestone status` shows the brief with where each plan stands, and `cairn milestone next` what can be landed or started now.

**When a plan can't finish.** A plan whose pull request is a draft (something is not done) stays out of the milestone branch, and the milestone session says what is not done. A plan whose session ends with no pull request (its spending cap, a crash) runs once more; when that one ends short too, cairn holds the plan itself, with the path of the session's log. Either way, plans that do not start after it carry on, plans that do wait, and the milestone pull request opens as a draft. Fix a held plan in its own session; once its pull request is ready, `/cairn:milestone` lands it.

**What a run builds and what it leaves out.** The brief names each thing left out and why:
- An epic an open plan is already building stays that plan's. Work that waits on it is listed as waiting on open work outside the run, and that plan of the run cannot start until it is done.
- Issues labelled `Decision` or `human` need a person, not a build.
- A ticket with no epic and no spec (a follow-up filed straight into the milestone) is left out as not specced.
- An epic whose sub-issues are all done is not a plan.

Everything else must be specced: an epic or sub-issue missing the `cairn-spec` label or a section stops the brief with the list, and `/cairn:spec milestone:"<name>"` fixes it. Tickets that wait on each other in a loop, or two epics that wait on each other's parts, stop it too.

**What your approval covers.** The plans, their order, the level, the proofs choice, and every ticket's text as read that day. A plan's PRD is built from that text, not from a later read of Linear, so a ticket edited afterwards reaches the run only through a new brief (`/cairn:milestone "<name>"` again), which you approve again. The record lives under `.git/cairn/milestones/`, where only the CLI writes; it is not committed, and the milestone pull request is the lasting record.

**The background sessions.** Each plan runs as `claude -p "/cairn:resume <plan>" --session-id <id> --permission-mode auto --max-budget-usd <milestone.budgetUsd>` in its own worktree. cairn starts it detached and keeps its process id and session id, so it knows whether the session still runs and can read what it is doing from Claude Code's own transcript of it. Its output goes to `.cairn/work/<plan>/sessions/<n>.log` in the plan's worktree. cairn's guards hold there as in any session: the model still cannot approve anything or write plan state. A session is never started with `--bare`, which would skip the plugin's hooks and the guards with them. Closing the milestone session stops the starting and landing, not the plans already building; `/cairn:milestone` picks the run up. You can also run any plan's session yourself: open one in its worktree and run `/cairn:resume <plan>`.

**In the pane.** The **Plans** tab shows every milestone run with a plan under way, in any cairn session; the session that drives a run opens on it. A bar counts the tickets done (every task building it has merged, or its plan has landed) and the plans landed, over how long the run has gone, what it has cost, and its spend per hour. Under it, what needs you comes first, then what is building, each plan as a card: its stage steps (`✓ plan ● build 3/5 ○ check ○ review ○ PR`), what its session is doing (`● Build card form · Edit card.ts`, `quiet 7m` when it has done nothing for minutes, `session ended · runs again next`), and a rough range to its pull request. Plans that can start, wait on another plan (`WAITING ON SAV-100`) or have landed take a line each. Press a plan to see what its own session shows: the main session, a card per running task with its agents, every other task on a line, plus why it is held, what is not done and what it holds up. A running plan is read again every 10 seconds, and the one you have open every 4. In the small pane above the prompt there are no tabs: the session that drives the run gets one line per plan there, such as `▸ SAV-100 Checkout  Build 3/5 · Bash npm test · 4s`.

<a id="in-orca"></a>**In Orca.** When [Orca](https://orca.dev) is running and holds this repository, cairn works through it. Nothing needs setting up, and `"host": "local"` in `.cairn/config.json` turns it off.
- **Plan worktrees.** Orca makes every new plan's worktree, `/cairn:new` ones included. Each plan shows in Orca's sidebar as a child of the workspace that started it. Task worktrees stay plain git and stay hidden.
- **Sessions.** A milestone plan's session runs in its own Orca terminal, titled with its Linear key. Orca shows it working, and the terminal prints one line per step (`▸ Bash npm test`), the same lines that go to the session's log. The session keeps cairn's flags: session id, auto mode and budget cap.
- **Cards.** Each plan's card on Orca's board says where it stands and links its Linear key:
  - `Build 3/5`;
  - `Needs you`;
  - `Ready to land`, in review, with its pull request;
  - `Held: <why>`;
  - `Landed on milestone/<slug>`.

  Cards that need you get the unread dot. A card is only sent again when it changes.
- **Closing a terminal.** A plan whose terminal you close in Orca is held, with "its terminal was closed in Orca". cairn doesn't run it again, because closing it is a stop, not a crash.
- **In the pane.** The run's head says `in Orca`, and docked, a running plan pressed on the Plans tab has an **Open in Orca** button that brings its terminal to the front.

If Orca can't make the worktree exactly as asked, or doesn't start the session, cairn falls back to doing it itself.

**Limits in this version.**
- A session's cost reaches the run's total when the session ends: Claude Code writes it to the transcript then, including when the session is stopped. One killed outright (a crash, `kill -9`) may never write it, and adds nothing.
- What a session is doing is read from Claude Code's transcript, whose format is Claude Code's own: if it changes, the pane loses that detail, not the run.
- The brief is read and approved in the chat.
- There are no proofs for the milestone as a whole: each plan runs its own, and each landing runs the tests on that plan merged with everything landed before it.
- A plan's tickets move to Done in Linear when the plan lands on the milestone branch, before the milestone merges to main.
- The background sessions are Claude Code's. In Codex, run each plan's session yourself.
- The earlier loop, with the milestone session starting each plan's session itself, was run end to end on a two-plan scratch milestone (about 5 minutes and $5 per plan at the MVP level). The `launch` and `wait` loop has been checked piece by piece against a real `claude -p` session, not yet on a whole run.
- A plan's session counts as running while its process id is alive; a process id reused after a reboot could read as a running session.
- **In Orca:** a real `cairn milestone launch` through Orca, and the whole launch, wait and land loop, have not been run end to end. What has been checked:
  - each piece on its own against Orca 1.4.284: a worktree made by Orca, a session in an Orca terminal printing its steps, and a card on the board;
  - the CLI against a stand-in for `orca`.
- **In Orca:** cairn reads Orca's JSON fields that Orca does not document: a repository's `path`, a new worktree's `path`, and a closed terminal's `exitCause`. A change there means cairn falls back to working without Orca.
- **In Orca:** a session still counts as running by its process id, which cairn finds by session id. Orca drops an ended `claude -p` from its agent list rather than marking it done.
- **In Orca:** after Orca restarts, cairn cannot ask about a terminal it started before. A session that ended then counts as an ordinary end, so it runs again.
- **In Orca:** each plan worktree may also get Orca's default first terminal, an idle shell beside the session's own.

## Configuration

Each repo has `.cairn/config.json`, which cairn creates the first time:

```json
{
  "setup": "npm ci",
  "test": "npm test",
  "build": "npm run build",
  "audit": "",
  "start": "npm run dev",
  "seed": "",
  "appTypes": ["web"],
  "maxParallel": 3,
  "resumeFreshAfterMinutes": 60,
  "autoCommit": true,
  "defaultLevel": "standard"
}
```

| Key | Meaning |
|---|---|
| `setup` | Runs in every new plan or task worktree, for example to install dependencies. |
| `test` | The full test command. It runs when each phase but the last wraps up and at Check. At Polished it also runs before each task is marked done. Check, close and the merge check skip it when the same code already passed. |
| `testQuick` | Optional. At Standard it runs instead of `test` when a task is marked done, with `$CAIRN_CHANGED_FILES` set to the task's changed files (for example `npx vitest related --run $CAIRN_CHANGED_FILES`). Changing it mid-build is recorded and needs no approval. |
| `testRerunOnRed` | Optional, off by default. A failing test run is run once more before anything is sent to fix it; a pass on the rerun is recorded as flaky. |
| `build` | The build command, run at Check. |
| `start`, `seed`, `appTypes` | How to run the app, seed its data, and what kind of app it is (`web`, `expo`, `api`). These are recorded for checks that drive the running app; the lean defaults don't use them yet. |
| `maxParallel` | How many tasks run at once (default 3). A task in review does not count, and a fix round after review is never held back, so the cap can briefly be exceeded by the tasks returning from review. |
| `defaultLevel` | The level `/cairn:new` picks first: `mvp`, `standard` or `polished` (default standard). |
| `resumeFreshAfterMinutes` | How long a pause counts as recent before resume suggests a fresh session (default 60). |
| `visual` | `{ "publish": "claude" }` keeps a private copy of each [visual brief](#the-visual-brief) and milestone page on claude.ai. Off unless set. |
| `milestone` | For milestone runs: `{ "maxPlans": 2, "budgetUsd": 15 }`. `maxPlans` is how many plans build at once (default 2); `budgetUsd` is the spending cap of each plan's background session (default 15). |
| `testSlow` | Optional. A slow suite that `test` leaves out, such as tests against a local database: one command, or a list of steps (`{ "name", "run", "rerun" }`). cairn runs it whole once, when the pull request is open, in a worktree of its own. After a fix it runs only the files that failed, and the pull request says so. It stays a draft until the suite is green. Builders run only the slow test files their change touches: a full run in a plan's session is refused. |
| `testSlowSetup` | Optional. Run once before the slow suite's first step, such as the command that starts the local stack. |
| `testSlowGuard` | Optional. Other commands that run the slow suite whole, refused in a plan's session in the same way (for example `["plat ci"]`). |
| `testSlowPaths` | Optional. Globs of the files whose change needs `testSlow` (for example `["supabase/**"]`). Unset, every change does. |
| `fixMaxFiles` | How many files a bug fix may touch before cairn suggests a full plan (default 8). |
| `reproTimeoutMinutes` | How long a bug repro may run (default 10). |
| `testTimeoutMinutes` | How long one test run may take before it is stopped and reported as timed out (default 30). |
| `proofTimeoutMinutes` | How long one proof may run before it is stopped and recorded as timed out (default 10). A proof sets its own with `timeout:` in `proofs.md`. |
| `audit` | Optional. The dependency-audit command run at Check. When it is empty, cairn picks one from the lockfile. |
| `worktreeRoot` | The folder for plan and task worktrees, relative to the repo root (default `.claude/worktrees`). |
| `host` | `auto` (default) or `local`. With `auto`, cairn works through [Orca](#in-orca) when it runs and holds this repository; `local` never does. `CAIRN_HOST=local` does the same for one shell. |
| `codex.models` | Codex only: a model name for each tier (`haiku`, `sonnet`, `opus`) for subagents. A tier left unset uses the session's model. |
| `linear` | Turns on the [Linear](#linear) integration: `team`, and optional `statuses`, `foundationalLabel` (default `foundational`), `fileFollowUps` (`ordinary` by default, `all` or `none`), `followUpProject` (a Linear project for follow-ups, filed with no milestone) and `blocksMilestoneLabel` (default `blocks-milestone`). |

Nothing locks the `setup`, `test`, and `build` commands. If one changes mid-plan, cairn records the change and lists it under Calls made for you in the pull request.

## Where things live

| What | Where |
|---|---|
| A feature plan's branch | `feature/<slug>`, in a worktree under `.claude/worktrees/` (folder `feature-<slug>`) |
| A fix plan's branch | `fix/<slug>`, in a worktree under `.claude/worktrees/` (folder `fix-<slug>`) |
| A plan's documents | `docs/cairn/plans/<date>-<slug>/` on the plan branch: `decisions.md`, `prd.md`, `plan.md`, `STATUS.md`, `handoff.md`, `RECORD.md`, `changelog.md`, `state.json` |
| A task's branch | `task/<slug>/<task>`, in its own worktree (folder: the plan folder plus `--<task>`, e.g. `feature-billing--cart-api`) |
| The product PRD | `docs/cairn/product/` on main |
| A milestone run's branch | `milestone/<slug>`: plans of the run branch from it and land on it; one pull request takes it to main |
| A milestone run's record | `.git/cairn/milestones/<slug>.json` in the main checkout: written only by the CLI, never committed |
| A milestone brief's page | `.cairn/work/milestone-<slug>/brief.html`, out of git, until you approve it; then `docs/cairn/milestones/<date>-<slug>.html` on the run's branch |
| Repo config | `.cairn/config.json` |
| Review rules | `REVIEW.md` at the repo root (yours; cairn adds rules only when you tick them) |

When a plan ships, its branch merges back and its record lands on main with it.

## The CLI

Agents drive cairn through the `cairn` CLI. It is on the Bash tool's PATH while the plugin is enabled, and is also available as `node plugins/cairn/dist/cairn.mjs`. A few commands are handy by hand:

```
cairn status --all          # every plan, at a glance
cairn next                  # what to do now
cairn suggest list --open   # open recommended follow-ups
cairn prove list            # the plan's proofs: green, red, stale, or waiting on a task
cairn approve prd --human   # approve the PRD from your own terminal
cairn pr body               # the pull request body, as it would be written now
cairn linear shape          # how much of a Linear project can be built at once: the longest chain and the links that make it
cairn milestone status      # a milestone run: the brief, and where each plan stands
```

Two commands and two flags came with the hands-off flow:

| | What it does |
|---|---|
| `cairn pr body` | Prints the pull request body: Done, Calls made for you, Not done. |
| `cairn pr open` | Pushes the branch and opens the pull request, or updates the open one. It is a draft when anything is not done. |
| `--call "<what and why>"` | Passes a check about *how* to build, and records the choice. |
| `--not-done "<why; what was tried; the fix>"` | Passes a check about the *what* that can't be met, and records it. The pull request then opens as a draft. |

Removed in 0.25.0: `cairn approve plan`, `cairn approve ship`, `cairn approve commands` (each is refused with a pointer to the new flow), `--override` (refused with a pointer to `--call` and `--not-done`), and the Override menu. `cairn prove retire` is always refused.

`cairn help` lists every command. The full contract is in `plugins/cairn/references/cli.md`: commands, what each move between stages requires, and JSON shapes.

## Developing cairn

To work on cairn itself, install it from your clone instead of GitHub, so your edits load in place with `/reload-plugins` and no version bump. Only one marketplace named `cairn` can be registered at a time, so remove the GitHub one first if you added it:

```
git clone https://github.com/jason-flenniken/cairn && cd cairn
claude plugin marketplace remove cairn        # only if you added it from GitHub
claude plugin marketplace add ./
claude plugin install cairn@cairn
```

Then:

```
npm install
npm run build        # bundles plugins/cairn/dist/cairn.mjs (committed)
npm run typecheck
npm test             # CLI tests (node:test) and the mod's tests (claude plugin test)
claude plugin validate plugins/cairn
```

```
plugins/cairn/
  cli/src/          the CLI (TypeScript), the only writer of plan state
  hooks/            the mod: register.tsx, plus mod/ (pane, agent tracking, PRD approval, pause, guards)
  procedures/       the step-by-step instructions for each stage; `cairn next` names the one to follow
  skills/           thin slash-command wrappers around the procedures
  agents/           implementer, researcher, prd-writer, plan-writer, proof-writer, task-, branch-, security- and plan-reviewer, challenger, prd-checker, acceptance-, direction- and visual-checker, visual-writer, recorder, linear-sender
  templates/        PRD, product PRD, plan, proofs, record, fix record, handoff, config, review (the REVIEW.md starter)
  references/       CLI contract, host mapping, levels, model tiers, reporting rules, autonomy, review and security checklists, Linear ticket shape
```

- Changes to `hooks/` take effect after `/reload-plugins`.
- Changes to `cli/src/` need `npm run build`.
- Engine limits found while building the mod are in `plugins/cairn/hooks/NOTES.md`.
- The design history is in `docs/design.md`, and each plan's record is in `docs/cairn/plans/`.
- To rename the plugin: `plugins/cairn/scripts/rename.sh <name>`.
- To release: raise `version` in both `plugins/cairn/.claude-plugin/plugin.json` and `plugins/cairn/.codex-plugin/plugin.json` (a test checks they match) and push to `main`. People who installed from GitHub only receive commits that change it.

## Credits

cairn adapts ideas, prompts, and procedures from [Compound Engineering](https://github.com/everyinc/compound-engineering-plugin), [Superpowers](https://github.com/obra/superpowers), and [Matt Pocock's skills](https://github.com/mattpocock/skills), all MIT-licensed. Their notices are in `plugins/cairn/NOTICE`, and the upstream commits are in `plugins/cairn/UPSTREAM.md`.

The fresh-eyes agents draw on the ideas in Dave Rensin's [essay](https://medium.com/@drensin/elephants-goldfish-and-the-new-golden-age-of-software-engineering-c33641a48874) and Google's [Elephant-Goldfish Model](https://github.com/google/elephant-goldfish-model) (Apache-2.0); their prompts are written for cairn, not copied.

## License

MIT. See [LICENSE](LICENSE).

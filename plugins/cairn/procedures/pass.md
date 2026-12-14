# Pass

Take the user's notes from testing the app (things that are broken, flows and screens to change) to one pull request. Each note becomes a requirement on one list the user approves: that list is the PRD, and its approval is the only one. After it the run is hands-off (`references/autonomy.md`), with Standard rules and no proofs. A note too big for a pass is moved out: it becomes a follow-up, filed in Linear when the repo is set up for it.

Templates live in `templates/`, next to this `procedures/` folder. Talk to the user per `references/reporting.md`. `cairn` is on PATH; if not, run `node "${CLAUDE_PLUGIN_ROOT}/dist/cairn.mjs"`.

## 1. Check
Run `cairn status --json`.
- No plan, or the status reports no plan: go to step 2.
- A plan whose `state.source` is `notes`: say which stage it is in, run `cairn next --json` and follow the procedure it names. Stop this procedure.
- Any other plan: you are inside another plan's worktree. Say so in one line and ask the user to start the pass from the main checkout. Stop.

**Done when:** you are on a non-plan branch, or routed to a running pass.

## 2. Take the notes
The arguments are the notes, pasted, or the path of a file that holds them. Do not read the code, start agents or ask anything yet: the notes go in as given.
- A path that exists: use it as it is.
- Pasted text: write it word for word, with the Write tool, to a new file outside the repo (the session's scratch or temp folder, `pass-notes.md`), and use that path. Do not pass notes through a shell heredoc: a line in them could end it early.
- No arguments: ask the user in one line to paste the notes or give the file path, and end your turn.

When the repo has no `.cairn/config.json` yet, first detect the test command the way step 3 of `procedures/new.md` does, take the detection it would recommend, write and commit the config, and say in one line what it holds and that `/cairn:init` reviews it.

Pick a short title from the notes ("Polish pass: onboarding and settings") and a kebab-case slug (`pass-<date>-<area>`, for example `pass-12-14-onboarding`). Do not ask about either.

**Done when:** you hold the notes (a path or the text), a title and a slug.

## 3. Start the pass
Run `cairn new <slug> --title "<title>" --notes <path>`. It saves them as `notes.md` in the plan folder, sets Standard rules, and starts the plan at the PRD. No level or proofs question is asked.

Tell the user the plan worktree path in one line. Never move the session into the worktree with a worktree-entering tool; run every later command as `cd <plan worktree> && cairn <command>`.

**Done when:** `cd <plan worktree> && cairn status --json` shows the stage `prd` and `state.source` `notes`. Then run `cairn next --json` and follow the procedure it names: `procedures/prd.md`, whose step 1b writes the list from the notes.

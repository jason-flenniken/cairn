# Set up a repo

Get a repo ready for cairn, or refresh that setup: the commands cairn runs, a short project context block every agent starts with, and the review rules. Run it once when cairn first meets a repo, and again when session start says the project context names paths that moved.

Templates live in `templates/`, next to this `procedures/` folder. Talk to the user per `references/reporting.md`. `cairn` is on PATH; if not, run `node "${CLAUDE_PLUGIN_ROOT}/dist/cairn.mjs"`.

## 1. Where things stand
Run `cairn context --json` at the repo root. It says whether the config exists (`config`), whether `REVIEW.md` exists (`reviewRules`), and where the project context stands (`block`: its file, the commit and date it was verified against, how many lines, and `gone`, the paths it names that are no longer there). `target` is the file a new block goes in, and `stampLine` is the opening line to give it.

Work on the base branch with a clean working tree, since each step commits a small file. On a plan branch, say so in one line and stop.

**Done when:** you know which of the three exist.

## 2. The commands cairn runs
Skip when `config` is true. Otherwise follow step 3 ("Repo config") of `procedures/new.md` exactly as written, then come back here.

**Done when:** `.cairn/config.json` exists and is committed.

## 3. Project context
The block holds only what the code cannot say for itself. An agent reads it before every task, so each line must earn its place.

**What goes in**, each line with the path it rests on in backticks:
- **Running and checking:** a command's caveat a newcomer would hit (an order that matters, a slow suite and its faster stand-in, a step that needs a tool installed). Not the commands themselves: those are in the config and the manifest.
- **Conventions that differ from the defaults:** where this repo does something other than what its language or framework does by default.
- **Known pitfalls:** something that has gone wrong here, with the commit, test or file that shows it.

**What stays out:** directory trees, the stack, a list of scripts, anything a reader gets from the manifest or the README, and anything you could not verify. A rule a lint or CI check already enforces stays out too: the check is the rule.

**Size:** 25 lines at most. Over that, cut the weakest lines; never raise the limit. Ten lines of evidence make a ten-line block.

**No block yet** (`block` is null). Dispatch one `researcher` (`model: sonnet`, `description` "Research · project rules") with the repo path, a path in the session's temp folder to write to, and this question: which command caveats, conventions that differ from the defaults, and pitfalls does a builder need here that the code does not state, each with `path:line` or a commit as evidence? Tell it to read the manifest and scripts, the CI config, the existing `CLAUDE.md`, `AGENTS.md` and `REVIEW.md`, and the commits that fixed or reverted something. Check every line it returns yourself before using it: open the path, and run a command's script far enough to see the caveat is real. Drop what you cannot confirm.

**A block exists.** Refresh it. For each line, open the path it names and confirm the line still holds; fix or drop a line whose path is in `gone`. Drop a line a check now enforces. Do not drop a line only because nothing has failed lately: a rule that works leaves no trace. Add a line only with new evidence. The refreshed block is no longer than the old one unless the user adds to it.

Write the block in this shape, leaving out a section with nothing in it:

```
<the stampLine from step 1>
## Project context
### Running and checking
- <caveat> (`<path>`)
### Conventions that differ from the defaults
- <convention> (`<path>`)
### Known pitfalls
- <pitfall> (`<path or commit>`)
<!-- /cairn:context -->
```

Show the user the whole block and ask once with AskUserQuestion: "Write this project context?" with options "Write it (Recommended)", "Change it" and "Skip". On "Change it", take their notes, apply them and ask again.

Put it in the `target` file, at the end, creating the file when there is none. Replace an existing block between its two markers. Never change a line outside the markers: the rest of that file is the user's own. Commit: `git add <target> && git commit -m "chore: cairn project context"`.

**Done when:** the block is committed and `cairn context` shows it with nothing under `gone`, or the user skipped it.

## 4. Review rules
Skip when `reviewRules` is true. Otherwise ask once with AskUserQuestion whether to start a `REVIEW.md`, the file cairn's reviewers and builders read for this repo's rules ("Start one (Recommended)", "Not now"). On yes, copy `${CLAUDE_PLUGIN_ROOT}/templates/review.md` to `REVIEW.md` at the repo root, fill "What failure looks like here" and "Skip" from what step 3 found (generated files, lockfiles, the costly ways a change goes wrong here), delete the sections you cannot fill, and commit: `git add REVIEW.md && git commit -m "chore: add review rules"`.

**Done when:** `REVIEW.md` exists and is committed, or the user said not now.

## 5. Say what was set up
One or two lines: what was written or refreshed and where, and that `/cairn:new` or `/cairn:fix` starts work.

**Done when:** the user has that line.

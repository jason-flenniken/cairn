# Linear settle

Check that a finished plan's tickets are right in Linear, and fix the ones that are not. Linear moves a ticket to Done by itself when the pull request that says `Closes <KEY>` merges; this is the check afterwards. A pull request closed without merging sends its tickets back to Todo with a comment, and one that is reopened brings them back to review.

It works from any folder of the repo and needs no plan worktree, so a plan whose worktree or branch is gone is checked too. In a plan worktree it covers only that plan.

Talk to the user per `references/reporting.md`. `cairn` is on PATH; if not, run `node "${CLAUDE_PLUGIN_ROOT}/dist/cairn.mjs"`.

**Who does what.** The main thread dispatches the `linear-sender` agent (`model: haiku`, `description` "Record · Linear tickets") in the background for the job "check the tickets" and carries on; it never waits on it. Give it the folder to run in, the plugin root, and the plan's slug when only one plan is meant. The sender runs steps 1 to 4. Only one `linear-sender` runs at a time: when one is running, dispatch this after it returns. Step 5 is the main thread's.

The Linear tools are named here by their base name (`get_issue`, `list_issues`, `save_issue`, `save_comment`); the prefix differs between installs. With no Linear tools available, say so in one line and stop: nothing is lost, and the next `cairn next` or `cairn status --all` names the same plans again.

## 1. List what to read
Run `cd <folder> && cairn linear settle [<slug>] --json`. `read.issues` and `read.epics` are the ticket keys to read. When `plans` is empty there is nothing to check: return that and stop. It lists at most 8 plans, newest first; `more` counts the older ones, which the next check takes.

**Done when:** you hold the keys, or there is nothing to check.

## 2. Read them from Linear
Read every key in `read.issues` and `read.epics` with `get_issue`, and every sub-issue of each key in `read.epics` with `list_issues` and `parentId`, following `cursor` while `hasNextPage` is true. Ask for `fields: ["id", "title", "url", "status", "statusType", "parentId"]` only. Build one JSON object:

```json
{
  "issues": [
    { "key": "SAV-101", "title": "Card form", "url": "https://linear.app/acme/issue/SAV-101/card-form", "stateType": "started", "stateName": "In Review", "parent": "SAV-100" }
  ],
  "missing": ["SAV-999"]
}
```

`stateType` is Linear's `statusType`, `stateName` its `status`, and `parent` the parent's key (`null` when it has none). `url` is required: it shows which workspace the ticket is in. `missing` lists the keys Linear says do not exist. When every key is missing, `issues` is `[]` and step 3 also needs `--workspace <workspace>`: read any other issue of the team and take it from that issue's link. When there is none you can read, stop and say so: the Linear tools may be signed in to the wrong workspace. A key that could not be read for another reason goes in neither list. Copy what Linear returned; never fill in a value you did not read.

**Done when:** every key is in `issues`, in `missing`, or could not be read.

## 3. Send what is missing
Pipe the JSON to `cd <folder> && cairn linear settle [<slug>] --read --json`. `moves` lists what to change, in order. For each, call the tool its `tool` field names with `payload` unchanged. Send nothing that is not in `moves`. When the command refuses because the Linear tools are signed in to another workspace, stop and return the refusal: never change the config to get past it.

**Done when:** every move was sent, or failed and was noted, or there were none.

## 4. Read once more
When there were moves, run steps 1 to 3 a second time, so cairn sees the tickets as they are now and records the plan as checked. Keep what the first pass printed: a ticket that was left alone is named once, so it can be in the first pass only. Stop after the second pass, whatever it says. What is still wrong stays on cairn's list and is tried again next time.

Return the "are right" and "Left alone" lines of both passes, what was moved, and anything still wrong.

**Done when:** the second pass ran, or the first had no moves.

## 5. Report
One line with the outcome, by ticket: "SAV-287, 288 and 289 are Done." or "The pull request was closed, so SAV-28 is back in Todo." Add a line for each ticket that was left alone, with the reason cairn gave. Say nothing when everything was already right and the user did not just merge.

**Done when:** the user has the outcome, or there was nothing to say.

# Linear sync

Send the updates cairn has queued for Linear, mark each one sent, then carry on with the stage. Linear owns the backlog; cairn only queues what is due and the `linear-sender` agent sends it through the Linear MCP.

**Who does what.** The main thread dispatches the `linear-sender` agent (`model: haiku`, `description` "Record · Linear updates") in the background with the plan worktree path and the plugin root (only when none is already running), and carries on with the stage; the sender runs steps 1 to 3 and returns one line ("Sent N, failed M: …"). The project status update (step 4) is cairn's own factual text; it is sent without asking. Step 5 is the main thread's.

**Only the queue.** A plan's updates go out only through this queue; whether its tickets are right after the pull request merged or closed is `procedures/linear-settle.md`. Send what `cairn linear pending` lists, and mark each entry sent with the id listed for that exact entry, after its send worked. Never mark ids by guessing or by range (`for i in 49..57`): an entry that was never sent would count as sent and never go out. Never call Linear's status, comment or issue tools on your own for a plan update outside the queue; when something is missing, `cairn next` will queue it.

Talk to the user per `references/reporting.md`. `cairn` is on PATH; if not, run `node "${CLAUDE_PLUGIN_ROOT}/dist/cairn.mjs"`. The sender and you run every `cairn` command from the plan worktree: `cd <plan worktree> && cairn <command>`.

The Linear tools are named here by their base name (`save_issue`, `save_comment`, `save_status_update`, `create_issue_label`, `list_issue_labels`). The prefix differs between installs: use the Linear tools you have. When no Linear tools are available, say so in one line, put every entry on hold (`cd <plan worktree> && cairn linear hold <id> --note "no Linear tools"`), and go to step 5. A held entry stays queued and is tried again at the next sync, but `cairn next` no longer sends you here for it alone.

## 1. List what is waiting
First find out which Linear workspace your tools are signed in to: `cd <plan worktree> && cairn linear pending --json` names a ticket of the plan as `probe`. Read it with `get_issue` (any issue of the team when there is no `probe`) and take the workspace from its `url`: `https://linear.app/<workspace>/issue/…`. Never take it from the config or guess it. Two workspaces can use the same ticket numbers, so this is what keeps an update off the wrong ticket.

Then run `cairn linear pending --claim --workspace <workspace> --json`. When it refuses because the workspace is the wrong one, nothing was claimed: stop and return the refusal. Otherwise it hands you the entries that are due, held ones included, and marks them yours for 10 minutes so a second sender skips them. Each entry in `pending` has `id`, `kind`, `target`, `tool`, `payload` and `why`. An entry marked `needsApproval` is the project status update: step 4 sends it too.

**Done when:** you hold the list of unsent entries.

## 2. Prepare
Follow-ups are filed per `linear.fileFollowUps`: by default only ordinary ones, and hardening items stay in cairn. Before the first `createIssue` entry with `labels`, make sure each label the entries name exists (`cairn-follow-up`, and `blocks-milestone` or the configured `linear.blocksMilestoneLabel` when an entry has it): look for it with `list_issue_labels` for the team, and create it with `create_issue_label` when it is missing. Skip this when no entry has labels.

Before the first `status` entry, check the review status once: when `.cairn/config.json` sets `linear.statuses.inReview`, look it up with `list_issue_statuses` for the team. When that status's type is `completed`, tell the user in one line: Linear counts it as done, so a ticket in review looks finished on the board and a later refresh reads it as done; moving it to the Started category in Linear fixes that. Send the entries anyway.

**Done when:** the label exists, or no entry needs it.

## 3. Send
The `linear-sender` sends the entries that need no approval, one at a time, in the order listed. For each, call the tool its `tool` field names with `payload` as given, unchanged:
- `status` and `relation`: `save_issue`. The payload already holds `id` and `state` (or `blockedBy`, which only adds links).
- `comment`: `save_comment` with `issueId` and `body`.
- `createIssue`: `save_issue` with `team`, `title`, `description`, and the `labels`, `parentId`, `relatedTo`, project and milestone when present. A follow-up with no milestone in its payload goes in without one: never add the plan's milestone to it. Entries that put a plan in Linear come in order: the epic first, then its tickets (queued once the epic has a key), then the links between them.

An entry with `retry: true` was handed out before and never marked sent, so the earlier send may have reached Linear. Before sending a `createIssue` or `comment` entry with `retry`, look for it: `list_issues` in the team with the payload's title, or `list_comments` on the target issue for the same body. When it is already there, run `cairn linear sent <id>` (with `--ref <its key>` for an issue) instead of sending it again. `status` and `relation` entries are safe to send again.

Put any agent-specific detail you add to a description or comment (file lists, task ids, logs) in a collapsed block at the end: a line `+++ Agent notes`, the detail, then a line `+++`. The text a person reads stays short.

After each send that worked, run `cd <plan worktree> && cairn linear sent <id>`. For `createIssue`, add `--ref <the new issue key>` (for example `--ref SAV-131`): cairn remembers the key so the follow-up is never filed twice, and a plan's epic or ticket joins the plan under that key. Marking a plan's epic sent queues its tickets: run `cairn linear pending --claim --workspace <workspace> --json` again and send those too.

A send that fails stays queued: run `cd <plan worktree> && cairn linear hold <id> --note "<the error>"`, note it in one line, and go on to the next entry. A failure never blocks the stage. Entries listed as held were tried before: send them like the rest.

**Done when:** every entry was sent and marked, or failed and noted.

## 4. Send the project status update
Entries with `needsApproval` are the project status update. Its body and health are cairn's factual summary of the plan, so send it as it stands, without asking: `cd <plan worktree> && cairn linear pending --json` (no `--claim`) lists them; call `save_status_update` with the payload, then `cairn linear sent <id>`. Do not edit the body. When the send fails, `cairn linear hold <id> --note "<the error>"`, and go on.

**Done when:** each such entry was sent, or held with the error noted.

## 5. Report and continue
Say what the sender returned in one line ("Sent 4 updates to Linear"), plus any that failed or are held; say nothing when all went out and the stage is moving on. Then, when you came here from `cairn next`, run `cd <plan worktree> && cairn next --json` and follow the procedure it names.

**Done when:** the sender returned and the next procedure started.

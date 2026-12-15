# The private copy of a page

A repo that sets `"visual": { "publish": "claude" }` in `.cairn/config.json` keeps a private copy of each visual brief and milestone page on claude.ai, so the user can read it away from this machine. Only follow this when a `cairn` command's output sent you here, or `due` is true for the copy in its JSON. Without the setting, never publish a page.

The setting is the user's permission for these pages only: `visual.html` and a milestone's `brief.html`. Never publish anything else from the repo, and never change who can open the copy. If the user wants to share it, they do that on claude.ai.

## Make or update it
1. Use the tool this session has for publishing a page from a file: `publish_files` of the `claude-artifacts` server, or the `Artifact` tool. It may need loading with ToolSearch first. With no such tool (Codex, or not signed in): say so in one line and go on with the file.
2. **No copy yet** (`url` is null): publish the file as `index.html`, with the plan's or milestone's title and the icon `map`.
   **There is one:** update that same page, never make a second. Look at what it holds first (`get_artifact` with the link, and `list_files` when there is one), and pass on the sharing it reports unchanged. When the user deleted it, publish a new one.
3. Record it, so the approval card and the pull request can show it:
   - a plan: `cd <plan worktree> && cairn visual link <url>`
   - a milestone: `cairn milestone page <slug> --link <url>`

Try once. When it fails, or the user declines it, go on with the file: a copy never holds up an approval or a pull request.

## Say it
Give the link on a line of its own beside the file's path. It opens only for the account this session is signed in with; on a device signed in to another one, claude.ai says the page was not found.

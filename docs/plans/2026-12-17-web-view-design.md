# A cairn web view for chat-mode sessions (exploration)

Status: built as 0.56.0 (2026-12-17), branch `jason-flenniken/web-view-spike`. Steps 1–4 below are the exploration; "What 0.56.0 built" at the end is what shipped and where it differs from the spike.

## Why

The pane exists only where the cairn mod runs: a Claude Code terminal session. Sessions held in Claude Desktop's chat, Orca's chat view or another client get none of it: no plan header, no task cards, no drill-down. A local web page could show the same things to any of them.

## Decided (2026-12-17)

- Read-only. No approve button in v1; approval stays in the chat (tagged question) or `cairn approve prd --human`. Browser approval gets its own design later.
- A plain localhost page, not an MCP server with UI resources. Bound to 127.0.0.1, refusing any `Host` that is not localhost (DNS rebinding).
- One server for the whole machine, showing every repo cairn has been used in.

## Step 1: what the pane shows, and where it comes from

"CLI" means a `cairn … --json` command (or the function behind it) already returns it, so a process outside the session can read it. "Mod" means it lives only in the session's in-memory mod state (`$.state`, `$.session`) and a web server cannot see it.

Now tab
- Plan header: title, epic key, stage, step, level, PR standing. CLI (`status --all`: `state`, `stepText`, `levelLabel`, `prLabel`/`prOpen`, `epic`).
- Hands-off line and PR link. CLI (`state.approvals`, `state.pullRequest`, `ready`).
- Progress bar, "N of M tasks merged", task steps ("1 fixing · 2 in review"). CLI (`state.phases[].tasks[]` with `status`, `substep`).
- Time in stage, "PR in roughly 45m–1h45m". CLI (`timing`, `history`, `maxParallel`) plus `estimate.ts`, which imports nothing and is already shared.
- Paused banner, out-of-scope edits, Linear updates waiting. CLI (`state.paused`, `state.drift`, `linearDue`).
- Waiting on you (other plans whose PRD is ready or that are asking). CLI (`ready`, `needsUser`, `state.step`).
- Approval card with Read all / Approve. Display is CLI (`ready`); the Approve action is mod-only (the one-time secret in `approve.ts`).
- Main session card (what the main thread is doing, idle clock). Mod (`activity.ts` `mainActivity`, fed by hooks). Outside the session: approximated from the session transcript's tail (`sessions.ts` `readLines`).
- Agent cards (title, model, current call, last call, steps, tokens, cost, elapsed) and task cards with their agents. Mod (`activity.ts` `agents`). Outside the session: `sessions.ts` `readAgents` already rebuilds the same `AgentCard` shape from `<transcript>/subagents/*.jsonl` and `.meta.json`.

Plans tab
- Every plan's row, grouped into milestone-run lanes. CLI (`status --all`, `milestone status --json`).
- A plan opened from a run shows its own session's cards. CLI (`milestone session <plan> --json`), but only for sessions cairn launched itself (it knows their session id from the run record).

History, Records, Changelog tabs
- History (the full card timeline). Mod (`activity.ts` keeps ended cards). Outside: the transcript has the same events.
- Records and Changelog. CLI (`records --json`, `docs/cairn/OVERVIEW.md`).

Linear tab
- The board. CLI (`linear board --json`).

Status bar
- Stage steps, git state. CLI and plain `git`.
- Model, context, session cost, tokens, 5-hour and weekly limits. Mod (`$.session.usage()`, `$.session.model()`). Outside: the transcript carries per-message usage and the model; rate-limit percentages are not in it.
- Plan cost across sessions. CLI (`status --json` `data.usage`), from the ledger files, which only the mod writes.

So everything except the live agent activity, the session's own usage/limits and the Approve action is already CLI data.

## Finding: how to find a plan's session without the mod

The plan assumed the usage ledger (`<git common dir>/cairn/usage/<slug>/<session>.json`) gives each plan's session id. It doesn't help here: only the mod writes it, so a chat-mode session (the case this is for) leaves no ledger. (Also, cairn's guard refuses tool reads under `.git/cairn/`, so I could not list them from this session; the CLI itself can read them.)

What does work for any Claude Code-based client: Claude Code writes each session's transcript to `~/.claude/projects/<cwd with / and . turned to ->/<session id>.jsonl`, and a plan session runs in the plan's worktree. So the plan's worktree path names the folder, and the newest transcript there whose file changed recently is the plan's session. Its `subagents/` folder gives the agent cards. Liveness has no pid: the spike treats a transcript written in the last 2 minutes as live.

Limits of that: a client that is not Claude Code underneath writes no such transcript; two sessions in one worktree are told apart only by recency.

## Step 2: one set of words for both views

`hooks/mod/plan-text.ts` now holds what a plan row says in words: stage, PR standing, hands-off and PR lines, task steps, time in stage, time to PR, who is waiting on the person. It imports nothing from the engine (only `estimate.ts` and `call.ts`, which the CLI bundles already), so the CLI can import it the way `sessions.ts` imports `call.ts`. `header.tsx` re-exports it, so no other pane module changed. `util.ts` re-exports `fmtDuration` from it. Typecheck, 742 CLI tests and 801 mod tests pass.

What stays pane-only: `STAGE_COLOR` (terminal colour names; the page has its own hex palette), the JSX drawing, and `statusLine` (it reads the mod's live agents).

## Step 3: the spike

`plugins/cairn/cli/src/serve.ts`, run with `node plugins/cairn/cli/src/serve.ts [--port N] [--repo <path>]…`. Not a `cairn` command yet, not in the bundle, not in `cli.md`.

- One server for the machine. The repos it shows are listed in `~/.cairn/web/repos.json` (`CAIRN_HOME` moves the folder). Each run adds the repo it is run from, plus every `--repo`, by main worktree; a path outside git is skipped with a message. If a server is already running (`~/.cairn/web/serve.json` holds its port and pid), the run only adds to the list and prints the URL; the running server re-reads the list every 2 s, so a new repo appears on open pages. A listed repo that is gone shows its error and is retried.
- Pages: `/` (waiting on you across every repo, each tagged with its repo; then one section per repo, repos with active plans first, active plans as cards, closed folded), `/r/<repo>/plan/<slug>` (header, session, tasks by phase with their working agents, out-of-scope edits, finished agents), `/r/<repo>/records`. JSON: `/api/status.json` (every repo), `/api/r/<repo>/plan/<slug>.json`. `<repo>` is the main worktree's folder name, with `-2` and so on on a clash.
- Data: `cmdStatus` in-process (about 0.6 s; cached, re-read only when a stat shows a change or after 30 s), plan-text.ts for the words, `sessions.ts` `readHead` / `readAgents` for the session. Those two now take `alive` from the caller, since a session found by folder has no pid.
- Freshness: the stat also covers each plan session's subagent transcripts, so a working agent's card moves while the main session waits on it (checked: touching only a subagent file sent a `change` within one tick, with none before it). Elapsed times (stage time, agent run time, "last seen") count on in the browser every second, as the pane's clocks do; a change that lands during a swap is fetched right after. Against the pane, the remaining difference is up to 2 s of delay: the pane hears each tool call through hooks, the page finds out by stat.
- Live: every 2 s it only stats (idle CPU 0.0%) each plan's `state.json` and its session's transcript; on a change it sends `change` over `/events`, and the page fetches itself and swaps `<main>`. The page is complete without the script.
- Safety: binds 127.0.0.1; any `Host` that is not localhost gets 403 (checked: `Host: evil.example` → 403); only GET (POST → 405); every text escaped; only plain `https://` PR URLs become links; a strict CSP. It writes only under `~/.cairn/web/`.
- Machine-wide, checked with a scratch `CAIRN_HOME` and a second, empty repo: the second run added it and printed the running URL, `--repo /etc` was skipped, the overview read "1 active plan in 2 repos" with both sections, each repo's routes answered and an unknown repo got 404, and idle CPU stayed 0.0%.

Checked on this repo: all pages 200 in under 5 ms; `/events` streams; a malformed path (`/%E0`) gets 400 and the server keeps answering. On a real savvyling plan whose session started in its worktree, the folder lookup found that session's transcript, and the agent reader returned all 29 agents with model, last call, steps, tokens and cost. `header.tsx` and `plan-text.ts` type-check against the mod's `CairnPlanRow` / `CairnView` (a one-off tsc run; the repo has no tsc step for the mod).

Not checked: the page open in a browser beside a Claude Desktop or Orca chat session. That's for you to try.

## Step 4: findings

1. Most of the pane is already reachable. Everything but live agent activity, the session's own usage and limits, and Approve is CLI data today, and the shared words now come from one file. A read-only page is mostly drawing.

2. Finding a plan's session is the weak point, and the spike's answer is a heuristic. A session started in the plan's worktree is found reliably (newest transcript in that folder). A session that stays at the repo root and `cd`s in (the orchestrator pattern) is only found if its recent lines contain `cd <worktree> && cairn`. A first version that matched on the slug picked up *this* session, which had only looked at the plan. The real fix is small: `cairn hook session-start` (a plain command hook, so it runs without the mod) gets the session id, and the CLI could record "session X works on plan Y" whenever a cairn command runs from that session. That gives the server an exact map, and it works in any client whose hooks run. Not checked yet: whether Claude Desktop and Orca chat sessions run plugin command hooks at all. That decides whether this fix covers them.

3. Liveness without a pid is a guess. "Transcript written in the last 2 minutes" makes a long quiet test run look idle, and a session that just ended look live. The same session map could carry a heartbeat time.

4. Usage and limits. A plan's cost across sessions comes from the ledger, which only the mod writes, so chat-mode plans show no plan cost. Session cost per transcript is available (`readHead` `usd`); 5-hour and weekly limit percentages are not.

5. Approval is the real design question. The page is read-only on purpose. A browser Approve needs a proof the model can't forge: for example, a one-time link the CLI prints only to a terminal, or a token kept in memory by the server and shown only in the browser. Either one changes `proof.ts` and its guard. It belongs in its own design.

6. Milestone runs and the Linear board are not on the page yet. Both are CLI JSON already (`milestone status`, `milestone session`, `linear board`), so they are drawing work, not data work.

## Rough size of a real plan

- `cairn serve` as a command (main.ts, help, cli.md, bundle, a start/stop/status story, an optional start from session start when the mod is off): small. In the real version `cairn hook session-start` adds the repo to the machine's list, so nobody has to run anything per repo; the same hook is where the session map from finding 2 would be written.
- The session map in the command hooks, replacing the heuristic, with tests: small to medium.
- Pages for milestone runs, the board and the changelog, plus tests on the HTML (escaping, the localhost guard, a 404): medium.
- Approval in the browser: a separate design first.

Still open: how browser approval would prove a person pressed it (its own design, after v1).

## What 0.56.0 built

Decided after the spike: the server is started by hand (`cairn serve`, `/cairn:web`), never by a hook, because cairn is a public plugin and nothing should start in the background for people who did not ask.

- `cairn serve [<repo path>…] [--port N]`, `serve status`, `serve stop`; `--foreground` is what the background start runs. Code: `web.ts` (data), `web-page.ts` (HTML), `commands/serve.ts` (server and command). The spike file `serve.ts` is gone.
- Finding a plan's session, done exactly: Claude Code gives every command it runs the session's id (`CLAUDE_CODE_SESSION_ID`, checked to match the session's transcript), so every `cairn` command notes "session X ran cairn in folder Y" under `~/.cairn/web/sessions/`. A plan's session is the one that last ran cairn in its worktree or a task worktree. That covers the orchestrator at the repo root (`cd <worktree> && cairn …`), works in any Claude Code-based client with or without the mod, and needs no hook. The spike's root-transcript pattern match is gone; the newest transcript started in the plan's worktree stays as the fallback. Liveness: the transcript or the note under 2 minutes old. Codex sets no session id, so a Codex plan shows without its session.
- Opt-in on disk too: nothing is written under `~/.cairn` until `cairn serve` has run once on the machine (it makes `~/.cairn/web/`). After that, session start adds a repo that uses cairn to the list and, while the server runs, tells the session the URL.
- Only commands that change something note a session. The pane runs `status`, `records`, `linear board` and `milestone status|session|open` for every plan; had those counted, a session that only shows a plan would become its session (the spike's mistake again).
- The run file is trusted only while it is newer than the last boot and its pid is still a `serve --foreground` process (by `ps`), so a file left by a restart never blocks a start, and `serve stop` never signals an unrelated process.
- Every CLI test file loads `test/no-auto-gc.ts`, which points `CAIRN_HOME` at a temp folder and drops the session id, so `node --test <file>` from inside a Claude session leaves `~/.cairn` alone too (checked with a scratch `HOME`).
- Tests (`cli/test/web.test.ts`): nothing written before opt-in; read-only commands don't note; a stale or reused pid is neither the server nor stopped; session notes (id check, 30 s throttle, 14-day pruning), the repo list and id clashes, session start, every page and the JSON, escaping, the localhost/GET/bad-path/unknown guards, the session lookup (note ahead of folder, from the repo root), the change check moving on a subagent write, and `serve`/`serve status` reusing the running server. 

Known limit: each status re-read (about 0.6 s per repo) runs on the server's one thread, so a page can stall briefly while it runs.

Not done here: pages for milestone runs, the Linear board and the changelog (data exists; drawing only), and approval from the browser (its own design).

# UI proofs

Rules for a proof that drives a browser or a device. Each one comes from a proof that was wrong or slow in a real run. The proof-writer follows them when writing a proof, and anyone writing a corrected copy follows them too.

## What cairn gives each run
`cairn prove` sets these for every proof command:
- `CAIRN_SHOTS`: an empty folder for this run's screenshots, traces and other output.
- `CAIRN_PROOF`: the proof's id.
- `CAIRN_PORT`: a port that belongs to the worktree the proof runs in. It is the same on every run there and different in every other worktree.
- `CAIRN_PROOF_RED=1`: only while a new proof is being seen failing, before the build.
- `CAIRN_SERVER=1`: when `.cairn/config.json` sets `proofServer` and `proofs.md` says `server: shared`. cairn has started the app on `CAIRN_PORT` once for the whole run and stops it after the last proof.

Before the first proof, cairn stops anything left listening on `CAIRN_PORT` by an earlier run, then runs `proofSetup` once (for example, bringing up this worktree's local stack). A setup that fails stops the run before any proof runs.

Proof runs of one plan take turns: a second `cairn prove` waits for the first, so one dev server is up at a time. Each proof is stopped after 10 minutes (`proofTimeoutMinutes` in `.cairn/config.json`); a proof that needs longer sets `timeout: <minutes>` in `proofs.md`.

## The command
- **Run the file by its path:** `npx playwright test -c proofs/<slug>/playwright.config.ts proofs/<slug>/strip.spec.ts`. Never filter by a bare word (`playwright test strip`): the runner matches it against the whole path, the worktree's folder name included, so it runs other proofs' tests too. `cairn plan load` warns when a `run` names none of its files.
- **One proof, one command.** Do not start services in the background from the `run` line and leave them up.

## The dev server
- Start it through the runner's web-server setting, on `process.env.CAIRN_PORT`, and point `baseURL` at the same port. Never write a port number into the config: every task worktree of the plan runs the same file.
- When `CAIRN_SERVER` is set, reuse the server cairn started: `reuseExistingServer: !!process.env.CAIRN_SERVER`. Booting a server for every proof was most of a run's time. Without it, the runner starts its own server and stops it.
- When the configs reuse it this way, put `server: shared` at the top of the cairn-proofs block in `proofs.md`. cairn starts `proofServer` only for a plan that says so.
- When a project's proofs need a dev server, its `.cairn/config.json` should have `proofServer` (the same start command, on `$CAIRN_PORT`) and `proofSetup` (whatever the server needs up first, such as the local stack and a schema reload after new migrations). If they are missing, say so in your return.
- Never stop a server by name or port (`pkill -f`, `lsof | xargs kill`): it may be another worktree's.
- If the server needs more memory to stay up, set that in the web-server command, not by hand before a run.

## Waits
- **Short waits for the red check.** Read `CAIRN_PROOF_RED` in the config: when it is set, `expect.timeout` and `actionTimeout` are 3 seconds. A red test then fails in seconds, not after the full wait for an element that does not exist yet.
  ```ts
  const red = !!process.env.CAIRN_PROOF_RED;
  export default defineConfig({
    expect: { timeout: red ? 3_000 : 20_000 },
    use: { baseURL: `http://localhost:${process.env.CAIRN_PORT}`, actionTimeout: red ? 3_000 : 20_000 },
    outputDir: `${process.env.CAIRN_SHOTS}/output`,
    webServer: { command: `<start command> --port ${process.env.CAIRN_PORT}`, port: Number(process.env.CAIRN_PORT), reuseExistingServer: !!process.env.CAIRN_SERVER },
  });
  ```
- **Never wait for `networkidle` or the `load` event** on a page that may hold a connection open (a live stream, a socket, polling). That includes shared helpers such as sign-in. Wait for an element the user would see, or `waitForURL(url, { waitUntil: 'commit' })`.
- **Wait for the page before leaving it.** After a click that navigates, wait for the new URL or an element on the new page before `goBack`, `reload` or the next click.
- **Wait for the thing you read.** Before asserting on text that arrives after load, wait for that element, not for a fixed time.

## Actions
- **Submit the way the user does:** click the named button. Press Enter only when the requirement says Enter submits.
- Find elements by role and exact accessible name (`getByRole('link', { name: title, exact: true })`), or by a test id the build is told to add. Not by position or styling classes, and not by `getByText` for anything the user clicks or a row's title: a text match also hits labels such as a checkbox's "Select {title}", and the proof then fails on a strict-mode error or clicks the wrong element. Three of eight proofs in one run were wrong this way.
- **Sign in without the UI** unless the proof is about signing in: create the session through the API and load it as `storageState`, or set it before the first page. Typing into the sign-in form in every proof is slow and was the most common flaky wait.

## Screenshots and output
- Layout proofs take full-page screenshots (`fullPage: true`), or size the viewport to the layout under test. A viewport-only shot cuts off what is below the fold.
- Everything a run writes goes under `$CAIRN_SHOTS`. Never a fixed folder such as `/tmp/<name>`: two worktrees would write over each other.

## Before the proofs are locked
A locked proof cannot be edited, so a broken helper costs every builder who meets it. Before returning the proofs:
- Run one UI proof against the app as it is, without `CAIRN_PROOF_RED`, far enough to see the shared helpers work: the server starts on `CAIRN_PORT`, sign-in completes, the first page is reached. It should then fail at the missing feature, not earlier.
- Read each failing run's log. "Element not found" for the new feature is the right reason. A timeout in sign-in or navigation, a refused connection, a strict-mode violation (a locator that matched more than one element), or a test count larger than the file's own is not.

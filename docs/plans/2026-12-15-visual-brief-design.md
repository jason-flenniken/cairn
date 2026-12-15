# Visual brief: design and build plan

Status: design agreed 2026-12-15. 0.51.0 (single plans) merged the same day, 0.52.0 (milestone briefs) the same day, and 0.53.0 (the claude.ai copy, the as-built update) built after it. `agents/visual-writer.md` holds the exact `visual.yaml` format.

## What you will see

- **At `/cairn:new`:** a second question beside the effort one: "Want a visual brief to approve from?" No is the default. On a foundational plan, Yes is recommended.
- **At the PRD approval:** a link to one page that shows what changes, the flow, how it fits the system, the choices made and what lost, what was assumed, and what is left out. Boxes are numbered, so "14: cap this per month too" is enough feedback from a tablet.
- **Said no, and the PRD is dense?** Reply "show me visually" at the approval. cairn settles the approach, draws the page and asks again.
- **In the pull request:** the page, updated once to show what was built against what was planned.
- **With visuals off:** nothing changes from today.

## Why

The PRD approval is the only stop in a run, and the architecture is first written after it, in `plan.md`. Across 29 recent plans in one app, no PRD had an architecture section, and about half had a requirement of more than 200 words. The user approves dense text and never sees the approach before the build.

## Decisions

| Question | Decision |
|---|---|
| When is the approach settled? | Before the approval, when visuals are on. With visuals off, it stays in the plan stage. |
| On by default? | No. Asked at `/cairn:new`, and can be turned on until the PRD is approved. |
| How detailed are UI flows? | High-level flowcharts. No screen mockups: those are settled in a design tool. |
| What about an ambitious, unsettled flow? | The page offers two or three options, each with its own flowchart. One is recommended and is what gets built unless the user picks another. |
| Where does the page live? | A file in the plan folder. A private claude.ai copy is a per-repo setting, off by default, because it sends plan content to claude.ai. |
| What is the source of truth? | `prd.md`. The page is drawn from it and never adds a requirement. |
| What happens after ship? | One update to as-built, then it is frozen. |
| Milestone runs? | One page for the whole brief (0.52.0, below). No page per plan: one approval there covers them all. |

## Design

### 1. The approach goes in the PRD

An optional `## Approach` section in `prd.md`: the components and how data moves between them, then each real choice with what was picked and what lost.

It sits in the PRD, not in a file of its own, because the approval already hashes `prd.md`. The approach is then covered by the approval, a later edit already asks for approval again, and the plan-writer already reads it.

- The `prd-writer` writes it from the codebase research discover already does.
- A plan built from tickets skips that research today. With visuals on, it runs one codebase researcher first, and the `prd-writer` then adds only this section to the PRD the CLI built.
- The `plan-writer` treats the section as binding. When the code forces a departure, it is recorded as a call, so the pull request lists it.

### 2. cairn writes data, the CLI draws

A new `visual-writer` agent (Sonnet) reads `prd.md` and writes `visual.yaml`: short lists of boxes and arrows, never HTML. `cairn visual build` checks it and writes `visual.html`.

```yaml
title: Standing orders
outcome: One sentence a user would recognise.
changes:
  - { before: "Shops retype the same order", after: "An order repeats on its own", covers: [FR-01] }
drawings:
  - kind: system          # flow | states | system
    title: How it fits the system
    boxes:
      - { id: api, at: [1, 1], span: 2, label: Orders API, note: "create, pause, place", mark: new, covers: [FR-01], detail: "One or two sentences." }
    arrows:
      - { from: api, to: db, label: writes }
choices:
  - question: Where do repeats live?
    picked: In their own table
    lost: [{ option: A flag on the order, because: "A paused repeat would still look like a live order" }]
open:                     # only an ambitious flow nothing has settled
  - question: What happens when an item is out of stock?
    options: [{ label: Place the rest, why: "The shop still gets most of it", recommended: true, drawing: { boxes: [...], arrows: [...] } }]
```

Assumptions, non-goals and the full requirement text come straight from `prd.md`, so they cannot drift.

`cairn visual build` refuses, naming the fix, when:
- a requirement appears nowhere on the page, or the page names one the PRD does not have;
- an arrow points at a missing box, two boxes share a place, or a label does not fit;
- a drawing has more than 14 boxes or 4 columns: split it or draw less.

### 3. The page

- **Readable with scripts blocked.** The CLI writes the drawings and text into the file. Scripts add only pressing, notes and switching options. The first sample failed this in a remote file preview.
- **Self-contained.** No fonts, scripts or images from the network.
- **Safe with ticket text.** Everything from the PRD or tickets is escaped, and the page carries a content policy that allows only its own script.
- **Feedback.** Every box has a number. Where scripts run, notes and picks collect into a `revise:` message to paste into the chat. Where they do not, the user types the number.

### 4. The approval

- With visuals on, `cairn approve prd` and the pane's Approve need `## Approach` and a page built from the current `prd.md`.
- A revise goes to the `prd-writer`, then the `visual-writer`, then back to the approval.
- If the page still cannot be built after two tries, cairn turns visuals off, says so, and asks for approval on the text. A drawing never blocks a plan.
- An open question on the page is not a new stop. Its recommended option is already an `Assumed:` line in the PRD, so approving accepts it.

### 5. The claude.ai copy

With `"visual": { "publish": "claude" }` in `.cairn/config.json`, the main session publishes `visual.html` as a private page and records its link with `cairn visual link <url>`. A revise updates the same page. When the tools are missing or it fails, the run carries on with the file. cairn never shares the page with anyone.

### 6. After the build

At ship, the `visual-writer` marks each numbered part as built as planned, changed (with why) or not built, from the code and the calls recorded. `cairn visual build --as-built` redraws the page. The record, the changelog and the pull request link to it, and it is not judged again afterwards.

Settled while building 0.53.0:
- **Every part has to be judged.** The CLI refuses a file that leaves a change, a new or changed box, or a choice out, and one that calls a part built when no finished task built its requirements.
- **cairn writes the bad news itself.** The calls made and what is not done come from its own records, and are brought up to date when the pull request opens.
- **The numbers stay as approved,** so a note written before the build still points at the same part.
- **The copy is updated once after the build,** when the pull request is open: a permission prompt there holds nothing up.
- **The session makes the copy, not the CLI,** which has no access to claude.ai. A copy opens only for the account the session is signed in with.

## Build order

Built directly on a branch, in two releases, so the page can be tried on a real plan before the rest is added.

**Release 0.51.0: approve from a page**
1. The renderer and its checks: `cli/src/visual.ts`, with tests for each refusal, escaping, and a page that is complete with no script.
2. `cairn visual on|off|build` in `cli/src/commands/visual.ts`, `--visual` on `cairn new`, and `state.visual`.
3. The approval check in `commands/stages.ts`, in both `cmdApprove` and `readyCheck`, which must agree. A `drawing` step for the pane.
4. Agents and procedures: `visual-writer`, the `prd-writer` and `plan-writer` rules, `new.md`, `discover.md` (research for ticket plans), `prd.md` ("show me visually").
5. The page's path on the pane's approval card, README, `cli.md`, `levels.md`, `hosts.md`, both version files, the bundle.

**Release 0.52.0: the milestone brief's page**

The first milestone run after 0.51.0 showed the wall of text at its worst: every ticket of five plans in the chat. Agreed:
- **The page always comes, drawn by the CLI alone.** It already holds the plans, their order, every ticket and what is left out, so the map and the ticket list cost no agent. A written summary (today and after per plan, new flows, what only the user can supply) is a question at the start, No by default.
- **The chat gets a line per plan.** "Show the full text" prints everything, for when a page does not open.
- **The approval covers the tickets, not the summary.** A badly worded line cannot change what is built.
- **It is a record.** Out of git until approved, then committed onto the run's branch. Not updated as plans land: the Plans tab shows that.
- **It never blocks a run.** No summary after two tries: the page without it. No page: the text, as before.
- **No approach per plan up front.** It would mean researching every plan before the approval, for plans that build on code not written yet.

**Release 0.53.0: away from the Mac, and after the build**
1. The private claude.ai copy and `cairn visual link`.
2. The as-built update at ship, with links in the record, changelog and pull request.

## Check before calling it done

- `npm run typecheck && npm test` and `claude plugin validate plugins/cairn`.
- One real plan with visuals on, approved from a tablet through Orca's file preview.
- The same kind of plan with visuals off shows no new agents, steps or questions beyond the one at `/cairn:new`.
- Measure the added minutes and cost before the approval on that real plan. There is no estimate yet.

## Not in this version

- Screen mockups, editing the drawing by hand, reading comments left on the claude.ai page, and using a wireframe as the look a Polished plan's screenshots are judged against.

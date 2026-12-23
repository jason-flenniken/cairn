# Batch mode: many tickets, one pull request

## Why

Nine savvyling tickets run through Orca took 2h04m together: 4 minutes to start building, 65 building with up to four
workers, 49 from the last build to the pull request. The last 14 Standard cairn plans took about 3h35m each (median), and
one single-ticket fix took 68 minutes. Most tickets in a batch like that already say what the result is: an interview, a
PRD, a plan, a review per task and a full test run per ticket add time and little else.

There is no command to remember: `/cairn:new` (or `/cairn:fix`) given two or more tickets builds them as a batch by default,
and falls back to a feature plan when they need a shared design, when half or more leave a product decision open, or when
the user asks for a plan. It says which in one line and does not ask. A batch builds a set of tickets in one run: grouped by the code they touch, one builder per group,
all groups at once, one review, one slow test run, one pull request.

## Decided with the user

- Running the command is the go-ahead. It shows the groups and starts; nothing waits.
- A ticket that leaves a product decision open is left out, and listed with the reason.
- The user approves by merging the pull request.

## The run

`plan → execute → review → ship → closed`, on track `batch`. No PRD, no level, no proofs, no Check stage.

1. **Plan (minutes).** The session fetches the tickets, `cairn new --track batch`, `cairn linear import`, a short read of
   the code, then writes `batch.md`: the groups and the tickets left out. `cairn plan load` checks it, shows it and moves
   the plan to the build; `cairn task start --ready` starts every group that can start.
2. **Build.** The existing build loop. Each group is a task with `issues` set, in its own worktree. A merge runs
   `testQuick`, or nothing when there is none. A group has no review of its own, except the security review when it is
   marked risky or its builder says it crossed a trust boundary.
3. **Review.** The last merge moves the plan to review. One branch reviewer reads the whole diff against the ticket
   texts while `cairn test` runs beside it. A pass needs that suite green, since there is no Check stage.
4. **Ship.** A short record with one line per ticket, the pull request, then the one slow run (0.57.0), then close.

## batch.md

    ```yaml cairn-batch
    groups:
      - id: save-deletes
        name: Deleting saves
        tickets: [SAV-701, SAV-704]
        scope: ["src/saves/**"]
        risky: true
        riskReason: deletes user data
        build: Both go through deleteSave(); add the undo there. Decision record 0068 is yours.
    left_out:
      - ticket: SAV-712
        reason: the ticket does not say what happens to shared lists
    ```

`cairn plan load` refuses when a ticket is in no group and not left out, is in two places, or was not imported; when a
groups wait on each other in a loop (`blocked_by`); when a ticket is blocked by one in a group that does not come first; and (a how check) when a
ticket waits on unfinished work outside the batch, a left-out ticket included. It warns when two groups can touch the same file, since they then run
one after the other. A ticket already done in Linear, or being built in another plan, is left out by itself.

## What two builders side by side get wrong

From the Orca run: two lanes both took decision record 0067, and two lanes that redefine the same SQL function merge with
no conflict and lose one version. So each brief lists the other groups with their scopes, says never to redefine
something another group owns, and says to take a sequence number only from its own notes. The branch reviewer is told to
look for both.

## A ticket that turns out not to be clear

The builder does not guess. It builds the group's other tickets and writes `Left out: <KEY> — <reason>` in its report.
`cairn task report` takes the ticket out of the plan, queues a comment on it, and puts it back to Todo when the run had
moved it. A `Left out:` line cairn cannot read is refused, since ignoring it would claim an unbuilt ticket as done. Tickets
in groups not started yet that wait on it leave too, and so does an epic with no ticket left. A ticket whose group is
already merged cannot leave. When every ticket leaves, the batch closes, so its tickets are free for the next one. A group with no tickets left is dropped. The pull
request lists every ticket left out. That alone does not make it a draft: the tickets it claims are done. A group set
aside does.

## How it sits in the code

The `batch` track is not `fastLane`: that would bring the repro, the size caps, a full suite at every merge and a review
per task. It builds and merges like a lean Standard plan, and differs in where the last merge goes (review), what the
review needs (a green suite), what closes it (ship), and what the briefs and the pull request say.

## Not in this version

- Tickets that need a design of their own: `/cairn:new` or `/cairn:milestone`.
- Repos without Linear: `/cairn:pass` takes plain notes.
- Escalating a batch to a feature plan: leave the ticket out and plan it on its own.

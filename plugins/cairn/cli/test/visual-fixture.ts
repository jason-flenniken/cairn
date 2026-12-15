/** A small made-up plan with every part a visual brief can have. */
export const PRD = `# PRD: Standing orders

## Problem
Shops retype the same order every week. They lose ten minutes each time.

## Solution
An order can repeat on its own.

## Requirements
- **FR-01** A shop can mark an order as repeating, weekly or monthly. Check: the order shows its next date
- **FR-02** The system places a repeat order on its date. Check: one order per date, also after a restart
- **FR-03** A shop can pause a repeat, as in FR-01. Check: no order is placed while paused

## Approach
A nightly job reads due repeats and places each through the same \`placeOrder\` call the app uses.

- **Where repeats live:** in their own table. Lost: a flag on the order, because an order is history.

## Non-goals
- Changing prices automatically because the shop agrees those by hand

## Assumptions
- Assumed: What happens when an item is out of stock? -> Place the rest. Easy to change in one function
- Assumed: When does the job run? -> 2 am local time. It is one setting

## Open questions
- [x] Who can set one up? (answer: the shop owner)
`;

export const DATA = `
title: Standing orders
outcome: An order can repeat weekly or monthly without anyone retyping it.
changes:
  - { before: Shops retype the same order, after: An order repeats on its own, covers: [FR-01] }
drawings:
  - kind: flow
    title: Setting one up
    boxes:
      - { id: order, at: [1, 0], label: Order page, note: "a placed order" }
      - { id: often, at: [1, 1], label: How often?, question: true, covers: [FR-01], detail: Weekly or monthly. }
      - { id: week, at: [0, 2], label: Weekly repeat, mark: new }
      - { id: month, at: [2, 2], label: Monthly repeat, mark: new }
    arrows:
      - { from: order, to: often }
      - { from: often, to: week, label: weekly }
      - { from: often, to: month, label: monthly }
  - kind: states
    title: Where a repeat can be
    boxes:
      - { id: on, at: [0, 0], label: Active }
      - { id: off, at: [1, 0], label: Paused, covers: [FR-03] }
      - { id: gone, at: [2, 0], label: Ended }
    arrows:
      - { from: on, to: off, label: pause }
      - { from: off, to: on, label: resume }
      - { from: on, to: gone, label: end }
  - kind: system
    title: How it fits the system
    boxes:
      - { id: page, at: [0, 0], label: Order page, mark: changed }
      - { id: job, at: [2, 0], label: Nightly job, mark: new, covers: [FR-02], detail: Places each due repeat once. }
      - { id: api, at: [0, 1], span: 3, label: Orders API, note: "create, pause, place" }
      - { id: repeats, at: [0, 2], label: Repeats, mark: new }
      - { id: orders, at: [2, 2], label: Orders }
    arrows:
      - { from: page, to: api }
      - { from: job, to: api, label: places }
      - { from: api, to: repeats }
      - { from: api, to: orders }
      - { from: page, to: orders, label: direct writes, removed: true }
choices:
  - question: Where do repeats live?
    picked: In their own table
    lost: [{ option: A flag on the order, because: An order is history and should not change }]
open:
  - question: What happens when an item is out of stock?
    covers: [FR-02]
    options:
      - label: Place the rest
        why: The shop still gets most of it
        recommended: true
        drawing:
          boxes: [{ id: a, at: [0, 0], label: One item is out }, { id: b, at: [1, 0], label: The rest is placed }]
          arrows: [{ from: a, to: b }]
      - { label: Place nothing, why: Nobody is surprised by a short order }
`;

/** What an agent found after the build: the numbers are the ones the page above gets. */
export const BUILT = `summary: "It repeats, and the job runs hourly."
built: [1, 2, 7, 8, 9, 13, 16, 18, 19]
changed:
  - { n: 14, now: "The job runs hourly", why: "Shops in other zones got theirs late" }
missing:
  - { n: 11, why: "No time left" }
`;

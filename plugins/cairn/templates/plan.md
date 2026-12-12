# Plan: <title>

> Source: prd.md. Each task is a whole piece of work, a complete path through every layer, demoable on its own, and fits one context window.

## Goal
One sentence: what this plan builds.

## Architecture
Two to three sentences: approach, key components, data flow. Name the existing patterns to follow.

## Approaches considered
<!-- Optional; required on a foundational plan (cairn plan load refuses without it). The chosen approach first, on a line starting "Chosen:", then each rejected one with the reason it lost. -->

- Chosen: <approach>
- Rejected: <approach>, because <reason>

## Global constraints
Optional. Only values from the PRD that bind every task (versions, limits, naming). One line each.

- <constraint, exact value>

## Deferred requirements
Optional. FR ids deliberately not covered by this plan, each with a reason.

- FR-xx: <reason>

## Issue order
Optional. Only on a plan that pulled in Linear issues. By default, tasks for a blocked issue must come after the tasks for its blocker. List an exception here: both issue keys and the reason.

- SAV-102 and SAV-101: <why the second does not need the first's code>

## Phases
Phases are demoable milestones. Tasks in one phase may run in parallel when scopes are disjoint.

```yaml cairn-tasks
phases:
  - id: foundations            # kebab-case, unique
    name: Foundations
    # overlap: true            # not on the first phase. Its tasks start once their own blocked_by are done, without waiting for the earlier phase to finish; name every earlier task they need in blocked_by. Phases still finish in order.
    tasks:
      - id: cart-api           # kebab-case, unique across the plan
        name: Cart API
        covers: [FR-01, FR-02] # PRD FR ids; with Linear tickets, all of one ticket
        # ticket: "Shopping cart"  # no Linear tickets yet: the ticket this task goes under if the plan is put in Linear
        blocked_by: []         # task ids in this or an earlier phase
        scope: ["src/cart/**", "test/cart/**"]   # globs the task may touch
        complexity: standard   # simple | standard | complex -> haiku | sonnet | sonnet at high effort
        # model: opus          # rare: names the builder model for this task; needs model_reason (a Hard part from the PRD)
        # model_reason: "concurrent queue handling"
        risky: false           # true when it touches auth, money, deletes, migrations, a public API, untrusted input, personal data, a new dependency, model output, or shell commands and paths built from data
        # riskReason: "deletes carts"   # one line, when risky
```

### Task: cart-api

**Check:** <one line: the observable result that shows this task works, for example "POST /cart returns 201 with the created cart">

**Interfaces**
- Consumes: <exact signatures from earlier tasks, or "none">
- Produces: <exact function names, types, routes, schemas that later tasks rely on>

**Steps**
<!-- Optional. The smaller steps inside this task, in build order, one line each. The builder commits after each. -->
1. <step>

<!-- Risky tasks only: list the tests below. Non-risky tasks stop at Interfaces. Each PRD misuse case becomes a Security test on the task that covers it. -->

**Test cases**
- Happy: <concrete test: input -> expected result>
- Unhappy: <concrete test: failure -> expected response>
- Security: <concrete test: abuse case -> expected denial>

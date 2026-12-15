---
name: spec
description: "Turn a product brainstorm into cairn-ready Linear epics and sub-issues, or make existing Linear tickets cairn-ready."
disable-model-invocation: true
allowed-tools:
  - "Bash(cairn next:*)"
  - "Bash(cairn status:*)"
  - "Bash(cairn new:*)"
  - "Bash(cairn product:*)"
  - "Bash(cairn decide:*)"
  - "Bash(cairn approve:*)"
  - "Bash(cairn advance:*)"
  - "Bash(cairn plan:*)"
  - "Bash(cairn ready:*)"
  - "Bash(cairn task:*)"
  - "Bash(cairn phase:*)"
  - "Bash(cairn suggest:*)"
  - "Bash(cairn review:*)"
  - "Bash(cairn step:*)"
  - "Bash(cairn prove:*)"
  - "Bash(cairn pr:*)"
  - "Bash(cairn merge-check:*)"
  - "Bash(cairn index:*)"
  - "Bash(cairn evidence:*)"
  - "Bash(cairn drift:*)"
  - "Bash(cairn pause:*)"
  - "Bash(cairn resume:*)"
  - "Bash(cairn close:*)"
  - "Bash(cairn render:*)"
  - "Bash(cairn migrate:*)"
  - "Bash(cairn escalate:*)"
  - "Bash(cairn level:*)"
  - "Bash(cairn test:*)"
  - "Bash(cairn linear:*)"
  - "Bash(cairn milestone:*)"
  - "Bash(cairn visual:*)"
  - "Bash(cairn context:*)"
---

Plugin root: `${CLAUDE_PLUGIN_ROOT}`. If that shows a `${…}` placeholder instead of a real path, you are not in Claude Code (in Codex, for example). Then the plugin root is the folder two levels above this SKILL.md, the arguments are what the user asked for along with this skill, and every `cairn` command means `<plugin root>/cli/bin/cairn`: run it by that full path, since a `cairn` on PATH may be another host's older copy. Read `<plugin root>/references/hosts.md` before the procedure: it says how to ask the user, run agents, and get the PRD approval on this host, and that it always goes through the user's own terminal there.

Read `${CLAUDE_PLUGIN_ROOT}/references/reporting.md` before talking to the user.

Read `${CLAUDE_PLUGIN_ROOT}/procedures/spec.md` and follow it exactly, step by step, finishing each step's **Done when** before the next.

Procedure files are not variable-expanded: wherever one says `CLAUDE_PLUGIN_ROOT`, use this path: `${CLAUDE_PLUGIN_ROOT}`.

Arguments: $ARGUMENTS

The arguments decide the mode: Linear issues (a key such as `SAV-22`, keys, a Linear issue URL, `milestone:"…"` or `project:"…"`) convert existing tickets; anything else (a file path, pasted text, or nothing, meaning this conversation) creates new ones.

---
name: web
description: "Open the cairn web view: every plan on this machine, live, in a browser page. For sessions without the pane."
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
  - "Bash(cairn serve:*)"
---

Plugin root: `${CLAUDE_PLUGIN_ROOT}`. If that shows a `${…}` placeholder instead of a real path, you are not in Claude Code (in Codex, for example). Then the plugin root is the folder two levels above this SKILL.md, the arguments are what the user asked for along with this skill, and every `cairn` command means `<plugin root>/cli/bin/cairn`: run it by that full path, since a `cairn` on PATH may be another host's older copy. Read `<plugin root>/references/hosts.md` before the procedure: it says how to ask the user, run agents, and get the PRD approval on this host, and that it always goes through the user's own terminal there.

Read `${CLAUDE_PLUGIN_ROOT}/references/reporting.md` before talking to the user.

Run `cairn serve`, adding the arguments when they are `stop` or `status` (`cairn serve stop`, `cairn serve status`) or repo paths to add. It starts the web view in the background, or finds the one already running, and adds this repo to the machine's list.

Tell the user, in one or two lines, the URL it printed, and that the page shows every listed repo's plans and their sessions, updates on its own, and changes nothing: approvals still happen in the chat or with `cairn approve prd --human`. It runs until `/cairn:web stop` or a restart. If it refused or did not start, say what it said and where its log is.

Arguments: $ARGUMENTS

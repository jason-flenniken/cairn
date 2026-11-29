#!/usr/bin/env python3
"""How much context each cairn subagent type loads and uses. Read-only.

Usage: python3 -I scripts/agent-context.py [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--projects DIR]

Reads every subagent transcript under ~/.claude/projects/*/*/subagents/ whose .meta.json names a
cairn:* agentType. Context on a turn = input + cache creation + cache read tokens of that assistant
call. Per agent type it prints the run count, median context on the first turn, median turns,
median peak context, and total context tokens over all turns (what the runs re-read in all).
A run is dated by its first assistant call (UTC). Compare one window before a change with one after.
"""
import glob
import json
import os
import sys
from collections import defaultdict
from statistics import median


def arg(name, default=None):
    if name in sys.argv:
        i = sys.argv.index(name)
        if i + 1 < len(sys.argv):
            return sys.argv[i + 1]
    return default


def run_contexts(path):
    """Context per assistant call, and the date of the first one."""
    seen, out, day = set(), [], None
    with open(path) as fh:
        for line in fh:
            try:
                d = json.loads(line)
            except ValueError:
                continue
            msg = d.get("message") or {}
            u = msg.get("usage")
            if d.get("type") != "assistant" or not u:
                continue
            mid = msg.get("id")
            if mid and mid in seen:  # one API call can be split over several lines
                continue
            seen.add(mid)
            if day is None:
                day = (d.get("timestamp") or "")[:10]
            out.append(u.get("input_tokens", 0) + u.get("cache_creation_input_tokens", 0) + u.get("cache_read_input_tokens", 0))
    return out, day


def main():
    root = arg("--projects", os.path.expanduser("~/.claude/projects"))
    since, until = arg("--since", ""), arg("--until", "9999")
    runs = defaultdict(list)
    for f in glob.glob(os.path.join(root, "*", "*", "subagents", "*.jsonl")):
        try:
            with open(f[: -len(".jsonl")] + ".meta.json") as m:
                kind = json.load(m).get("agentType", "")
        except (OSError, ValueError):
            continue
        if not str(kind).startswith("cairn:"):
            continue
        ctx, day = run_contexts(f)
        if ctx and since <= day < until:
            runs[kind].append(ctx)
    if not runs:
        print("no cairn subagent runs in that window")
        return
    print(f"{'agent':26} {'runs':>5} {'turn-1':>8} {'turns':>6} {'peak':>8} {'total':>9}")
    for kind in sorted(runs):
        r = runs[kind]
        print(f"{kind[6:]:26} {len(r):5} {median(c[0] for c in r):8.0f} {median(len(c) for c in r):6.0f}"
              f" {median(max(c) for c in r):8.0f} {sum(map(sum, r)) / 1e6:8.1f}M")


if __name__ == "__main__":
    main()

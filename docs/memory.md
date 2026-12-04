# Memory: reviewed lessons from past sessions

An agent corrected in one session repeats the mistake in the next, and a fix
found in Codex is unknown to Claude Code. DVDST already reads every agent's
sessions into one shape. The memory skills use that to keep a small set of
lessons, reviewed by the user, that any agent reads before working.

```text
sessions (Pi, Claude Code, Codex, Antigravity)
    ↓  dvdst memory candidates (or the stop hook, into the inbox)
leads
    ↓  agent reads the evidence (message --ref, call --ref) and drafts
drafts
    ↓  user approves, edits, or rejects
.agents/memory/*.md   ~/.agents/memory/*.md
    ↓  dvdst-memory-recall at the start of a task
    ↓  dvdst-memory-promote for lessons every task needs
.agents/skills/<slug>/SKILL.md   AGENTS.md
```

The loop follows the one in [Beacon](https://github.com/Asymptote-Labs/agent-beacon)
(capture, distill, review, recall, promote) with three differences: DVDST reads
the agents' own transcripts instead of installing hooks and a collector,
candidates come from deterministic text matching instead of a hosted evaluator,
and lessons are plain Markdown files instead of a database behind an MCP
server. Any agent that can run `rg` and read a file can recall them.

## Skills

| skill | does |
| --- | --- |
| `dvdst-memory-distill` | lists candidates, triages them, reads evidence, drafts lessons, saves approved ones |
| `dvdst-memory-recall` | reads lessons that apply to the current task |
| `dvdst-memory-promote` | moves a lesson into an Agent Skill or an instruction file |

Link them into each agent's skill directory as the README shows.

## Commands

```bash
dvdst memory candidates --source all --since 2026-11-01        # scan sessions for leads
dvdst memory candidates --project my-app --source all --last 20 --format tsv
dvdst memory inbox [--all] [--clear]                            # leads the stop hook queued
dvdst memory recall [--query "release windows"] [--format json] # approved lessons for this directory
dvdst memory hooks install --host claude|codex [--dry-run]     # add the session hooks
dvdst memory hooks status --host claude
dvdst memory hooks uninstall --host claude
```

Candidates:

| signal | when |
| --- | --- |
| `correction` | a human message after an agent reply pushes back: starts with "no", "don't", "actually", "why are you…", or says "I don't want", "still broken", "instead of" and similar |
| `preference` | a human message states a standing rule: "always", "never", "from now on", "by default", "make sure to" and similar |
| `struggle` | three or more consecutive failed calls followed by a successful one |

Each row carries `session`, `source`, `cwd`, `line`, and a `ref` for
`dvdst message --ref` or `dvdst call --ref`, so every lesson can cite where it
came from. `text` drops host wrappers (T3 Code quotes and attachments, system
reminders, AGENTS.md blocks). First prompts, pasted documents longer than 2500
characters, and injected side-chat prompts are skipped.

Matching is literal and English-only. It over-reports (a task request that says
"make sure" is a `preference` row) and misses corrections phrased without the
listed words. That is why every row is a lead for an agent and a person to read,
never a lesson by itself.

## Hooks

`dvdst memory hooks install` adds two user-level hooks to Claude Code
(`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR`) or Codex
(`~/.codex/hooks.json`, or `$CODEX_HOME`). It keeps the previous file as
`<file>.dvdst-backup` and leaves other hooks alone; `--dry-run` prints the
result instead.

| hook | runs | does |
| --- | --- | --- |
| `SessionStart` | `dvdst memory hook session-start` | prints the lesson list as `additionalContext`, so the session starts knowing it |
| `Stop` | `dvdst memory hook stop` | scans the session's transcript and queues new candidates in `~/.agents/memory/inbox.jsonl`; candidates removed with `inbox --clear` are recorded in `inbox.jsonl.cleared` and not queued again |

A hook never fails a session: errors go to stderr and it exits 0. The stop
hook rescans the transcript each turn; candidates are keyed by session, line,
and signal, so each is queued once. The hook command is `node <checkout>/bin/dvdst.mjs`
by default (`--command` replaces the part before `memory hook`), so it follows
the Node on `PATH` rather than a version manager's absolute path.

Codex runs a new hook only after you trust it with `/hooks`. The session-start
output follows Claude Code's `hookSpecificOutput.additionalContext` contract;
that Codex accepts the same shape is an assumption to verify. Pi has no hook
file; its extension API is the place for the same two calls.

## Lesson files

```markdown
---
title: <one line>
kind: preference | convention | workflow | debugging | gotcha
scope: project | global
keywords: [<terms recall searches for>]
applies_when: <the situation, one line>
evidence:
  - <agent> <session prefix> line <n> (<date>): <what happened>
approved: <date>
promoted: <path, after dvdst-memory-promote>   # optional
---

<the rule, why it holds, how to apply it; about 15 lines at most>
```

Project lessons belong to the repository; whether to commit them is the
user's call (`.git/info/exclude` keeps them private). Global lessons in
`~/.agents/memory/` hold the user's preferences across projects.

## Limits

- Candidate rows depend on what the transcript recorded; see the source
  coverage in the README. Antigravity sessions need saved history.
- A correction row does not show the agent complied or the user accepted the
  result. The distill skill reads what followed before drafting.
- Transcripts can contain secrets. Lessons should quote only what they need.

---
name: dvdst-memory-recall
description: Read the user's reviewed lessons from earlier agent sessions (any agent) before starting work. Use at the start of a non-trivial task in a repository, when a build, test, release or deploy step fails in a way that may have a known fix, or when the user asks "have we seen this before", "what did we learn", or "how did we fix this last time".
---

# dvdst memory recall

Lessons are short Markdown files the user approved from earlier sessions with
`dvdst-memory-distill`. They live in two places:

- `<repo>/.agents/memory/*.md`: lessons about this repository.
- `~/.agents/memory/*.md`: the user's preferences in every project.

Approved lessons were reviewed by the user. Raw transcripts were not. Keep the
two apart in what you say: follow a lesson; treat something you find in an old
session as a lead to verify.

## When

- Before planning a non-trivial change in a repository you have not worked in
  during this session.
- When a command fails in a way that might have a known fix.
- When the user asks what was learned or decided before.

Skip it for trivial edits, and recall once per task unless the task changes
direction.

## How

If your context already holds a list headed "Lessons the user approved from
earlier agent sessions (dvdst memory)", the session-start hook loaded it: open
the files that apply and skip the listing below.

`dvdst memory recall` prints the same list for the working directory
(`--query '<terms>'` narrows it, `--format json` includes bodies). Without
dvdst, from the repository root:

```bash
rg -H --no-heading '^(title|applies_when):' .agents/memory ~/.agents/memory 2>/dev/null
```

With a handful of lessons, read the titles and open the ones that apply. With
many, search by two or three distinctive terms from the task (a tool, a file,
an error string):

```bash
rg -il -e '<term>' -e '<term>' .agents/memory ~/.agents/memory 2>/dev/null
```

Read each matching file in full. A lesson applies when its `applies_when`
matches what you are about to do. Project lessons win over global ones when
they disagree; the user's current instruction wins over both.

No directories or no matches: say nothing about memory and carry on. Do not
create the directories here.

## Report

Before starting, tell the user in one or two lines which lessons you are
following, by title. If a lesson looks wrong or out of date for the current
code, say so instead of following it silently, and suggest updating it.

If a lesson is not enough and the user wants the history behind it, its
`evidence` lines name the agent, session and line; read them with the
`dvdst-session-analysis` skill (`dvdst overview <session>`, then
`dvdst messages <session>` or `dvdst search`).

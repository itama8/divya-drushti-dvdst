---
name: dvdst-memory-distill
description: Turn past agent sessions (Pi, Claude Code, Codex, Antigravity) into reviewed, reusable lessons with DVDST. Finds user corrections, standing preferences and failure runs, reads the evidence, drafts grounded lessons, and saves only the ones the user approves. Use when the user asks to "learn from", "remember", "distill", "save the lesson from" recent sessions or a fix, or to review what agents keep getting wrong.
---

# dvdst memory distill: sessions to lessons

A lesson is a short Markdown file a later agent reads before working: a
convention, a workflow, a debugging path, a preference. This skill finds
candidates in recorded sessions, drafts lessons from the evidence, and writes
only what the user approves.

**You write each lesson from the source session. The user approves it.** A
candidate row is a lead to read, never a lesson by itself. Never save a lesson
the user has not confirmed.

Run `dvdst`; if it is not on the path, run `node <dvdst checkout>/bin/dvdst.mjs`
with the same arguments. The `dvdst-session-analysis` skill covers selection
and field details.

## Where lessons live

| scope | directory | for |
| --- | --- | --- |
| project | `<repo>/.agents/memory/` | conventions, workflows, gotchas of one repository |
| global | `~/.agents/memory/` | the user's preferences and habits in every project |

One lesson per file, `<slug>.md`, in this shape:

```markdown
---
title: Run the integration tests with the local database container
kind: workflow            # preference | convention | workflow | debugging | gotcha
scope: project            # project | global
keywords: [tests, integration, database, docker]
applies_when: Running or debugging the integration test suite.
evidence:
  - claude 3f2a9c1e line 214 (2026-11-18): user corrected the agent for mocking the database
approved: 2026-12-04
---

Integration tests must run against the database container, never a mock.
Start it with `docker compose up -d db` before `npm run test:integration`.

Why: mocked runs passed while a broken migration shipped.
```

Keep the body under about 15 lines: the rule, why it holds, how to apply it.
Write it as an instruction to a future agent, not a story of the session.

## Step 1: pick the window

Use what the user named: a project, a date range, a session. Otherwise default
to the last two weeks of the current project across every agent. Run from the
project directory so discovery scopes to it, or pass `--project <name>`:

```bash
dvdst overview --source all --since <YYYY-MM-DD> --project <name> \
  | jq -c '{session, source, startedAt, userTurns, errorCalls, firstPrompt: .firstPrompt[:80]}'
```

A `no ... sessions recorded for the working directory` warning on stderr means
discovery widened to every project. Add `--project` unless the user asked for
everything (global preferences come from all projects).

## Step 2: list candidates

If the memory hooks are installed (`dvdst memory hooks status --host claude`),
leads from finished turns are already queued. Start with this project's inbox:

```bash
dvdst memory inbox > /tmp/candidates.jsonl          # this project; --all for every project
```

Otherwise, or for a window the inbox does not cover, scan sessions:

```bash
dvdst memory candidates --source all --since <YYYY-MM-DD> [--project <name>] > /tmp/candidates.jsonl
jq -r .signal /tmp/candidates.jsonl | sort | uniq -c
```

After the review in Step 6, remove the reviewed leads with
`dvdst memory inbox --clear > /dev/null` (same `--cwd`/`--all` as the listing).

Each row has `signal`:

- `correction`: the user pushed back on what the agent did ("no", "I don't
  want", "why are you…", "still broken"). Strongest source of lessons.
- `preference`: the user stated a standing rule ("always", "never", "by
  default", "from now on", "make sure to").
- `struggle`: three or more failed calls in a row that the session got past.
  A possible debugging lesson; the fix is in what changed before the success.

`text` is the user's words without host wrappers, `agentBefore` is what the
agent said just before, `cwd` says which repository the moment belongs to.
Matching is literal and English-only, so expect false positives (task
requests that happen to say "make sure") and misses.

## Step 3: triage

Read the rows and keep the ones that generalize beyond the moment. Drop:

- one-off taste on a single artifact ("make the counter darker") unless the
  same direction recurs;
- task instructions that were the work itself;
- anything already in the repository's AGENTS.md, CLAUDE.md or
  `.agents/memory/`, and any lesson that already exists (check with
  `rg -il '<keyword>' .agents/memory ~/.agents/memory`).

Group rows that teach the same thing, especially across sessions or agents:
a correction repeated in two sessions is the best candidate there is. Propose
a short list (up to about 8) to the user before drafting, with one line each.

## Step 4: read the evidence

For each kept candidate, read enough of the source to be sure what the lesson is:

```bash
dvdst message --ref '<ref>' --before 3 --after 3           # correction / preference
dvdst call --ref '<failedFrom>' --limit 1500               # struggle: first failure
dvdst call --ref '<ref>' --limit 1500                      # struggle: the call that worked
```

Check what happened after the correction: did the agent comply, did the user
accept the result? A lesson should record the behavior the user accepted, not
the first thing they said. If the evidence is ambiguous, say so and ask.

Transcripts can hold secrets and private content. Never copy credentials,
tokens or personal data into a lesson; quote only what the lesson needs.

## Step 5: draft and confirm

Show each draft in full (frontmatter and body) with its proposed path and the
evidence it rests on. Decide scope from `cwd` and content: about this
repository → project; about how the user likes to work anywhere → global. Ask
the user to approve, edit or reject each one. Batch the drafts in one message.

## Step 6: save

Write only approved lessons, with `approved:` set to today. Create the
directory if needed. If a file with that slug exists, show the difference and
ask before replacing it.

The first time you create `<repo>/.agents/memory/`, ask whether the lessons
should be committed for collaborators or kept private. Private: add
`.agents/memory/` to `.git/info/exclude`. Never commit unless asked.

## Step 7: hand off

Report what was saved, where, and what was rejected. Mention that
`dvdst-memory-recall` reads these at the start of later tasks, and that a
lesson that should apply to every task can become a skill or an AGENTS.md line
with `dvdst-memory-promote`.

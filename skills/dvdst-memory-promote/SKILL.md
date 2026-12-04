---
name: dvdst-memory-promote
description: Turn an approved dvdst lesson (.agents/memory or ~/.agents/memory) into something every agent loads without a lookup, either an Agent Skill in .agents/skills or a line in AGENTS.md/CLAUDE.md. Use when the user asks to "make this a skill", "promote", "always apply" or "share with the team" a saved lesson.
---

# dvdst memory promote: lesson to always-on instruction

Recall reads a lesson when an agent thinks to look. Promotion puts it where
every harness loads it on its own. Each promoted lesson adds to what every
agent considers on every task, so promote only what earns that.

## What to promote

- `workflow` and `convention` lessons that apply to many tasks here.
- A `debugging` lesson for a failure that keeps coming back.
- `preference` lessons in `~/.agents/memory/` that the user wants in every
  project: these go to the user's global instructions, not to a repository.

Leave in memory, where recall finds them when needed: one-off gotchas tied to
a single file or incident.

## Pick the target

| lesson | target |
| --- | --- |
| one or two lines, always relevant here | a bullet in the repo's `AGENTS.md` (and `CLAUDE.md` if it exists and does not just point at AGENTS.md) |
| a procedure with steps, relevant to some tasks | an Agent Skill at `<repo>/.agents/skills/<slug>/SKILL.md` |
| a global preference | `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` (and Pi's global instructions if the user uses Pi), after the user confirms which |

Propose a target and let the user decide.

## As a skill

Write `<repo>/.agents/skills/<slug>/SKILL.md`:

```markdown
---
name: <slug>
description: <what it does and exactly when to use it, in the words a task would contain>
---

# <title>

<the lesson body, as instructions>

Source: .agents/memory/<slug>.md (approved <date>)
```

The `description` decides when harnesses load the skill. Make it specific to
the trigger ("when publishing an installer to the Test update feed"), not
generic ("release tips").

Codex, Pi, Cursor, Gemini CLI, OpenCode and others read `.agents/skills`.
Claude Code reads `.claude/skills`; offer a relative link so both see one file:

```bash
mkdir -p .claude/skills && ln -s ../../.agents/skills/<slug> .claude/skills/<slug>
```

## As an instruction line

Add one bullet under the most fitting heading of the instruction file, in that
file's voice. Do not paste the whole lesson; one or two sentences.

## Finish

Show the exact file content or diff and get approval before writing. If the
target exists, show the difference and ask before replacing it.

After writing, add `promoted: <path>` to the lesson's frontmatter so recall
does not surface it twice, or delete the lesson if the user prefers one copy.
Never commit unless asked.

# divya-drushti (`dvdst`)

Give your coding agent a way to look back at its work.

## What DVDST does

DVDST is a tool for your agent. It helps the thing make sense of coding sessions from **Pi, Claude Code,
and Codex**. It turns long session logs into focused answers about what the
agent did, what commands returned, and where time and context went.
It also discovers saved [Google Antigravity sessions](docs/antigravity.md) from
the CLI and local T3 Code ACP profiles with `--source antigravity`.

With it, you can ask your agent to:

- **Pick up earlier work.** “What were we doing,
  and where should we continue?” Your agent can prepare a compact handoff
  instead of bringing the whole conversation into its context.
- **Find wasted effort.** “Why did this take so long?” It can look for repeated
  file reads, command retries, large tool outputs, and token use across sessions.
- **Explain what happened.** “What commands did we run, which failed, and what
  did we test?” It can inspect recorded results and point back to the session
  lines behind its answer.
- **Prepare a focused commit.** “Stage these edits without sweeping in the other
  agent's work.” For supported edit formats (edits using bash aren't automatically tagged), DVDST can replay selected changes into
  Git's staging area while leaving unrelated unstaged work alone. Your agent still
  reviews the diff and handles the commit.

You stay in the conversation with your agent. It uses DVDST to fetch the
relevant evidence, brings back a smaller answer, and continues working.
Session analysis runs locally on your existing logs.


## Give the link to your agent

Copy this into Pi, Claude Code, or Codex:

> Read https://github.com/itama8/divya-drushti-dvdst and set up DVDST for this
> project. Use its agent guide to find our recent coding sessions, then tell
> me what we worked on and which recorded commands failed. Show the sources
> behind your answer.

After that, ask things like “help me hand this work to a fresh agent” or
“look across our recent sessions for repeated work.” The agent can use the
same tool as part of its normal coding workflow.

## Experimental, and already useful

We use DVDST in our own work, and we're sharing it while it is still evolving.
In one investigation, we used it to compare 30 coding sessions: how much context
our agents were carrying, which files they kept reading, and which commands they
kept retrying. That let us examine patterns across sessions instead of reading
each conversation from start to finish.

We've also used it to prepare compact handoffs for release audits and select
edits from several sessions in shared worktrees. Project-specific review
workflows have used its evidence to give a second agent context for a review.

The query and staging tools are included here; the project-specific reviewer
orchestration lives in those projects. Support varies by agent and workflow;
the details are below. Recorded evidence still needs interpretation, especially
around incomplete sessions.

Next up:

- [ ] Make handoffs distinguish successful, failed, and unfinished work more clearly.
- [ ] Keep stored snapshots consistent when a session is still being written.
- [ ] Make setup and release checks easier to repeat on a fresh machine.

**Privacy:** DVDST processes session logs locally and does not upload them.
When your agent reads the resulting evidence, that content may be sent to its
model provider under your agent's settings. Session logs can contain code,
commands, and other project information.

---

## For agents: setup and first query

Read [the agent guide](docs/agents.md) for session selection, command recipes,
JSON output, troubleshooting, and evidence limits. Agents opening this checkout
can start with [AGENTS.md](AGENTS.md). The reusable
[session-analysis skill](skills/dvdst-session-analysis/SKILL.md) works across
the supported sources.

Node 22 or newer is required. For a fresh checkout:

```bash
git clone https://github.com/itama8/divya-drushti-dvdst.git dvdst
cd dvdst
npm ci --include=dev
node bin/dvdst.mjs schema calls
node bin/dvdst.mjs overview test/fixtures/claude-session.jsonl
```

Keep development dependencies installed: the CLI runs TypeScript using `tsx`.
There is no build step, API key, model service, or ingest prerequisite for
analysis. To query another project's sessions from this checkout:

```bash
node bin/dvdst.mjs overview --project my-project --source all --last 10
node bin/dvdst.mjs calls /absolute/path/to/session.jsonl --errors
node bin/dvdst.mjs handoff /absolute/path/to/session.jsonl --format json
```

Replace `my-project` and the session path with the target project and transcript.
From another working directory, use `node /absolute/path/to/dvdst/bin/dvdst.mjs`
with the same arguments. Optional: run `npm link` in this checkout to use `dvdst`.
Analysis defaults to Pi. Choose `--source claude`, `--source codex`,
`--source antigravity`, or `--source all` when discovering sessions. Prefer an exact transcript
path or saved-session locator when examining a particular agent; `latest` can select another
concurrent session.

## Source coverage

| Workflow | Pi | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- | --- |
| Session analysis: `overview`, `turns`, `calls`, `context` | Supported | Supported, with missing source fields | Supported, with source limits | Saved history and JSONL captures |
| Conversation exploration: `messages`, `search`, `message` | Supported | Supported, with source-block provenance | Supported, with channels and segment limits | Saved history and JSONL captures |
| Direct inspection and closeout: `files`, `commands`, `skills`, `trace`, `probe`, `handoff`, `handoff-devlog` | Supported | Supported through transcript conversion | Supported through rollout conversion | Saved history with `--contract exploration`; imported JSONL for legacy inspection and handoff |
| Session-based Git staging: `stage`, `session-stage --agent` | Supported from transcripts or the live stream | Supported | Supported for recorded patch formats | — |
| Stored session pipeline: `ingest`, `normalize`, `artifacts`, `events` | Supported | Supported | Supported | Supported for imported JSONL |
| Bundled live recorder and settled review frames | Pi extension | — | — | — |

Claude Code does not record every Pi field. Per-request cost and model
generation timing remain null; `overview.cost` is Claude Code's own recorded
session total (`costBasis: session`) when its transcript has one, while Pi sums
per-request cost (`costBasis: requests`). Its `context` stream has no system
prompt rows.
Codex also supports analysis, inspection, handoffs, and stored findings. Its
`turns` represent recorded assistant response items; recorded request usage is
attached once, with cost and request start times left null: Codex records no
cost, so cross-agent cost comparison is not possible for Codex sessions.
`calls.family` groups agent-specific tool names (Codex `write_stdin`/`wait`
are `poll`) so `calls --family` filters carry across agents. Analysis reads the
supplied rollout segment; verified pagination joining remains staging-only.

## For agents: queries and skills

### Query sessions as rows

Discover tools directly before choosing a query:

```bash
dvdst capabilities --group exploration
dvdst capabilities search
```

The catalog shares command/option definitions with the CLI. Detailed entries
describe typed inputs, outputs, source support, defaults, constraints, and
conditional effects. Discovery does not load project extractors. Legacy outputs
without a field schema are explicitly marked unknown. See
[command discovery](docs/command-discovery.md).

Four commands read session files directly, with no ingest step, and write
JSONL: `overview` (one row per session), `turns` (one per canonical assistant
message, with recorded tokens and cost), `calls` (one per tool call joined to its result), and
`context` (one per system prompt section).

```bash
dvdst overview --project omakase-v2 --last 50 | jq -s 'sort_by(-.cost)[:5]'
dvdst calls latest --errors
dvdst schema calls
```

Select compact evidence and expand one call without returning all payloads:

```bash
dvdst calls /path/to/session.jsonl --class test --limit 10 --fields session,seq,line,isError,ref
dvdst call /path/to/session.jsonl --seq 42 --limit 2000
dvdst call --ref '<ref copied from calls>' --result-offset 2000 --limit 2000
```

Call references pin the exact transcript segment and raw contents; refresh
them after the file changes. See [exact call retrieval](docs/evidence-retrieval.md)
for filtering, field selection, payload slices, and evidence limits.

Find earlier requests, corrections, and replies, then inspect their context:

```bash
dvdst search /path/to/session.jsonl --query 'keep local Open' --role user --page
dvdst message --ref '<messageRef copied from the hit>' --before 2 --after 2
dvdst messages /path/to/session.jsonl --role user,assistant --limit 10
```

`search` can also target commands or tool results with `--in commands` or
`--in results`. Add `--full` for complete message text instead of 240-character
prefixes, and `--kind human` to separate typed prompts from injected
instructions, skill expansions, and notifications. Message windows link to exact calls. See
[conversation exploration](docs/conversation-exploration.md) for neighborhoods,
source locations, and pagination/completeness metadata.

Query file targets, command attempts, and skill evidence through the same
bounded exploration workflow:

```bash
dvdst capabilities files
dvdst schema commands
dvdst files /path/to/session.jsonl --contract exploration --path src/ --page
dvdst commands /path/to/session.jsonl --contract exploration --class test --limit 5 --page
dvdst skills /path/to/session.jsonl --contract exploration --view attributions --page
```

The exploration contract supplies source/segment identity, raw line/byte ranges,
call/message references, field projection, and completeness/continuation metadata.
File targets distinguish explicit arguments from inferred shell effects, alongside
recorded outcomes. Skill associations do not prove adherence. Existing inspection
invocations keep their legacy shapes and TSV defaults; opt into the shared schema
with `--contract exploration`. See [inspection queries](docs/inspection-queries.md)
for direct/stored selection, filters, bounds, and compatibility.

These commands read Pi, Claude Code, and Codex sessions. Select with
`--source pi|claude|codex|all`; the default remains Pi. For example:

```bash
dvdst overview --project dvdst --source all --last 20
dvdst calls latest --source codex --errors
```

A session is a file, a session id or id prefix, or `latest`. `dvdst schema`
prints every field. To add a stream, put a file that exports
`{ derive(session) }` in `.dvdst/extractors/`, or import `loadSessions` from
the library; see `docs/extractors.md`. Run `npm link` once to put `dvdst` on the path. See
section 6a of `docs/usage.md` for selection flags and recipes.

### Give an agent the skill

`skills/dvdst-session-analysis/` is a skill for Pi, Claude Code, and Codex. It tells an
agent which command answers which question, how to name sessions, and what
the rows do and do not support. Link it into the agent's skill directory:

```bash
mkdir -p ~/.pi/agent/skills ~/.claude/skills ~/.agents/skills
ln -s "$PWD/skills/dvdst-session-analysis" ~/.pi/agent/skills/
ln -s "$PWD/skills/dvdst-session-analysis" ~/.claude/skills/
# Codex:
ln -s "$PWD/skills/dvdst-session-analysis" ~/.agents/skills/
```

### Turn sessions into reviewed memory

Three more skills close a loop over the same sessions: corrections an agent
received in one harness become lessons every harness reads.

- `dvdst-memory-distill` finds user corrections, standing preferences, and
  failure runs a session got past (`dvdst memory candidates`), reads the
  evidence, drafts lessons, and saves only the ones the user approves.
- `dvdst-memory-recall` reads approved lessons before a task.
- `dvdst-memory-promote` moves a lesson into `.agents/skills` or AGENTS.md.

Lessons are Markdown files in `<repo>/.agents/memory/` and `~/.agents/memory/`.
`dvdst memory hooks install --host claude|codex` adds a session-start hook that
loads them and a stop hook that queues new candidates for review.
Nothing leaves the machine and no model call is made outside the agent you
already run. Link the skills like the analysis skill:

```bash
for skill in dvdst-memory-distill dvdst-memory-recall dvdst-memory-promote; do
  ln -s "$PWD/skills/$skill" ~/.pi/agent/skills/
  ln -s "$PWD/skills/$skill" ~/.claude/skills/
  ln -s "$PWD/skills/$skill" ~/.agents/skills/
done
```

See [docs/memory.md](docs/memory.md).

### Read canonical files directly

The store is plain JSONL on disk. You do not need the CLI to read it. This is
the contract:

```text
store/sessions/<pi|claude|codex>/<session-id>/snapshots/<source-hash>/
├── source/raw.jsonl               verbatim snapshot the streams point back to
├── records/                       entries, messages, tool calls, timeline,
│                                  skill invocations and attributions
├── artifacts/                     file reads, mutations, commands, tests
└── events/deterministic.jsonl     events and findings, in source order
```

Each record carries a `confidence` value (`observed`, `reconstructed`,
`inferred`) and a `source` reference to a line and byte range in the raw
snapshot. No record pretends an absence is a fact, and no record pretends
reconstruction is observation.

### Pipe JSONL through stdout

Commands write one JSON object per line on stdout and diagnostics on stderr.
This makes discovery and ingestion composable:

```bash
npm run --silent dvdst -- sessions <root> --format jsonl \
  | npm run --silent dvdst -- ingest --store .dvdst/store
```

### Join streams with jq

Attributions and commands share a tool-call id. This join reports every
command that ran inside a skill span:

```bash
jq -n --slurpfile a "$BASE/records/skill-attributions.jsonl" \
      --slurpfile c "$BASE/artifacts/commands.jsonl" \
 '($a[] | select(.recordKind=="tool-call")) as $at
  | ($c[] | select(.toolCallId==$at.recordId)) as $cmd
  | {command: $cmd.command, failed: $cmd.result.isError, skills: [$at.labels[].invocationId]}'
```

The jq cookbook in `docs/cookbook.md` covers skill versions by content hash,
attributed tool use, validation, failures, and per-session outcomes. Each
recipe's output is asserted by a test, so the recipes do not drift from the
extractors.

### Watch a live session for review

Start Pi with the observe-only extension, then watch its event stream in
another terminal:

```bash
pi -e ./examples/pi-extension/dvdst-live.ts
npm run --silent dvdst -- review --input .dvdst/live/<session-id>.jsonl --watch
```

When Pi settles after successful `edit` or `write` calls, `review` emits a
JSONL frame with the changed paths, failed commands, and whether a successful
test finished after the last mutation. These inferred frames help route work
to a reviewer. See [live streams](docs/live-streams.md#review-frames) for the
evidence limits and watcher behavior.

## Documentation

- [Architecture](docs/architecture.md) and [conventions](CONVENTIONS.md) - layers, modules, and the migration plan.
- [Agent guide](docs/agents.md) - setup, session selection, machine-readable workflows, and limits.
- [Capabilities and interfaces](docs/interfaces.md) - source support, commands, library, and Omakase integrations.
- [Conversation exploration](docs/conversation-exploration.md) - message search, surrounding conversation, and call links.
- [Command discovery](docs/command-discovery.md) - machine-readable command catalog and shared argument contracts.
- `docs/usage.md` - command reference with real Omakase paths.
- `docs/extractors.md` - project extractors and the script library.
- `docs/events.md` - event and finding schema, and per-finding jq recipes.
- `docs/skills.md` - skill detection, attribution windows, and queries.
- [Memory](docs/memory.md) - reviewed lessons from past sessions: distill, recall, promote.
- `docs/cookbook.md` - tested jq recipes for evidence joins.
- `docs/session-ingestion.md` - the store, change detection, and failure safety.
- `docs/evidence-model.md` - the storage and provenance model.
- `docs/live-streams.md` - the live event contract and Pi extension adapter.
- `docs/session-staging.md` - Pi, Claude Code, and Codex transcript staging, discovery, pagination, and post-commit cursors.
- `docs/stage-manifests.md` - HEAD-pinned selection across sessions.
- `docs/cp0-benchmark.md` and `docs/benchmark-report.md` - historical Pi benchmark results.
- `docs/project-plan.md` - scope, checkpoints, and completion criteria.
- `docs/release.md` - corpus hardening, compatibility, and release checks.

---

**दिव्य-दृष्टी · Divya Drushti**

“Divine vision”: the ability to perceive what is beyond ordinary
sight; clairvoyance. ([Marathi dictionary](https://www.transliteral.org/dictionary/दिव्यदृष्टी/word))

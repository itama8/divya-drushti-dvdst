# Capabilities and interfaces

This inventory describes the dvdst implementation and the project integrations
in `~/Projects/omakase-v2` inspected on 2026-10-24. Omakase adapters live in
that repository. Installing dvdst alone does not install those adapters.

## Session analysis

Pi, Claude Code, Codex, and saved or imported Antigravity sessions feed a common row interface:

- `overview`: session totals, models, tokens, recorded cost, and tool use
- `turns`: model requests, tokens, context use, and recorded timing
- `calls`: tool calls joined to results, failures, duration, output size,
  truncation, command classes, inferred bash file effects, and repetition
- `call`: exact call retrieval by file and ID/sequence, or a snapshot-pinned
  reference, with independently bounded arguments, command, and result text
- `messages`: role-filtered canonical message rows with bounded text and call links
- `search`: literal search over message text, shell commands, and tool results
- `message`: exact message and surrounding conversation, by sequence or snapshot reference
- `context`: recorded system prompt sections and sizes
- `files`, `commands`, `skills --contract exploration`: bounded target/attempt/skill queries (pass the flag to each command)
- `schema`: field descriptions for built-in streams and project extractors
- `capabilities`: built-in command catalog; targeted descriptors include typed
  inputs, shared options/output schemas, source coverage, effects, and constraints
- `cache`: inspect or clear the derived row cache

```bash
dvdst overview --project omakase-v2 --source all --last 30
dvdst calls --project omakase-v2 --source claude --last 10 --errors
dvdst schema calls
```

Rows support JSONL, JSON, and TSV. `--full` includes arguments and result text.
Session selection accepts files, IDs, prefixes, and `latest`, with project,
root, time, and count filters. `--source all` includes Pi, Claude Code, Codex,
and saved or imported Antigravity sessions.
The default source for recent-session selection is Pi.

Built-in streams also accept `--fields`, `--limit`, and `--offset`; `calls`
adds `--id`, `--seq`, and `--class`. `calls.ref` identifies the exact
file or Antigravity locator, snapshot, call ID, and source line. Changes to
the snapshot invalidate the ref.
`schema call` describes the bounded retrieval output. See
[exact call retrieval](evidence-retrieval.md) for formats, offsets, and limits.

`messages` and `search` share analysis session selection and JSONL/JSON/TSV
formats, defaulting to 20 rows and 240-character text slices (`--full` returns
complete text). Message rows carry `kind` (`human`, `injected`,
`skill-expansion`, `notification`, `agent`, `tool`, `unknown`) and search hits
carry `messageKind`; `--kind` filters on it. `message` returns
JSON with a bounded neighborhood, text continuation, and omitted-neighbor refs;
it can also anchor from a call ref; its object keys are `schemaVersion`,
`source`, `session`, `path`, `fingerprint`, `anchorSeq`, `messages`,
`beforeRef`, and `afterRef`. `--format json` is a bare row array, while
`--page` returns an envelope with counts (`matched`, `offset`, `returned`),
continuation, and failed-source metadata. `messages --nonempty` skips
thinking- and tool-call-only messages without renumbering `seq`. An `--offset`
at or past the matched rows prints a stderr notice outside `--page`. Search cites matched Claude text/call
blocks, not only their merged message's first line. Codex channels are retained,
using the recorded `phase` (`commentary`, `final_answer`) when newer rollouts
record no `channel`.
Thinking/reasoning blocks, binary payloads, excluded entries, and missing history
are not invented as message text. See [conversation exploration](conversation-exploration.md).

Claude conversion normalizes core tools to `bash`, `read`, `edit`, and `write`.
It excludes sidechain entries. Per-request cost and generation timing stay
null; `overview.cost` is Claude Code's recorded `cost-state` session total
(`costBasis: session`) when present,
and there are no Claude system prompt rows. Codex rollouts feed the same commands. `--source codex` discovers rollouts
under `$CODEX_HOME/sessions` (default `~/.codex/sessions`), using recorded cwd
for project selection. Codex context exposes recorded base instructions only.
Its turns are assistant response items, rather than a guaranteed count of
provider requests. `last_token_usage` is attached once to the preceding
assistant item; cached input is separated from uncached input. Codex records
no cost, so cost and request start times remain null. Event echoes do not
count as prompts. `calls.family` (`shell`, `poll`, `read`, `edit`, `write`,
`search`, `web`, `other`) and `overview.families` group each agent's raw tool
names, such as Codex `write_stdin`/`wait` (`poll`) and `exec` (`shell`), for
cross-agent filters with `calls --family`. Discovery that falls back from the
working directory to every project prints a stderr notice.

Native shell calls and literal `functions.exec` batches with a complete,
unambiguous result list become command rows. Complex scripts stay opaque
`exec` calls. Running native shell calls stay unfinished until a recorded
`write_stdin` result supplies an exit status. Patch paths describe recorded
intent, including multi-file patches; they do not establish exact diffs.
Analysis and ingestion read the supplied file segment only. They do not join
paginated history or reconstruct fork ancestry; staging retains its stricter
verified pagination loader.

`--source antigravity` discovers saved CLI and local T3 Code ACP histories and
imported captures. Direct analysis reads the same view as automatic
`antigravity-import`, with SQLite steps supplemented by verified generated
transcript metadata. The native locator in `overview.path` selects the exact
profile and conversation. Query pages report inventory errors in the optional
`discoveryIssues` field, alongside the existing `failedSources` for selected
sessions that could not be read. Export with `antigravity-import` for file-based
workflows and stores. See [Antigravity sessions](antigravity.md).

## Inspection and handoff

`files`, `commands`, `skills`, `trace`, `probe`, `handoff`, and `handoff-devlog`
read Pi, Claude Code, Codex, and imported Antigravity evidence. The exploration
contract also reads saved Antigravity history directly. They expose file operations, command
outcomes, skill loads and attribution, provenance, goals, recorded commits,
and compact closeout summaries or devlog drafts. Skill attribution is an
evidence-based association and does not prove model adherence.

```bash
dvdst files /path/to/claude-transcript.jsonl --format json
dvdst handoff /path/to/claude-transcript.jsonl
```

Legacy direct inspection/closeout uses a bundle path. Its file summaries cover
explicit file tools and Codex patch paths; shell effects live in call rows and
the separate stored bash-effect artifact.

`files`, `commands`, and `skills --contract exploration` share declared schemas
with `schema` and `capabilities`, analysis transcript selection, projection,
limits, and JSONL/JSON/TSV output. Pass the contract flag to each command. They
default to 20 rows and bounded command text, expose source/segment/fingerprint
and raw line/byte provenance, and link to `call`/`message`. `--page` reports counts,
continuation, and source failures, with nonzero exit for partial reads. File rows
separate explicit targets from inferred shell effects and recorded completion;
skills preserve failed/unconfirmed loads and attribution basis. Stored selection
requires `--store`/`--session`, rejects transcript discovery flags, and reads the
raw snapshot without derived writes. Legacy output remains the default. See
[inspection contracts](inspection-queries.md) for filters and migration.

`trace` recognizes arbitrary tool calls and canonical record IDs in addition
to its existing associations. JSON reports `found`, source locations, and
call references; missing IDs exit nonzero in all formats. Probe and handoff
schemas are now `0.2.0-probe` and `0.2.0-handoff`. Their `validation` observations
distinguish unfinished tests, successful exact-argument retries, and tests
started after the last potential mutation settled. Historical failure totals
remain available. A handoff can report `unfinished` or `validation-stale`;
opaque effects prevent `stable`. `tests.ran` requires a completed test result.
Devlog generation preserves `stable` rather than upgrading it to acceptance.

## Recorded-change staging

`stage` accepts a Pi live stream or supported session evidence.
`session-stage --agent pi|claude|codex` adds verified transcript discovery and
mutation listing for Pi, Claude Code, and Codex. Pi discovery reads
`PI_SESSION_FILE` or `PI_SESSION_ID`, which Pi exports to its bash tool.

```bash
dvdst stage --session-file /path/to/pi-session.jsonl --cwd /path/to/repo --dry-run
dvdst session-stage --agent pi --session-file /path/to/pi-session.jsonl --list
dvdst session-stage --agent claude --session-file /path/to/transcript.jsonl --list
dvdst session-stage --agent codex --session-file /path/to/rollout.jsonl --dry-run
```

- Pi supports successful exact edits and new-file writes from a live stream or
  its session file, including Pi's own argument normalization (JSON-string or
  single-object `edits`, legacy top-level `oldText`/`newText`). Forked session
  files are refused.
- Claude supports successful Edit calls, including intentional `replace_all`,
  and Write calls for paths absent from HEAD.
- Codex supports successful Add File and exact Update File patch calls,
  including supported sequential literal exec wrappers. File loading joins
  verified same-session paginated segments. Deletes, moves, arbitrary wrapper
  code, and other unsupported patch forms are refused.

All routes replay recorded mutations from HEAD. They do not attribute arbitrary
shell writes: bash edits are reported only as `unattributedBash` warnings, and
`session-stage --list` states their count on stderr. A manifest pins HEAD and selects successful mutation IDs across
sessions in explicit order. `--after` selects changes after a verified result
cursor following a commit. These tools stage and report conflicts. They do not
commit, prove semantic correctness, or automatically recover commit receipts.

Unrelated unstaged changes stay outside the staged replay. Unrelated staged
changes block publication. Tracked-file writes without pre-images are refused.
Ordinary reviewed Git staging remains supported when replay does not cover the
intended changes. See [session staging](session-staging.md) and
[manifests](stage-manifests.md) for exact contracts.

## Stored evidence and live streams

The stored session pipeline supports Pi, Claude Code, and Codex: `ingest`, `normalize`, `artifacts`,
and `events` preserve raw snapshots and derive records, artifact streams, and
findings. Raw snapshots stay verbatim in separate `sessions/pi`,
`sessions/claude`, and `sessions/codex` namespaces. Store readers resolve a
unique session ID across those namespaces and refuse ambiguous identities.
Canonical conversion preserves source line and byte references; unsupported
tools remain generic records. Findings include file modification without a prior observed read,
tests missing after the final mutation, and unresolved command failures.
`sessions` remains a Pi filename discovery command; use analysis selection
with `--source` for cross-agent discovery. `cleanup` removes a marked local store.

The live event contract takes producer-supplied events. The bundled recorder,
`examples/pi-extension/dvdst-live.ts`, targets Pi. There is no bundled Claude
or Codex live recorder. `live` validates and decomposes events, `ingest --live`
stores snapshots, `timeline` reads stored live evidence, and `export` renders
evidence as Markdown or CSV. The stored `timeline` and `export` forms read live
snapshots, not ordinary Pi session snapshots.

`review --input <events.jsonl> --watch` emits inferred review frames when Pi
settles after successful edit/write operations. It records mutation IDs and
validation observations. It does not start a reviewer or review repository
changes. See [live streams](live-streams.md).

## Memory

`dvdst memory` keeps reviewed lessons from past sessions. `candidates` scans
selected sessions (every source) for user corrections, standing preferences,
and recovered failure runs; `inbox` lists the candidates the stop hook queued
in `~/.agents/memory/inbox.jsonl`; `recall` prints the approved lessons in
`<repo>/.agents/memory` and `~/.agents/memory`. `hooks install|uninstall|status
--host claude|codex` manages a SessionStart hook that adds the lesson list to
the session and a Stop hook that queues candidates. Hooks always exit 0.
Candidates are literal English matches: leads, not lessons. See
[memory](memory.md).

## Programmatic and agent interfaces

`capabilities [command] [--group ...]` defaults to machine-readable JSON.
It uses the dispatcher's command registry and the option definitions consumed
by each CLI parser. Shared field schemas match `schema`; inspection schemas explicitly apply to
`--contract exploration`. Other undeclared output schemas remain null. Catalog lookup does not discover/import project
extractors. See [command discovery](command-discovery.md).

- CLI: the `dvdst` binary, or `npm run --silent dvdst -- <command>` in this checkout
- Library: TypeScript exports from `dvdst`, including `loadSession`,
  `loadSessions`, row derivation, session resolution, bash effects, command
  classification, configuration, and extractor loading, for scripts run with tsx
- Conversation library: `loadConversation`, `conversationFromSession`,
  `listMessages`, `searchConversation`, and `readMessage`, shared by the CLI
- Discovery library: `getCapabilities(command?, group?)` returns copied command
  descriptors, without inspecting or executing project code
- Project extractors: `.dvdst/extractors/` modules with `derive(session)` and
  optional `summarize(rows)`, run as `dvdst <name>` or `dvdst rows <name|file>`
- Project rules: `.dvdst/config.json` for command classes and finding exclusions
- Agent skill: `skills/dvdst-session-analysis/` for Pi, Claude Code, and Codex analysis
- Files and pipes: JSONL records, canonical store files, and CLI JSON/TSV output

There is no dvdst MCP server, HTTP service, dashboard, or automatic Git commit
interface in this checkout.

## Omakase project integrations

The following integrations reside in Omakase, not in the dvdst package:

| Integration | Interface | Current scope |
| --- | --- | --- |
| Pi staging extension | `stage_changes`, `/stage [repository]`, `/stage-manifest <file>` | Uses dvdst staging, prefers an existing live stream, otherwise reads the current session file |
| Claude staging adapter | `node .claude/skills/stage-changes/stage-changes.mjs` | Transcript discovery, listing, dry run, manifest selection, repository selection, and post-commit cursor |
| Codex staging adapter | `node .agents/skills/stage-changes/stage-changes.mjs` | Wraps dvdst `session-stage --agent codex` with the same selection controls |
| Commit workflow skills | `.pi/skills/session-commit`, `.claude/skills/session-commit`, `.agents/skills/session-commit` | Scope review, complete index inspection, validation, and an authorized Git commit, with dvdst optional |
| Review extension | `/review-session`, `/review-checkpoint`, `/reviews` | On disk but explicitly excluded by `.pi/settings.json` |

The staging adapters default to `~/Projects/dvdst`, overridable with
`DVDST_ROOT`. They require its dependencies. Pi project extension discovery
requires project trust and reload in existing sessions. The staging integration
is configured for use, while actual exposure depends on the host session.

The excluded review extension builds evidence packets using dvdst, prepares
isolated repository worktrees, and launches a Pi reviewer. Its paths consume
Pi session stores. It is an experimental Omakase orchestration layer and does
not establish Claude/Codex review support or an active automatic review service.
It is separate from dvdst's `review` frame command. The core dvdst commands
make no model calls, while this separate extension launches a model reviewer.
Reviewer wayfinding documents describe additional host controls and scheduling.
Those design decisions do not add runnable commands to the current extension.

Omakase contains contract scripts for the Pi staging extension, Claude and
Codex adapters, and commit skill discovery. These are distinct from dvdst's
parser, replay, and index-transaction tests.

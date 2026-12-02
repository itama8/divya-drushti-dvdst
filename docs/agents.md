# Agent guide

Use DVDST to answer questions about coding-agent sessions with compact,
structured evidence. The same row interface supports Pi, Claude Code, Codex,
and saved or imported Google Antigravity sessions.
The core runs locally without model calls or network requests.

## Setup and first query

For a fresh checkout, with Node 22 or newer:

```bash
git clone https://github.com/itama8/divya-drushti-dvdst.git dvdst
cd dvdst
npm ci --include=dev
node bin/dvdst.mjs schema calls
node bin/dvdst.mjs overview test/fixtures/claude-session.jsonl
```

For an existing checkout, `cd /absolute/path/to/dvdst` and run
`npm ci --include=dev`. Keep `tsx` installed; it is currently a development
dependency required by the CLI. There is no build step. Analysis does not need
an ingest step. `jq` is optional and used in the filtering examples below.

Run `npm link` from the DVDST checkout to expose `dvdst`, or invoke
`node /absolute/path/to/dvdst/bin/dvdst.mjs` with the same arguments from any
working directory. The examples below use the linked `dvdst` command.
The binary retains your working directory for project selection and loads
its dependencies from the DVDST checkout.

The reusable [session-analysis skill](../skills/dvdst-session-analysis/SKILL.md)
contains the query workflow and source limits. Link that folder into the host's
skill directory if desired; [README](../README.md#give-an-agent-the-skill) shows
Pi, Claude Code, and Codex examples. Hosts may require a reload or a new session
before discovering a newly linked skill. You can also read the skill directly;
no host extension or skill installation is required to run the CLI.

## Select the intended session

An exact transcript path is the most reliable selection for a particular agent.
The file's contents identify its source; no `--source` flag is required.

```bash
dvdst overview /absolute/path/to/session.jsonl
dvdst calls /absolute/path/to/session.jsonl --errors
```

For discovery, run these from the project being investigated, or add
`--project <project-directory-name>`:

```bash
dvdst overview latest --source pi
dvdst overview latest --source claude
dvdst overview latest --source codex
dvdst overview latest --source antigravity
dvdst overview --source all --last 10
dvdst overview --project my-project --source all --since 2026-10-01
```

`latest`, `--last`, and `--since` default to Pi unless `--source` or
`DVDST_SOURCE` selects another source. No-argument analysis uses
`PI_SESSION_FILE` if set; it does not automatically identify a current Claude
or Codex conversation. `latest` uses the newest matching start time (falling back
to the recorded update time for saved Antigravity history) and can name
another concurrent agent. Inspect `overview.path`, `session`, and `firstPrompt`
before relying on a discovered session. With no matching cwd, discovery falls
back to every project of the selected source and says so on stderr
(`dvdst: no ... sessions recorded for the working directory ...; selecting from
every project instead`). Treat that notice as a wrong-scope warning: use
`--project` or an exact file to constrain it.

Default roots:

- Pi: `~/.pi/agent/sessions/<encoded-project>/`.
- Claude Code: `~/.claude/projects/<encoded-project>/` (main transcripts).
- Codex: `$CODEX_HOME/sessions`, default `~/.codex/sessions`, including date
  directories. Project selection uses recorded cwd.
- Antigravity: saved CLI history under `~/.gemini/antigravity-cli`, local T3
  Code ACP profiles, and imported JSONL under `~/.gemini/antigravity-cli/dvdst/`.
  Use the exact `antigravity-native:…` locator from `overview.path` to
  distinguish saved sessions with matching IDs. See [Antigravity sessions](antigravity.md).

A full session ID or unambiguous prefix can resolve across agents when no
source/project/root constraint is supplied. `--root <directory>` selects a
flat directory of JSONL files for analysis. It does not recursively scan an
arbitrary archive. `DVDST_SESSION_ROOT` also overrides the default root.
The separate `sessions <directory>` command recognizes Pi filenames only.

Source selection flags belong to analysis commands (`overview`, `turns`,
`calls`, `context`, conversation queries, inspection with `--contract exploration`,
and project extractors). For `handoff` and legacy inspection, pass a transcript
file. Use `antigravity-import` to export a native session for those commands. Stored inspection instead requires
`--store`/`--session`; it does not accept `--source`. For example, after verifying the overview:

```bash
SESSION=$(dvdst overview latest --source codex | jq -r .path)
dvdst handoff "$SESSION" --format json
```

## Choose the smallest useful query

Use `dvdst capabilities --group exploration` to list tools and
`dvdst capabilities <command>` for typed inputs, defaults, output schemas where
declared, source support, and conditional effects. It never loads project
extractors. `schema <command>` still provides focused field descriptions.
See [command discovery](command-discovery.md).

| Question | Command | Output |
| --- | --- | --- |
| Which sessions matter? | `dvdst overview --source all --last 10` | One row per session |
| What failed? | `dvdst calls "$SESSION" --errors` | Calls joined to recorded results |
| What commands/tests ran? | `dvdst commands "$SESSION" --class test --format json` | Command evidence |
| What did it read/change? | `dvdst calls "$SESSION"` | `reads`, `mutates`, `opaque`, outcomes |
| What is in a field? | `dvdst schema calls` | Field types and meanings |
| Expand one call? | `dvdst call "$SESSION" --seq 42 --limit 2000` | Bounded arguments and result excerpts |
| Find an earlier request or reply? | `dvdst search "$SESSION" --query 'local Open' --page` | Literal text hits with source references |
| Inspect surrounding conversation? | `dvdst message --ref '<messageRef>'` | Exact message and bounded neighbors |
| Browse user corrections? | `dvdst messages "$SESSION" --role user --kind human --limit 10` | Bounded typed user-message rows, without injected blocks |
| Read long replies whole? | `dvdst messages "$SESSION" --role assistant --full --fields seq,ref,text` | Complete text, `truncated: false` |
| Where did tokens go? | `dvdst turns "$SESSION"` | Canonical assistant messages with recorded usage |
| What context was recorded? | `dvdst context "$SESSION"` | Recorded system sections |
| What should the next agent know? | `dvdst handoff "$SESSION" --format json` | Compact goals, files, commands, tests, commits |
| Where did this claim come from? | `dvdst trace "$SESSION" --id <record-id> --format json` | Available provenance/attributions |
| Need custom analysis? | `dvdst rows <extractor-file> "$SESSION"` | Project-defined rows |

Read a schema before composing filters. Analysis output defaults to JSONL;
`--format json` produces a bare array, and `--format tsv` is available. `--full`
adds arguments and result text, which can be large. An `--offset` past the
matching rows returns no data and prints a stderr notice. Tool names differ by
agent (Codex keeps `exec`, `write_stdin`, `wait`; Claude keeps `WebFetch`), so
filter across agents with `calls --family shell|poll|read|edit|write|search|web|other`
and keep `tool` for the raw name:

```bash
dvdst schema calls --format json
dvdst calls "$SESSION" --errors --full \
  | jq -c '{session, line, callId, tool, exitCode, command, resultText}'
dvdst calls "$SESSION" \
  | jq -c 'select((.mutates | length) > 0) | {session, line, mutates, isError}'
dvdst calls --project my-project --source all --last 10 --family poll --fields session,tool,durationMs
```

`calls` file effects include inferred shell reads/writes. Legacy direct `files` and
handoff summaries include explicit file tools and Codex patch paths; they do
not enumerate every shell file effect. Skill attribution describes evidence
associations, not proof that the agent followed a skill.

Analysis caches derived rows automatically. Use `--no-cache` for one query or
`DVDST_CACHE=off` to disable caching. Library/extractor users can start with
`loadSessions`; see [extractors](extractors.md).

For bounded exploration, built-in streams accept `--fields`, `--limit` (rows),
and `--offset`. `calls` also supports `--id`, `--seq`, and `--class`. Filter
first, then expand individual calls with `call` rather than requesting all
payloads with `--full`:

```bash
dvdst calls "$SESSION" --class test --limit 10 --fields session,seq,line,isError,ref
dvdst call "$SESSION" --seq 42 --limit 2000
dvdst call --ref '<ref copied from calls>' --limit 2000
```

`call` defaults to 4096 Unicode characters per command/argument/result text
field. Each slice reports `nextOffset`; continue with `--result-offset`,
`--args-offset`, or `--command-offset`. References pin exact raw file bytes
or the snapshot built from saved Antigravity history. Refresh `calls` after a
change to that snapshot. See
[retrieval contracts](evidence-retrieval.md) and `dvdst schema call`.
Offsets on row queries are ordinary pagination, not snapshot cursors.

Use `messages`, `search`, then `message` for conversation exploration. Queries
default to user/assistant text, 20 rows, and 240 characters per text field.
`--text-limit` accepts 1–4096; `--full` returns complete text in one run (no
per-message `message --ref` loop). Rows carry `kind`: `human`, `injected`
(AGENTS.md, system reminders, Codex environment and replay items, handoff and
delegation prompts), `skill-expansion`, `notification`, `agent`, `tool`, or
`unknown`; search hits carry `messageKind`. Filter with `--kind human` before
counting what a person said. `human` means entered through the prompt path
without a harness marker, not verified authorship; `unknown` is never `human`.
Thinking- and tool-call-only assistant messages are rows with
`text.totalChars: 0`; add `--nonempty` to `messages` to skip them (`seq` keeps
the full numbering, so expect gaps).
`search --in commands|results|all` adds other evidence; matching is literal,
with optional `--ignore-case`. `message` defaults to two neighbors per side
and 2000 characters per message, with tool exchanges and call links. It can
also open context directly from a call ref.

```bash
dvdst search "$SESSION" --query 'keep local Open' --role user --page
dvdst message --ref '<messageRef copied from search>' --before 2 --after 2
```

Output shapes differ by flag: JSONL rows by default, a bare JSON array with
`--format json`, and with `--page` one envelope object
`{schemaVersion, rows, matched, offset, returned, nextOffset, complete, selectedSources, readSources, failedSources}`.
Prefer `--page` for counts and continuation. `message` returns one object
`{schemaVersion, source, session, path, fingerprint, anchorSeq, messages, beforeRef, afterRef}`;
the anchor is the row under `messages` whose `seq` equals `anchorSeq`.
Failed sources still cause nonzero exit. A hit on merged Claude text cites the
matching source block; the message may begin earlier. Codex `channel` is the
recorded channel or, in newer rollouts, the `phase` (`commentary` or
`final_answer`); it is null for Pi and Claude Code. See [conversation contracts](conversation-exploration.md)
and `schema messages`, `schema search`, `schema message`.

## File, command, and skill queries

Use `capabilities files|commands|skills` and the matching `schema` target.
Pass `--contract exploration` for shared selection, output, and evidence fields:

```bash
dvdst files "$SESSION" --contract exploration --basis explicit-file-tool --page
dvdst commands "$SESSION" --contract exploration --outcome unfinished --page
dvdst skills "$SESSION" --contract exploration --load-status unconfirmed --page
```

These queries accept source/project/root/time/session-count selection, `--fields`,
`--limit`, `--offset`, and JSONL/JSON/TSV. Defaults are 20 rows and 240-character
command prefixes. `--page` reports counts, continuation, and source failures;
partial reads exit nonzero. Keep session/segment, source line, and references.
Expand `ref` with its `refKind` reader or `messageRef` with `message`.

Stored selection instead requires `--store`/`--session` and optional `--snapshot`;
it rejects discovery flags and positionals. Exploration reads raw snapshots
without store writes. Legacy inspection remains the default with older shapes
and TSV output. See [inspection queries](inspection-queries.md) for compatibility,
filters, observed/inferred targets, unfinished outcomes, and skill associations.

## Stored findings and optional staging

For persisted evidence and deterministic findings:

```bash
dvdst events "$SESSION" --store .dvdst/store
```

This ingests a verbatim snapshot, normalizes records, extracts artifacts, and
writes events/findings. Stdout contains a result descriptor with `snapshot`,
not the event rows themselves. Read `<snapshot>/events/deterministic.jsonl` for
the findings. Snapshots live under
`store/sessions/<pi|claude|codex>/<session-id>/snapshots/<source-hash>/`.
Store commands with `--session <id>` refuse an ID shared by multiple agents;
`--snapshot <hash>` can select a unique snapshot. See
[session ingestion](session-ingestion.md) and [findings](events.md).

Staging is an optional index mutation workflow. It replays supported edits from
HEAD, never commits, and does not attribute arbitrary shell writes (bash edits
are never staged; they appear only as warnings):

```bash
dvdst session-stage --agent pi --session-file "$SESSION" --list
dvdst session-stage --agent pi --session-file "$SESSION" --repository /path/to/repo --dry-run
```

Use `--agent claude` for Claude Code and `--agent codex` for Codex. Inside a
running Pi session, `--session-file` can be omitted: Pi exports
`PI_SESSION_FILE` and `PI_SESSION_ID` to its bash tool. Follow
[session staging](session-staging.md) and [manifests](stage-manifests.md) before
publishing changes to the index. Ordinary reviewed Git staging is also valid.
The bundled live recorder and settled review frames remain Pi-only; no bundled
Claude/Codex live adapter or model reviewer is installed by DVDST.

## Interpret evidence and recover from errors

- Cite `session` and source `line` for row-based claims. Stored records also
  preserve byte ranges into their verbatim source snapshot.
- Null cost, time, or outcome is unknown, not zero or successful. Findings are
  derived evidence; they do not establish correctness or product acceptance.
- Cost is recorded, never priced by dvdst. Pi records per-request cost
  (`overview.costBasis: requests`). Claude Code records only its own session
  total in `cost-state` entries (`costBasis: session`; turns stay null; older
  transcripts give null). Codex records no cost. Cross-agent cost comparison is
  therefore impossible for Codex and approximate for Pi versus Claude Code:
  both are the agents' own USD estimates on different bases.
- `calls.mutates` and `unattributedBash` are inference, not proof. See
  [claim confidence](claim-confidence.md) for deterministic bands, unknown
  rows with path hints, and per-session coverage.
- Handoff `validation` distinguishes attempted/completed/passed/failed/unfinished
  tests and validation after the last potential mutation. Historical failures
  remain counted after successful retries; inspect latest attempts. `stable`
  describes limited validation evidence, not user acceptance. Opaque effects
  prevent that outcome; parallel edit/test dispatch does not prove ordering.
- Claude omits per-request cost, request start times, and system prompt sections. Main
  transcript conversion excludes sidechain entries.
- Codex turns are recorded assistant response items, not guaranteed provider
  request counts. Recorded request usage is attached once. Base instructions
  are the available system context. Native shell calls and supported literal
  exec batches expose commands; arbitrary scripts remain opaque. A running
  native shell call remains unfinished until a recorded poll supplies its exit.
- Codex analysis/ingestion covers the supplied segment. It does not reconstruct
  fork ancestry or join paginated history. Staging has a separate verified
  pagination loader. See [source coverage](interfaces.md).
- Diagnostics go to stderr. Analysis may emit successful session rows and still
  exit nonzero when another selected file fails, including an incomplete JSONL
  line in a growing transcript. Inspect stderr; retry a settled file or query an
  exact completed transcript. Do not silently treat partial output as complete.
- If no session matches, check `--source`, project, root, and exact path. Do not
  guess a transcript identity from the current agent's name alone.
- If `tsx` cannot be resolved, run `npm ci --include=dev` in the DVDST checkout.
  If `dvdst` is not found, use the absolute `bin/dvdst.mjs` invocation above.

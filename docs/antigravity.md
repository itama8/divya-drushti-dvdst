# Antigravity sessions

DVDST reads Google Antigravity CLI history, including the local Antigravity
profiles created by T3 Code's ACP integration. It also reads saved CLI
`stream-json` and ACP captures. All imports run locally from existing evidence.

## Analyze saved conversations directly

```bash
dvdst overview --source antigravity --project omakase-v2 --last 10
dvdst calls <id-or-prefix> --source antigravity --project omakase-v2 --family shell
dvdst search <id-or-prefix> --source antigravity --project omakase-v2 --query 'test failure' --in all --page
dvdst call --ref '<ref from calls or a command/result search hit>'
dvdst message --ref '<messageRef from search>'
```

Analysis discovers the default CLI profile, local T3 Code Antigravity ACP
profiles, and captures in `~/.gemini/antigravity-cli/dvdst/`.
`--source all` includes these sources. Project selection uses recorded cwd and
workspace paths. `latest`, `--last`, and `--since` use the saved start time
when available and the recorded update time otherwise. An explicit `--root`
selects a flat capture directory. With no project filter, `DVDST_SESSION_ROOT`
also selects a flat directory.

For saved history, copy the `antigravity-native:…` locator from `overview.path`
to select that exact profile and conversation. `call <session> --seq N` and
`message <session> --seq N` also accept discovery flags. If several profiles or
captures match an ID or prefix, use the native locator or the capture's exact
file path. Each representation is an independent source in a multi-session
query, so select one when counting conversations.

## List or export saved history

```bash
dvdst antigravity-list --project omakase-v2
dvdst antigravity-import --session <id-or-prefix> --out /path/to/session.jsonl
```

The list command returns a JSON object with `sessions` and `issues`. It checks
`~/.gemini/antigravity-cli` and local T3 Code Antigravity ACP profiles. Use
`--data-root <dir>` to select one profile or inspect a copy in another location.
A saved conversation can have an index entry and an empty trajectory.

For a saved session, `--format transcript` selects the generated transcript
under its `brain` directory. `--format sqlite` selects the native database.
Direct analysis and automatic import use SQLite for the trajectory and fill in planner model
and token fields from generated transcript steps when their recorded content
matches. A generated transcript can supply the trajectory when SQLite has no
usable steps. Native SQLite requires
Node 22.13 or newer with built-in SQLite enabled.
Use an exported JSONL when a file-based workflow needs a stable snapshot,
such as ingestion or handoff.

SQLite trajectories can link tool requests and results when they share a
recorded call ID. Generated transcripts preserve planner tool requests and keep
unlinked tool output as generic evidence. See [generated transcript details](antigravity-brain.md).

## Import a capture

```bash
dvdst antigravity-import --input cli-output.jsonl --format stream-json --out session.jsonl
dvdst antigravity-import --input acp-traffic.jsonl --format acp --session <id> --out session.jsonl
dvdst antigravity-import --input /path/to/logs --format transcript --session <id> --out session.jsonl
```

Omit `--format` for format detection, and use `--input -` to read standard
input. Specify an exact session ID when the capture contains multiple
sessions. Capture both directions of an ACP exchange to include submitted
prompts. The CLI output stream may report a prompt step without its text.
For a copied generated transcript, pass its logs directory or the named
`transcript_full.jsonl` or `transcript.jsonl` file, the explicit format, and its
session ID. The working directory remains unknown when it is absent.

Import writes JSONL to standard output by default. `--out` creates a private
file at a new path. To make a capture discoverable by project, ID, and date,
place it in `~/.gemini/antigravity-cli/dvdst/`, or use `--root <dir>` for
another flat capture directory.

```bash
dvdst overview --source antigravity --project omakase-v2 --last 10
dvdst search /path/to/session.jsonl --query 'test failure' --in all --page
dvdst files /path/to/session.jsonl --contract exploration
dvdst ingest /path/to/session.jsonl --store .dvdst/store
```

## Evidence limits

Each import starts with a versioned `antigravity_session` header. Its
`capture` and `coverage` metadata describe the evidence the importer could
read. Inspect those fields with `dvdst overview <file> --fields capture,coverage`.
Native source locators identify the database row or generated-transcript
file and byte range supporting the evidence. Direct reads expose these in
`calls.nativeSource`, `calls.resultNativeSource`, and message/search `sources`.
For direct history, row line and byte offsets address the in-memory JSONL
snapshot. The SHA-256 covers the same bytes as an automatic import of the same
saved view. Refs also pin the profile locator and call or message identity.
An old ref fails when the reconstructed snapshot differs, including when
matched transcript metadata changes. Unrelated database changes that leave the
snapshot identical keep refs valid. Refresh `calls`, `messages`, or `search`
after a stale ref. A removed or unreadable session produces a read error.

A query page counts successfully read sources. Selected sessions that fail to
load are listed in `failedSources`. Inventory errors appear in
`discoveryIssues` when a page is available. Both produce `complete: false`
and a nonzero exit. Inspect `overview.coverage` separately for missing steps,
generic evidence, and reader fallback. Keep the original capture or database
to inspect producer bytes. Export an analysis snapshot when you need to keep
it across later changes to the saved session.

Tool arguments retain recorded keys. DVDST normalizes common Antigravity
command and file tools for `calls`, `commands`, and `files`. Outcome,
timing, usage, and text depend on the capture format. A tool with a recorded
start and an unavailable result stays visible with an unknown outcome.
ACP records explicit completion and failure status. CLI `DONE` marks the end
of a step and can leave the outcome unknown. ACP session context snapshots and
prompt-level token totals remain in the capture's protocol records.
Unsupported observations can appear as generic capture records. Antigravity
capture files support evidence queries and ingestion. Git staging supports Pi,
Claude Code, and Codex.

# Antigravity sessions

DVDST reads Google Antigravity CLI history, including the local Antigravity
profiles created by T3 Code's ACP integration. It also reads saved CLI
`stream-json` and ACP captures. All imports run locally from existing evidence.

## Find and import a saved conversation

```bash
dvdst antigravity-list --project omakase-v2
dvdst antigravity-import --session <id-or-prefix> --out /path/to/session.jsonl
dvdst overview /path/to/session.jsonl
dvdst calls /path/to/session.jsonl --family shell
dvdst messages /path/to/session.jsonl --role user --kind human
```

The list command returns a JSON object with `sessions` and `issues`. It checks
`~/.gemini/antigravity-cli` and local T3 Code Antigravity ACP profiles. Use
`--data-root <dir>` to select one profile or inspect a copy in another location.
A saved conversation can have an index entry and an empty trajectory.

For a saved session, `--format transcript` selects the generated transcript
under its `brain` directory. `--format sqlite` selects the native database.
Automatic selection uses SQLite for the trajectory and fills in planner model
and token fields from generated transcript steps when their recorded content
matches. A generated transcript can supply the trajectory when SQLite has no
usable steps. Native SQLite requires
Node 22.13 or newer with built-in SQLite enabled.
Both forms represent the same session. Choose one capture for a cross-session
query so totals count that session once.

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
Native source locators on records identify the input line or database
row used to construct them. DVDST query references and store snapshots pin
the exact bytes of the imported JSONL. Keep the original capture or database
if you need to inspect the producer's raw representation.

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

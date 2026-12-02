# Antigravity generated transcripts

The native adapter reads a single conversation's `.system_generated/logs`
directory and emits portable Antigravity JSONL. Session ID, working directory,
and start timestamp come from the caller when available. A step timestamp
describes the recorded step.

- The adapter recognizes `transcript_full.jsonl`, `transcript.jsonl`, and
  eight-digit numbered JSONL files in `chunks/transcript_full` and
  `chunks/transcript`. The standalone and numbered files can represent the
  same bytes. Numbered chunks are byte ranges and can split JSON lines or
  UTF-8 characters.
- Full rows take precedence over matching compact rows. Copies of the same
  step are emitted once. Compact and chunk files can supply steps missing from
  the standalone full file. Conflicting steps are retained as events, and
  missing chunk ranges are recorded in coverage.
- `USER_INPUT`, `PLANNER_RESPONSE`, and `SYSTEM_MESSAGE` with supported
  payloads become messages. Planner model, token counts, thinking, and named
  tool calls are retained when recorded. Compact tool arguments are decoded
  individually when valid JSON, with the original arguments kept alongside
  the decoded values.
- The observed format has no verified identity connecting a planner tool
  call to a `GENERIC` step. The latter is retained as an event, including any
  recorded status, output, or error. Call IDs identify calls within the
  export. Their results and outcomes remain unknown.
- Recognized files with partial or malformed data still produce an export.
  Unknown rows and unindexed metadata remain events. Non-JSON lines are
  preserved as base64. A JSON chunk manifest is retained as metadata and the
  adapter reads only the recognized files in the logs directory.

`nativeSource.locators` carries the relative native file, one-based physical
line, and half-open byte range for the selected representation and its equal
copies. One row can span several chunks. Media descriptors and field
truncation markers travel with the native source metadata. The export leaves
media references as recorded.

The header's `coverage.complete` reports whether the available capture has a
nonempty indexed stream and no detected missing steps, missing chunk numbers,
conflicts, malformed lines, or selected rows marked truncated. An export with
complete coverage can still contain unsupported events and unmatched calls.
The files reveal neither missing tail steps nor provider activity outside
the capture.

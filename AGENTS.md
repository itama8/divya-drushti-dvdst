# DVDST for agents

DVDST is agent first. Prefer structured, composable CLI output and compact
source-backed evidence. Pi, Claude Code, and Codex share the analysis interface.

## Use the tool

From this checkout, install with `npm ci --include=dev` (Node 22+) if needed.
No build or model credentials are required. Start with:

```bash
node bin/dvdst.mjs capabilities --group exploration
node bin/dvdst.mjs schema calls
node bin/dvdst.mjs overview test/fixtures/claude-session.jsonl
```

Read [docs/agents.md](docs/agents.md) for real session selection, task recipes,
output contracts, source limits, and troubleshooting. Read
[skills/dvdst-session-analysis/SKILL.md](skills/dvdst-session-analysis/SKILL.md)
when analyzing sessions. From another repository, invoke
`node /absolute/path/to/dvdst/bin/dvdst.mjs`; it resolves its own dependencies
while retaining the caller's working directory for project selection.

- Prefer an exact transcript path for a known agent session. For discovery,
  analysis supports `--source pi|claude|codex|all`; Pi remains the default.
- Start with `overview`, consult `schema`, then query focused `calls` or `turns`.
  Add `--full` only when arguments or result text are needed.
- Use `capabilities <command>` to discover typed arguments, output fields where
  declared, source support, and conditional side effects without loading project
  extractors. For conversation lookup, use `search`, then `message`, then `call`.
- For file targets, command attempts, or skill evidence, use `files`, `commands`,
  or `skills` with `--contract exploration`. Consult their capabilities/schema;
  `--page` reports counts and source completeness. Existing no-contract output
  remains legacy. Stored selection requires `--store`/`--session`, rejects
  discovery flags, and exploration reads raw snapshots without derived writes.
- Analysis reads transcripts directly. `events <file> --store <directory>`
  creates stored evidence and findings when that workflow is needed.
- Cite `session` and source `line`. Null outcome or cost means unknown; inferred
  file effects and findings do not prove ownership, correctness, or acceptance.
- Staging changes the Git index and never commits. It is optional. Use its
  [documented dry-run/manifest workflow](docs/session-staging.md) when requested;
  ordinary reviewed Git staging is also supported.

## Work on this repository

- Architecture: core / adapters / modules / app, one direction of dependency.
  Read [docs/architecture.md](docs/architecture.md) and [CONVENTIONS.md](CONVENTIONS.md)
  before adding code. New code goes into that shape; `src/memory/` is the
  reference module. A module registers its commands with `defineCommand` in
  `register-commands.ts` and is listed in `src/modules.ts`.
- `test/architecture.test.ts` enforces the layer rules. When moving a legacy
  folder, follow the migration order in docs/architecture.md and remove it from
  that test's legacy list.
- Source detection/conversion: `src/sources/`; rows and schemas: `src/analysis/`.
- Discovery: `src/pi/resolve-sessions.ts`; CLI dispatch: `src/cli/dvdst.ts`.
- Stored evidence: `src/store/`, `src/normalize/`, `src/artifacts/`, `src/events/`.
- Attribution and index transactions: `src/stage/`; changes here must preserve
  exact replay, HEAD pinning, and protection of unrelated staged/unstaged work.
- Preserve raw source bytes and source line/byte provenance. Retain unsupported
  tools as generic evidence rather than inventing effects or executing scripts.
- For behavior changes, run `npm run typecheck` and `npm test`. Add regression
  coverage for source conversion, missing results, and evidence boundaries.
- Update [docs/interfaces.md](docs/interfaces.md), the README, relevant feature
  docs, and the bundled skill when changing an agent-facing contract.
- Do not commit session archives, local evidence stores, credentials, or private
  paths from real transcripts. Tests should use synthetic fixtures/temp stores.

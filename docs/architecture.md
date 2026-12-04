# Architecture

DVDST is moving to four layers with one direction of dependency. New code
follows it now; existing folders move into it one module at a time.

```text
  modules/            one folder per domain: memory, analysis, conversation, ...
      |   \
      |    v
      |   adapters/   the outside world: files, SQLite, git, host config
      v    /
    core/             pure logic and the interfaces adapters satisfy

  app/                the shell: command registry, dispatch, output
```

| Layer | Holds | May import | IO |
| --- | --- | --- | --- |
| `core/` | Types, parsing, derivation, matching, merging | `core/` only | **never**: no `node:fs`, `node:child_process`, `node:os`, `node:sqlite`, no `process` |
| `adapters/` | Reading and writing files, SQLite, git, environment | `core/`, `adapters/` | yes |
| modules | A domain's commands and the glue between core and adapters | `core/`, `adapters/`, `app/`, another module's `index.ts` | yes |
| `app/` | `defineCommand` and the `COMMANDS` registry | anything it needs to host modules | yes |

`core/` runs on any input without a filesystem, so its tests need no
fixtures on disk. Everything a command touches outside the process goes
through `adapters/`.

`test/architecture.test.ts` checks these rules on every `npm test`.

## Modules

A module is a folder directly under `src/` that owns one domain, listed in
`src/modules.ts`:

```text
src/memory/
  index.ts                 the public surface: re-exports, and imports register-commands.ts
  register-commands.ts     defineCommand("memory", { script: "../memory/cli.ts", ... })
  options.ts               the command's option table, used by the parser and the catalog
  cli.ts                   the entry the dispatcher runs
  session-candidates.ts    glue: parsed session -> core input
src/core/memory/           what memory computes: candidates, lessons, hook config
src/adapters/memory/       where memory reads and writes: lesson files, inbox, host hook files
```

A module adds its commands with `defineCommand`. The dispatcher, `--help`,
and `dvdst capabilities` all read the one registry, so adding a module is a
folder and one line in `src/modules.ts`; nothing central lists its
commands. Other code reaches a module only through its `index.ts`.

A domain has one name everywhere: `src/memory/`, `src/core/memory/`,
`src/adapters/memory/`, `dvdst memory`.

## Output

A module computes rows and objects; how they are written (JSONL, JSON, TSV,
text) is a separate concern. Today each entry script writes its own output.
The target is one renderer in `app/` that every module hands its rows and
schema to, the way a feature in a themed frontend names a style and lets the
theme draw it.

## Migration

Existing folders are listed as legacy in `test/architecture.test.ts` and
exempt from the rules until they move. Each step is one change that keeps
`npm test` green and shortens that list. Leaves go first, because the rest
depends on them.

| Step | From | To |
| --- | --- | --- |
| 1 | `pi/bash-effects`, `pi/classify-commands`, `pi/normalize-paths`, `pi/skill-block` | `core/commands`, `core/skills` |
| 2 | `pi/read-jsonl` | parsing to `core/sessions`, reading files to `adapters/files` |
| 3 | `sources/claude`, `sources/codex`, the pure Antigravity conversions | `core/sources/<agent>`, each registered with `defineSource({ id, detect, toCanonical })` |
| 4 | Antigravity SQLite and saved-history readers, `pi/resolve-sessions`, `pi/sessions` | `adapters/sources/antigravity`, `adapters/discovery` |
| 5 | `analysis/rows`, `conversation`, `message-kind`, `tool-family`, schemas | `core/analysis`; `analysis/session` and `cache` to `adapters/` |
| 6 | `cli/analysis.ts` and friends | modules `analysis` (overview, turns, calls, context, rows, schema, cache) and `conversation` (messages, search, message, call) |
| 7 | `cli/records.ts`, `trace` | module `inspection` (files, commands, skills, trace) |
| 8 | `store/`, `normalize/`, `artifacts/`, `events/` | module `evidence` (ingest, normalize, artifacts, events, cleanup); pure extraction to `core/evidence` |
| 9 | `live/`, `export/`, timeline | module `live` (live, review, timeline, export) |
| 10 | `handoff/`, `probe/`, `devlog/`, `pi/parse-devlog`, `pi/extract-commits` | module `handoff`; git reads to `adapters/git` |
| 11 | `stage/` | module `staging`; index writes to `adapters/git`. Last, because it guards the Git index |
| 12 | per-script output code | the shared renderer in `app/` |

When the legacy list is empty, `cli/commands.ts` holds no commands and
`cli/dvdst.ts` becomes `app/dispatch.ts`.

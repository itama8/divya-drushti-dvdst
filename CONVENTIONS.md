# Conventions

Where code lives and how it is named, for code in the layers of
[docs/architecture.md](docs/architecture.md). Legacy folders keep their style
until they move. Every rule is mechanical; if one cannot hold, change it here
first.

## Folders

- A domain has one name, spelled the same in every layer and in its command:
  `src/memory/`, `src/core/memory/`, `src/adapters/memory/`, `dvdst memory`.
- Folder names are lowercase nouns, `kebab-case` when two words. Plural for a
  collection of records (`lessons`, `sessions`, `sources`), singular for a
  mechanism (`memory`, `analysis`, `staging`).
- A new folder under `src/` is a module listed in `src/modules.ts`, or one of
  `core`, `adapters`, `app`. The architecture test fails otherwise.

## Files

File names are `kebab-case.ts`.

| File | Holds |
| --- | --- |
| `index.ts` | The public surface: re-exports, and in a module the side-effect import of `register-commands.ts`. No logic. |
| `register-commands.ts` | The module's `defineCommand` calls. |
| `options.ts` | The module's option table, `<MODULE>_OPTIONS`, used by both the parser and the catalog. |
| `cli.ts` | The entry script the dispatcher runs: parse arguments, call core and adapters, write output. |
| `types.ts` | Types used by more than one file of the folder. |
| `<noun>.ts` | Anything else, named for what its exports share: `candidates.ts`, `lessons.ts`, `hooks.ts`. |
| `test/<module>.test.ts` | Tests of a module and its core and adapter folders. |

A file is split when its parts are imported by different files, or when it is
long and its parts do not reference each other. More files is a cost.

Exports are named. The only `export default` is an extractor, whose contract
requires it.

## Identifiers

| Kind | Rule | Example |
| --- | --- | --- |
| Function that acts or reads | verb first | `readLessons`, `appendToInbox`, `parseHookInput` |
| Pure function computing a value | may be named for the value | `recallContext(lessons)`, `candidateKey(candidate)` |
| Pure updater returning a new value | `with<Thing>` / `without<Thing>` | `withMemoryHooks`, `withoutMemoryHooks` |
| Registration | `define<Thing>` | `defineCommand`, `defineSource` |
| Predicate | `is`, `has`, `should` | `isInside` |
| Constant | `SCREAMING_SNAKE`, suffixed by kind | `MEMORY_OPTIONS`, `MEMORY_HOOK_MARKER` |
| Type | `PascalCase`, declared with `type` | `Lesson`, `Candidate` |

Words are whole. Allowed abbreviations: `id`, `ms`, `cwd`, `ref`, `seq`,
`args`, `tsv`, `json`, `jsonl`.

## Core

- No IO: no `node:fs`, `node:child_process`, `node:os`, `node:sqlite`, no
  `process`. Take paths, text, and environment values as arguments.
- Core declares the shapes it reads (`CandidateSession`) instead of importing a
  module's types; a module converts its data to them.

## Comments

A comment says what the code does or the constraint it keeps, in one line
where it fits. No history.

## Checks

```sh
npm run typecheck && npm test
```

`test/architecture.test.ts` enforces the layer rules; it runs with the tests.

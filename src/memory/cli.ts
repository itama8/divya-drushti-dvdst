import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parserOptions } from "../app/commands.js";
import { loadSessionFile } from "../analysis/session.js";
import { resolveSessions, type SourceSelection } from "../pi/resolve-sessions.js";
import { guardStdout } from "../cli/stdout.js";
import {
  candidateKey, matchingLessons, memoryHookStatus, MEMORY_HOOK_MARKER, parseHookInput, recallContext, sessionStartOutput,
  withMemoryHooks, withoutMemoryHooks, type Candidate, type HookHost, type MemoryHookEvent,
} from "../core/memory/index.js";
import { appendToInbox, hookConfigPath, inboxPath, projectRoot, readHookConfig, readInbox, readLessons, removeFromInbox, writeHookConfig } from "../adapters/memory/index.js";
import { MEMORY_OPTIONS } from "./options.js";
import { sessionCandidates } from "./session-candidates.js";

guardStdout();

const CANDIDATE_COLUMNS = ["session", "source", "cwd", "startedAt", "signal", "seq", "userTurn", "line", "ref", "text", "agentBefore", "commands", "failedFrom"] as const;
const SUBCOMMANDS = ["candidates", "recall", "inbox", "hook", "hooks"];

function usage(status = 2): never {
  console.error("Usage: dvdst memory candidates [session...] [--source all] [--project <name>] [--last <n>] [--since <date>] [--inbox] [--format jsonl|json|tsv]");
  console.error("       dvdst memory recall [--cwd <dir>] [--query <terms>] [--format text|json]");
  console.error("       dvdst memory inbox [--cwd <dir>] [--all] [--clear] [--format jsonl|json|tsv]");
  console.error("       dvdst memory hook <session-start|stop>            (run by an agent host; reads its JSON payload on stdin)");
  console.error("       dvdst memory hooks <install|uninstall|status> --host claude|codex [--dry-run] [--command <prefix>]");
  console.error("");
  console.error("Lessons live in <repo>/.agents/memory and ~/.agents/memory. See docs/memory.md.");
  process.exit(status);
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.replace(/[\t\n\r]/g, " ");
}

function writeCandidates(candidates: readonly Candidate[], format: string): void {
  if (format === "json") process.stdout.write(`${JSON.stringify(candidates, null, 2)}\n`);
  else if (format === "tsv") {
    process.stdout.write(`${CANDIDATE_COLUMNS.join("\t")}\n`);
    for (const candidate of candidates) process.stdout.write(`${CANDIDATE_COLUMNS.map((column) => cell(candidate[column])).join("\t")}\n`);
  } else for (const candidate of candidates) process.stdout.write(`${JSON.stringify(candidate)}\n`);
}

function isInside(path: string | null, root: string): boolean {
  if (path === null) return false;
  const offset = relative(root, resolve(path));
  return offset === "" || (!offset.startsWith("..") && !isAbsolute(offset));
}

function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return Promise.resolve("");
  return new Promise((done) => {
    let text = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { text += chunk; });
    process.stdin.on("end", () => done(text));
    process.stdin.on("error", () => done(text));
  });
}

function shellQuoted(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

function defaultHookPrefix(): string {
  const bin = fileURLToPath(new URL("../../bin/dvdst.mjs", import.meta.url));
  /* node from PATH, not process.execPath: a version manager's absolute path breaks on the next Node upgrade. */
  return `node ${shellQuoted(bin)}`;
}

type Values = ReturnType<typeof parse>["values"];
function parse(args: string[]) {
  return parseArgs({ args, allowPositionals: true, options: parserOptions(MEMORY_OPTIONS) });
}

async function candidates(specs: string[], values: Values): Promise<void> {
  const format = values.format ?? "jsonl";
  if (!["jsonl", "json", "tsv"].includes(format)) throw new Error("candidates --format must be jsonl, json or tsv");
  const paths = await resolveSessions({
    nativeAntigravity: true, specs,
    ...(values.root === undefined ? {} : { root: values.root }),
    ...(values.project === undefined ? {} : { project: values.project }),
    ...(values.last === undefined ? {} : { last: Number(values.last) }),
    ...(values.since === undefined ? {} : { since: values.since }),
    ...(values.source === undefined ? {} : { source: values.source as SourceSelection }),
  });
  const found: Candidate[] = [];
  let failed = 0;
  for (const path of paths) {
    try {
      found.push(...sessionCandidates(await loadSessionFile(path, { full: true, ...(values.config === undefined ? {} : { configPath: values.config }) })));
    } catch (error) {
      failed += 1;
      console.error(`skipped ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (values.inbox) {
    const path = inboxPath(homedir());
    console.error(`${await appendToInbox(path, found)} new of ${found.length} candidates queued in ${path}`);
  } else writeCandidates(found, format);
  if (failed > 0) {
    console.error(`${failed} of ${paths.length} sessions could not be read`);
    process.exitCode = 1;
  }
}

async function recall(values: Values): Promise<void> {
  const format = values.format ?? "text";
  if (format !== "text" && format !== "json") throw new Error("recall --format must be text or json");
  const lessons = matchingLessons(await readLessons(values.cwd ?? process.cwd(), homedir()), (values.query ?? "").split(/\s+/));
  if (format === "json") process.stdout.write(`${JSON.stringify(lessons, null, 2)}\n`);
  else if (lessons.length > 0) process.stdout.write(`${recallContext(lessons)}\n`);
}

async function inbox(values: Values): Promise<void> {
  const format = values.format ?? "jsonl";
  if (!["jsonl", "json", "tsv"].includes(format)) throw new Error("inbox --format must be jsonl, json or tsv");
  const path = inboxPath(homedir());
  const root = projectRoot(values.cwd ?? process.cwd());
  const selected = (await readInbox(path)).filter((candidate) => values.all || isInside(candidate.cwd, root));
  writeCandidates(selected, format);
  if (values.clear) console.error(`removed ${await removeFromInbox(path, new Set(selected.map(candidateKey)))} candidates from ${path}`);
}

/* A hook never fails the agent's session: errors go to stderr and the exit code stays 0. */
async function hook(event: string | undefined): Promise<void> {
  if (event !== "session-start" && event !== "stop") throw new Error("hook takes session-start or stop");
  try {
    const input = parseHookInput(await readStdin());
    if (event === "session-start") {
      process.stdout.write(sessionStartOutput(recallContext(await readLessons(input.cwd ?? process.cwd(), homedir()))));
      return;
    }
    const spec = input.transcriptPath ?? input.sessionId;
    if (spec === null) return;
    const [path] = await resolveSessions({ specs: [spec], source: "all", nativeAntigravity: true, onNotice: () => {} });
    if (path === undefined) return;
    await appendToInbox(inboxPath(homedir()), sessionCandidates(await loadSessionFile(path, { full: true })));
  } catch (error) {
    console.error(`dvdst memory hook ${event}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function hooks(action: string | undefined, values: Values): Promise<void> {
  if (action !== "install" && action !== "uninstall" && action !== "status") throw new Error("hooks takes install, uninstall or status");
  if (values.host !== "claude" && values.host !== "codex") throw new Error("hooks requires --host claude or --host codex");
  const host: HookHost = values.host;
  const path = hookConfigPath(host, homedir(), process.env);
  const config = await readHookConfig(path);
  if (action === "status") {
    process.stdout.write(`${JSON.stringify({ host, path, hooks: memoryHookStatus(config) }, null, 2)}\n`);
    return;
  }
  const prefix = values.command ?? defaultHookPrefix();
  const next = action === "install" ? withMemoryHooks(config, (event: MemoryHookEvent) => `${prefix}${MEMORY_HOOK_MARKER}${event}`) : withoutMemoryHooks(config);
  if (values["dry-run"]) {
    process.stdout.write(`${JSON.stringify(next, null, 2)}\n`);
    return;
  }
  await writeHookConfig(path, next);
  console.error(`${action === "install" ? "installed memory hooks in" : "removed memory hooks from"} ${path}${host === "codex" && action === "install" ? "; run /hooks in Codex to trust them" : ""}`);
}

async function main(): Promise<void> {
  const { values, positionals } = parse(process.argv.slice(3));
  if (values.help) usage(0);
  const [subcommand, ...rest] = positionals;
  if (subcommand === undefined || !SUBCOMMANDS.includes(subcommand)) usage();
  if (subcommand === "candidates") await candidates(rest, values);
  else if (subcommand === "recall") await recall(values);
  else if (subcommand === "inbox") await inbox(values);
  else if (subcommand === "hook") await hook(rest[0]);
  else await hooks(rest[0], values);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

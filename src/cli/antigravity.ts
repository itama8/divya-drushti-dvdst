import { link, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { antigravityMatchesProject } from "../pi/resolve-sessions.js";
import { antigravityBrainToJsonl, hasAntigravityBrain, loadAntigravityBrain } from "../sources/antigravity-brain.js";
import { discoverAntigravityDataRoots, enumerateAntigravitySessions, readAntigravitySession } from "../sources/antigravity-native.js";
import { serializeAntigravitySaved } from "../sources/antigravity-saved.js";
import { convertAntigravityStream } from "../sources/antigravity-stream.js";
import { CLI_OPTIONS, parserOptions } from "./command-options.js";
import { guardStdout } from "./stdout.js";

async function inventory(dataRoot: string | undefined) {
  const roots = await discoverAntigravityDataRoots(homedir(), dataRoot);
  const profiles = await Promise.all(roots.map(root => enumerateAntigravitySessions(root)));
  return {
    sessions: profiles.flatMap(profile => profile.sessions.map(session => ({ ...session, dataRoot: profile.dataRoot }))),
    issues: profiles.flatMap(profile => profile.issues.map(issue => ({ dataRoot: profile.dataRoot, issue }))),
  };
}

async function readInput(input: string): Promise<string> {
  if (input !== "-") return readFile(input, "utf8");
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function writeCapture(out: string, jsonl: string): Promise<void> {
  const destination = resolve(out);
  const directory = await mkdtemp(join(dirname(destination), ".dvdst-antigravity-"));
  const temporary = join(directory, "capture.jsonl");
  try {
    await writeFile(temporary, jsonl, { mode: 0o600 });
    await link(temporary, destination);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function importTranscript(input: string, id: string | undefined): Promise<string> {
  if (!id?.trim() || input === "-") throw new Error("Provide a logs directory or transcript file and --session <id> for --format transcript.");
  const path = resolve(input);
  if ((await stat(path)).isDirectory()) return loadAntigravityBrain(path, { id });
  return antigravityBrainToJsonl([{ file: basename(path), bytes: await readFile(path) }], { id, logsDir: dirname(path) });
}

async function main(): Promise<void> {
  const listing = process.argv[2] === "antigravity-list";
  const { values } = parseArgs({ args: process.argv.slice(3), options: parserOptions(CLI_OPTIONS.antigravity) });
  if (values.help) {
    console.error(listing
      ? "Usage: dvdst antigravity-list [--project <name>] [--data-root <dir>]"
      : "Usage: dvdst antigravity-import (--session <id-or-prefix> [--data-root <dir>] [--format transcript|sqlite] | --input <path|-> [--session <id>] [--format stream-json|acp|transcript]) [--out <path>]");
    return;
  }
  if (listing) {
    if ([values.input, values.session, values.format, values.out].some(value => value !== undefined)) {
      throw new Error("antigravity-list accepts --project and --data-root.");
    }
    const { sessions, issues } = await inventory(values["data-root"]);
    const project = values.project;
    const selected = project === undefined ? sessions : sessions.filter(session =>
      [session.cwd, ...session.workspacePaths ?? []].some(path => antigravityMatchesProject(path, project)));
    process.stdout.write(`${JSON.stringify({ sessions: selected, issues })}\n`);
    return;
  }
  if (values.project !== undefined) throw new Error("--project applies to antigravity-list.");
  let jsonl: string;
  if (values.input !== undefined) {
    if (values["data-root"] !== undefined) throw new Error("--data-root applies to saved conversations only.");
    const { format } = values;
    if (format === "sqlite") throw new Error("Select a saved SQLite conversation with --session and --data-root.");
    if (format !== undefined && format !== "stream-json" && format !== "acp" && format !== "transcript") throw new Error("--input supports --format stream-json, acp, or transcript.");
    jsonl = format === "transcript" ? await importTranscript(values.input, values.session)
      : convertAntigravityStream(await readInput(values.input), {
        ...(format === undefined ? {} : { format }),
        ...(values.session === undefined ? {} : { sessionId: values.session }),
        nativeSource: values.input === "-" ? "stdin" : resolve(values.input),
      });
  } else {
    const { format, session: prefix } = values;
    if (!prefix) throw new Error("Provide --session for saved history or --input for a recorded stream.");
    if (format !== undefined && format !== "transcript" && format !== "sqlite") throw new Error("--session without --input supports --format transcript or sqlite.");
    const { sessions, issues } = await inventory(values["data-root"]);
    const matches = sessions.filter(session => session.id.toLowerCase().startsWith(prefix.toLowerCase()));
    if (matches.length === 0) {
      const details = issues.length ? ` Profile issues: ${JSON.stringify(issues)}` : "";
      throw new Error(`No saved Antigravity conversation matches ${JSON.stringify(prefix)}.${details}`);
    }
    if (matches.length > 1) throw new Error("Multiple saved Antigravity conversations match. Use the full ID and, if needed, --data-root.");
    const selected = matches[0]!;
    const { id, dataRoot } = selected;
    const logs = join(dataRoot, "brain", id, ".system_generated", "logs");
    if (format === "transcript") {
      jsonl = await loadAntigravityBrain(logs, selected);
    } else {
      const native = await readAntigravitySession(dataRoot, id);
      const { coverage } = native;
      let transcript: string | undefined;
      if (format === undefined) {
        try {
          if (await hasAntigravityBrain(logs)) transcript = await loadAntigravityBrain(logs, native.session);
        } catch (error) {
          coverage.issues.push({ path: logs, message: error instanceof Error ? error.message : String(error) });
        }
      }
      const hasTrajectory = coverage.userMessages > 0 || coverage.assistantMessages > 0 || coverage.toolResults > 0;
      jsonl = transcript !== undefined && !hasTrajectory ? transcript : serializeAntigravitySaved(native, transcript);
    }
  }
  if (values.out === undefined) process.stdout.write(jsonl);
  else await writeCapture(values.out, jsonl);
}

guardStdout();
try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

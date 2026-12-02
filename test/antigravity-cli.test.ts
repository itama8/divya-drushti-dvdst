import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { AntigravityNativeRead } from "../src/sources/antigravity-native.js";
import { serializeAntigravitySaved } from "../src/sources/antigravity-saved.js";

const executable = resolve("bin/dvdst.mjs");
const session = "37c0fa6a-32b9-4fe5-a8fb-308f752304c4";

function run(args: string[], input?: string) {
  return spawnSync(process.execPath, [executable, ...args], {
    encoding: "utf8", input, env: { ...process.env, DVDST_CACHE: "off" },
  });
}

test("Antigravity CLI capture is privately written and searchable as file evidence", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dvdst-antigravity-cli-"));
  try {
    const output = join(directory, "capture.jsonl");
    const tool = { conversation_id: session, step_index: 1, step_type: "tool", tool_name: "read_file" };
    const info = { name: "read_file", parameters: { Path: "sample.txt", StartLine: 2, EndLine: 4 } };
    const capture = [
      { event: "init", conversation_id: session, init: { cwd: directory } },
      { event: "step_update", step_update: { ...tool, state: "ACTIVE", tool_info: info } },
      { event: "step_update", step_update: { ...tool, state: "DONE", duration_seconds: 0.75, tool_info: { ...info, output: "synthetic result" } } },
    ].map(row => JSON.stringify(row)).join("\n");
    const args = ["antigravity-import", "--input", "-", "--out", output];
    const imported = run(args, capture);
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(imported.stdout, "");
    if (process.platform !== "win32") assert.equal((await stat(output)).mode & 0o777, 0o600);
    const snapshot = await readFile(output, "utf8");
    assert.equal(JSON.parse(snapshot.split("\n")[0]!).id, session);
    assert.notEqual(run(args, capture).status, 0);
    assert.equal(await readFile(output, "utf8"), snapshot);

    const calls = run(["calls", output, "--family", "read", "--full"]);
    assert.equal(calls.status, 0, calls.stderr);
    const row = JSON.parse(calls.stdout);
    assert.equal(row.tool, "read");
    assert.equal(row.path, "sample.txt");
    assert.equal(row.args.Path, "sample.txt");
    assert.equal(row.args.offset, 2);
    assert.equal(row.args.limit, 3);
    assert.equal(row.isError, null);
    assert.equal(row.durationMs, 750);

    const search = run(["search", output, "--in", "results", "--query", "synthetic result"]);
    assert.equal(search.status, 0, search.stderr);
    assert.equal(JSON.parse(search.stdout).session, session);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("saved import enriches matching planner steps and preserves SQLite identity", () => {
  const assistant = (step: number, text: string) => ({
    type: "message" as const,
    id: `step:${step}`,
    nativeSource: { path: "saved.db", table: "steps" as const, rowid: step, step },
    message: { role: "assistant", content: [{ type: "text", text }, { type: "toolCall", id: `sqlite-call-${step}`, name: "read_file", arguments: { Path: "example.txt" } }] },
  });
  const nativeSource = { dataRoot: "saved", databasePath: "saved.db" };
  const coverage = {
    kind: "trajectory" as const, expectedSteps: 2, trajectorySteps: 2,
    userMessages: 0, assistantMessages: 2, toolCalls: 0, toolResults: 0,
    genericSteps: 0, searchChunks: 0, caveats: [], issues: [],
  };
  const native: AntigravityNativeRead = {
    session: { id: session }, coverage,
    header: { type: "antigravity_session", version: 1, id: session, capture: "antigravity-sqlite", coverage, nativeSource },
    records: [assistant(1, "same"), assistant(2, "native-only text")],
  };
  const planner = (stepIndex: number, text: string) => ({
    type: "message",
    nativeSource: { stepIndex, locators: [{ file: "transcript_full.jsonl", line: stepIndex }] },
    message: {
      role: "assistant", model: "fixture-model", usage: { input: 12 },
      content: [{ type: "text", text }, { type: "toolCall", id: `generated-call-${stepIndex}`, name: "read_file", arguments: { Path: "example.txt" } }],
    },
  });
  const generated = [{ type: "antigravity_session", version: 1, id: session }, planner(1, "same"), planner(2, "stale text")]
    .map(row => JSON.stringify(row)).join("\n");
  const [header, confirmed, stale] = serializeAntigravitySaved(native, generated).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(header.coverage.transcriptSupplement.matchedAssistantSteps, 1);
  assert.equal(confirmed.id, "step:1");
  assert.equal(confirmed.message.model, "fixture-model");
  assert.equal(confirmed.message.usage.input, 12);
  assert.equal(confirmed.message.content[1].id, "sqlite-call-1");
  assert.equal(confirmed.supplementalNativeSource.locators[0].file, "transcript_full.jsonl");
  assert.equal(stale.message.usage, undefined);
  assert.equal(stale.message.content[0].text, "native-only text");
});

test("a copied generated transcript imports by path without a saved profile", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dvdst-antigravity-transcript-"));
  try {
    const path = join(directory, "transcript_full.jsonl");
    await writeFile(path, JSON.stringify({
      type: "USER_INPUT", step_index: 0, source: "USER_EXPLICIT", status: "DONE",
      created_at: "2026-10-01T12:00:00Z", content: "Synthetic prompt.",
    }) + "\n");
    const result = run(["antigravity-import", "--input", path, "--format", "transcript", "--session", session]);
    assert.equal(result.status, 0, result.stderr);
    const [header, message] = result.stdout.trim().split("\n").map(line => JSON.parse(line));
    assert.equal(header.id, session);
    assert.equal(header.capture, "native-brain");
    assert.equal(header.nativeSource.logsDir, directory);
    assert.equal(message.message.role, "user");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

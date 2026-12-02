import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { conversationFromSession, readMessage, searchConversation } from "../src/analysis/conversation.js";
import { queryInspection } from "../src/analysis/inspection.js";
import { readCall } from "../src/analysis/read-call.js";
import { loadSessionFile } from "../src/analysis/session.js";
import { extractArtifacts } from "../src/artifacts/extract.js";
import { extractEvents } from "../src/events/extract.js";
import { normalizeSnapshot } from "../src/normalize/normalize.js";
import { antigravityCaptureRoot, resolveSessions } from "../src/pi/resolve-sessions.js";
import { buildProbeBundle } from "../src/probe/build-bundle.js";
import { collectStageFromSession } from "../src/stage/stage.js";
import { ingestSessionFile } from "../src/store/ingest-session.js";
import { readSessionSnapshot } from "../src/store/read-session.js";

const header = { type: "antigravity_session", version: 1, id: "capture-main" };
const capture = { producer: "synthetic" };
const coverage = { history: "partial" };
const nativeSource = { kind: "fixture" };
const locator = { table: "fixture_steps", rowId: 42 };
const msg = (id: string, role: string, content: unknown, extra = {}) => ({ type: "message", id, message: { role, content, ...extra } });
const call = (id: string, name: string, args: unknown) => ({ type: "toolCall", id, name, arguments: args });
const result = (id: string, content: unknown, extra = {}) => msg(`result-${id}`, "toolResult", content, { toolCallId: id, ...extra });
const encode = (records: unknown[]) => `\r\n${records.map(record => JSON.stringify(record)).join("\r\n")}\r\n`;
const cli = (...args: string[]) => spawnSync(process.execPath, ["bin/dvdst.mjs", ...args], { encoding: "utf8", env: { ...process.env, DVDST_CACHE: "off" } });
const fromJsonl = (body: string) => body.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));

async function sandbox(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "dvdst-antigravity-core-"));
  try { await run(root); }
  finally { await rm(root, { recursive: true, force: true }); }
}

async function fixture(root: string) {
  const file = join(root, "unrelated-filename.jsonl");
  const event = { ...msg("generic", "assistant", [call("guessed", "write", { path: "fake.txt" })]), type: "antigravity_event", locator };
  const records = [
    { ...header, cwd: root, capture, coverage, nativeSource },
    msg("user", "user", "Check ⚙️ evidence", { origin: "submitted" }),
    event,
    { ...msg("assistant", "assistant", [call("shell", "bash", { command: "npm test" }), call("missing", "write", { path: "x.txt" }),
      call("read-unknown", "read", { path: "fixture/SKILL.md" }), call("custom", "provider_specific", { x: 1 })], { usage: { input: 12, output: 4 } }), locator },
    result("shell", "Captured output", { details: { durationSeconds: 1.25 } }),
    result("read-unknown", "# Synthetic skill"),
    result("custom", undefined, { isError: true }),
    msg("assistant2", "assistant", [call("read-ok", "read", { path: "fixture/SKILL.md" }), call("explicit-shell-fail", "bash", { command: "npm run build" })]),
    result("read-ok", "# Synthetic skill", { isError: false }),
    result("explicit-shell-fail", "", { details: { exitCode: 2 } }),
    msg("assistant3", "assistant", [call("read-repeat", "read", { path: "fixture/SKILL.md" })]),
    result("read-repeat", "# Synthetic skill", { isError: false }),
  ];
  const bytes = Buffer.from(encode(records));
  await writeFile(file, bytes);
  return { file, records, bytes };
}

it("reads canonical captures with byte-pinned references, coverage, and observed outcomes", async () => sandbox(async root => {
  const { file, records, bytes } = await fixture(root);
  const session = await loadSessionFile(file);
  assert.equal(session.source, "antigravity");
  assert.equal(session.session, header.id);
  assert.equal(session.fingerprint, createHash("sha256").update(bytes).digest("hex"));
  assert.deepEqual([session.overview.capture, session.overview.coverage, session.overview.nativeSource], [capture, coverage, nativeSource]);
  assert.equal(session.overview.cost, null);
  assert.equal(session.overview.inputTokens, null);
  assert.equal(session.overview.outputTokens, null);
  assert.equal(session.overview.peakContextTokens, null);
  assert.equal(session.overview.systemPromptBytes, null);
  assert.equal(session.turns[0]!.inputTokens, 12);
  assert.equal(session.turns[0]!.outputTokens, 4);
  assert.equal(session.turns[0]!.contextTokens, null);
  assert.equal(session.turns[1]!.inputTokens, null);
  assert.equal(session.overview.calls, 7);
  assert.deepEqual(session.records[2]!.value, records[2]);
  assert.deepEqual(session.records[3]!.value, records[3]);
  const ref = session.records[3]!.source;
  assert.equal(ref.line, 5);
  assert.deepEqual(JSON.parse(bytes.subarray(ref.byteStart, ref.byteEnd).toString("utf8")), records[3]);

  const byId = Object.fromEntries(session.calls.map(row => [row.callId, row]));
  assert.equal(byId.shell!.isError, null);
  assert.equal(byId.shell!.resultLine, 6);
  assert.equal(byId.shell!.durationMs, 1250);
  assert.equal(byId.missing!.resultLine, null);
  assert.equal(byId.custom!.tool, "provider_specific");
  assert.equal(byId.custom!.resultBytes, null);
  assert.equal(byId.custom!.isError, true);
  assert.equal(byId["explicit-shell-fail"]!.isError, true);
  assert.deepEqual(byId["read-ok"]!.rereads, []);
  assert.deepEqual(byId["read-repeat"]!.rereads, ["fixture/SKILL.md"]);

  const conversation = conversationFromSession(session);
  assert.deepEqual(conversation.messages.map(item => item.metadata.id), records.slice(1).filter(record => record.type === "message").map(record => (record as { id: string }).id));
  assert.equal(searchConversation(conversation, { query: "Check" }).matched, 1);
  const message = await readMessage({ ref: conversation.messages[0]!.metadata.ref });
  assert.equal(message.messages.find(row => row.seq === message.anchorSeq)!.text.text, "Check ⚙️ evidence");
  const exact = await readCall({ ref: byId.shell!.ref as string });
  assert.equal(exact.source, "antigravity");
  assert.equal(exact.result?.text, "Captured output");
  assert.equal((await readCall({ ref: byId.custom!.ref as string })).result, null);
  await writeFile(file, Buffer.concat([bytes, Buffer.from("\n")]));
  await assert.rejects(readCall({ ref: byId.shell!.ref as string }), /Stale call reference/);
  await assert.rejects(readMessage({ ref: conversation.messages[0]!.metadata.ref }), /Stale message reference/);
}));

it("preserves raw snapshots and unknown outcomes through stored and direct evidence", async () => sandbox(async root => {
  const { file, bytes } = await fixture(root);
  const store = join(root, "evidence");
  const ingested = await ingestSessionFile(file, store);
  assert.equal(ingested.manifestStatus, "complete");
  const selection = { store, sessionId: ingested.sessionId, sourceHash: ingested.sourceHash };
  const snapshot = await readSessionSnapshot(selection);
  assert.match(snapshot.path, /sessions\/antigravity\//);
  assert.deepEqual(await readFile(snapshot.rawPath), bytes);
  assert.deepEqual(snapshot.manifest.adapter, { name: "antigravity", version: 1 });
  assert.deepEqual((snapshot.manifest.source as { coverage: unknown }).coverage, coverage);
  assert.equal((await readSessionSnapshot({ store, sessionId: header.id })).sourceHash, ingested.sourceHash);

  const directSession = await loadSessionFile(file);
  const storedSession = await loadSessionFile(snapshot.rawPath);
  assert.deepEqual(storedSession.overview, { ...directSession.overview, path: snapshot.rawPath });
  for (const kind of ["commands", "files", "skills"] as const) {
    const rows = (path: string) => queryInspection(path === file ? directSession : storedSession, kind).rows;
    const withoutPathRefs = (path: string) => rows(path).map(({ segment, ref, messageRef, ...rest }) => rest);
    assert.deepEqual(withoutPathRefs(file), withoutPathRefs(snapshot.rawPath));
  }
  const storedCommands = cli("commands", "--contract", "exploration", "--store", store, "--session", ingested.sessionId, "--outcome", "unknown", "--page");
  assert.equal(storedCommands.status, 0, storedCommands.stderr);
  const page = JSON.parse(storedCommands.stdout);
  assert.equal(page.complete, true);
  assert.equal(page.matched, 1);
  assert.equal(page.rows[0].outcome, "unknown");
  assert.equal(page.rows[0].resultSource.line, 6);
  assert.equal((await readCall({ ref: page.rows[0].ref })).fingerprint, snapshot.sourceHash);
  assert.equal(queryInspection(directSession, "files", { outcome: "unfinished" }).rows[0]!.callId, "missing");
  assert.equal(queryInspection(directSession, "skills", { loadStatus: "unconfirmed" }).matched, 1);

  await normalizeSnapshot(selection);
  await extractArtifacts(selection);
  await extractEvents(selection);
  const toolResults = fromJsonl(await readFile(join(snapshot.path, "records", "tool-results.jsonl"), "utf8"));
  assert.equal(toolResults.find(row => row.toolCallId === "shell").isError, null);
  const entries = fromJsonl(await readFile(join(snapshot.path, "records", "entries.jsonl"), "utf8"));
  assert.deepEqual(entries.find(row => row.id === "generic").data.locator, locator);
  const commands = fromJsonl(await readFile(join(snapshot.path, "artifacts", "commands.jsonl"), "utf8"));
  assert.equal(commands.find(row => row.toolCallId === "shell").result.isError, null);
  const events = fromJsonl(await readFile(join(snapshot.path, "events", "deterministic.jsonl"), "utf8"));
  assert.deepEqual(events.filter(row => row.kind === "command-failed").map(row => row.toolCallId), ["explicit-shell-fail"]);
  assert.ok(events.every(row => row.kind !== "command-succeeded"));
  const probe = await buildProbeBundle({ sessionPath: file });
  assert.equal(probe.validation.passed, 0);
  assert.equal(probe.validation.unfinishedCalls, 1);
  assert.deepEqual(probe.validation.unknownOutcomes?.map(row => row.callId), ["shell", "read-unknown"]);
  assert.deepEqual(probe.session.coverage, coverage);
  assert.equal((probe.commands[0] as { result: { isError: boolean | null } }).result.isError, null);

  // The raw capture remains valid analysis evidence even if it claims a write succeeded.
  const write = msg("assistant", "assistant", [call("w", "write", { path: "x.txt", content: "new" })]);
  assert.throws(() => collectStageFromSession(encode([header, write, result("w", "", { isError: false })])), /unsupported for session staging/);
}));

it("selects captures by header project, start, and ID, with explicit overrides", async () => sandbox(async home => {
  const cwd = join(home, "work", "here");
  const other = join(home, "work", "elsewhere");
  const root = antigravityCaptureRoot(home);
  const piRoot = join(home, ".pi", "agent", "sessions", `--${cwd.slice(1).replaceAll("/", "-")}--`);
  await Promise.all([mkdir(root, { recursive: true }), mkdir(piRoot, { recursive: true })]);
  const main = join(root, "z-file.jsonl");
  const older = join(root, "z-ancient.jsonl");
  const remote = join(root, "a-file.jsonl");
  const unknown = join(root, "new-on-disk.jsonl");
  const pi = join(piRoot, "pi.jsonl");
  await Promise.all([
    writeFile(main, encode([{ ...header, cwd, timestamp: "2026-12-02T01:00:00+01:00" }])),
    writeFile(older, encode([{ ...header, id: "previous", cwd, timestamp: "2026-11-30T00:00:00Z" }])),
    writeFile(remote, encode([{ ...header, id: "remote-session", cwd: other, timestamp: "2026-12-03T00:00:00Z" }])),
    writeFile(unknown, encode([{ ...header, id: "unknown-start", cwd }, { type: "antigravity_event", timestamp: "2026-12-31T00:00:00Z" }])),
    writeFile(pi, encode([{ type: "session", id: "pi", cwd, timestamp: "2026-12-01T00:00:00Z" }])),
    writeFile(join(root, "raw.jsonl"), encode([{ event: "init" }])),
  ]);
  const options = { home, cwd, env: {}, onNotice: () => {} };
  assert.deepEqual(await resolveSessions({ ...options, specs: ["latest"] }), [pi]);
  assert.deepEqual(await resolveSessions({ ...options, specs: ["latest"], source: "all" }), [main]);
  assert.deepEqual(await resolveSessions({ ...options, specs: ["latest"], source: "antigravity" }), [main]);
  assert.deepEqual(await resolveSessions({ ...options, specs: [], source: "antigravity", since: "2026-12-02T00:00:00Z" }), [main]);
  assert.deepEqual(await resolveSessions({ ...options, specs: [], source: "antigravity" }), [unknown, older, main]);
  assert.deepEqual(await resolveSessions({ ...options, specs: [], env: { DVDST_SOURCE: "antigravity" }, last: 1 }), [main]);
  assert.deepEqual(await resolveSessions({ ...options, specs: ["capture-ma"] }), [main]);
  assert.deepEqual(await resolveSessions({ ...options, specs: ["remote-session"], source: "antigravity" }), [remote]);
  assert.deepEqual(await resolveSessions({ ...options, specs: [], source: "all", project: "elsewhere" }), [remote]);
  assert.deepEqual(await resolveSessions({ ...options, specs: ["2026-12-03"], source: "antigravity", root }), [remote]);
  assert.deepEqual(await resolveSessions({ ...options, specs: [root], source: "antigravity", last: 1 }), [remote]);
  assert.deepEqual(await resolveSessions({ ...options, specs: [main], source: "pi" }), [main]);

  const overview = cli("overview", "latest", "--source", "antigravity", "--root", root);
  assert.equal(overview.status, 0, overview.stderr);
  assert.equal(JSON.parse(overview.stdout).session, "remote-session");
  assert.equal(JSON.parse(overview.stdout).endedAt, null);
  assert.equal(JSON.parse(overview.stdout).firstPrompt, null);
}));

it("rejects unsupported interchange versions and reports malformed captures as source failures", async () => sandbox(async root => {
  const file = join(root, "unsupported.jsonl");
  const good = join(root, "valid.jsonl");
  const store = join(root, "store");
  await writeFile(file, encode([{ ...header, version: 2 }]));
  await writeFile(good, encode([header]));
  await assert.rejects(loadSessionFile(file), /Antigravity capture header on line 2 must use version 1/);
  await assert.rejects(ingestSessionFile(file, store), /must use version 1/);
  const result = cli("overview", file, good, "--format", "json");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /1 of 2 sessions could not be read/);
  assert.equal(JSON.parse(result.stdout)[0].session, header.id);
  await writeFile(file, encode([header, { type: "session", id: "wrong" }]));
  await assert.rejects(loadSessionFile(file), /Expected an Antigravity message or event on line 3/);
  const ingested = await ingestSessionFile(file, store);
  assert.equal(ingested.manifestStatus, "partial");
  await assert.rejects(normalizeSnapshot({ store, sessionId: ingested.sessionId }), /Expected an Antigravity message or event/);
}));

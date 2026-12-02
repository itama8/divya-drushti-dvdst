import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import {
  discoverAntigravityDataRoots, enumerateAntigravitySessions, exportAntigravitySession, readAntigravitySession,
} from "../src/sources/antigravity-native.js";

const sqlite = await import("node:sqlite").catch(error => {
  if ((error as NodeJS.ErrnoException).code === "ERR_UNKNOWN_BUILTIN_MODULE") return undefined;
  throw error;
});
const sqliteOptions = sqlite === undefined ? { skip: "node:sqlite unavailable" } : {};

const id = "00000000-1111-2222-3333-444444444444";
const otherId = "00000000-1111-2222-3333-555555555555";
const summarySchema = `create table conversation_summaries (
  conversation_id text primary key, title text, step_count integer, last_modified_time datetime,
  workspace_uris text, raw_summary blob
)`;
const stepsSchema = `create table steps (
  idx integer primary key, step_type integer, status integer, step_format integer, has_subtrajectory integer, step_payload blob
)`;

async function temporaryDirectory(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), "dvdst-agy-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function varint(number: number): Buffer {
  const bytes = [];
  while (number >= 128) {
    bytes.push((number % 128) | 128);
    number = Math.floor(number / 128);
  }
  return Buffer.from([...bytes, number]);
}

const integer = (field: number, value: number) => Buffer.concat([varint(field * 8), varint(value)]);
function field(tag: number, ...values: (Buffer | string)[]): Buffer {
  const data = Buffer.concat(values.map(value => Buffer.from(value)));
  return Buffer.concat([varint(tag * 8 + 2), varint(data.length), data]);
}

const timestamp = (tag: number) => field(tag, integer(1, 1_800_000_000), integer(2, 241_012_034));
function step(kind: number, state: number, metadata: Buffer, ...payload: Buffer[]) {
  return Buffer.concat([integer(1, kind), integer(4, state), field(5, timestamp(1), metadata), ...payload]);
}

test("Antigravity profile discovery checks standard and T3 profile directories", async t => {
  const home = await temporaryDirectory(t);
  const standard = join(home, ".gemini", "antigravity-cli");
  const providers = join(home, ".t3", "userdata", "providers", "antigravity");
  const profile = join(providers, "test-profile", "antigravity-acp");
  await mkdir(profile, { recursive: true });
  await mkdir(join(providers, "irrelevant", "config"), { recursive: true });
  assert.deepEqual(await discoverAntigravityDataRoots(home), [standard, profile]);
  assert.deepEqual(await discoverAntigravityDataRoots(home, profile), [profile]);
});

test("Antigravity metadata-only sessions expose source and workspace paths without inventing steps", sqliteOptions, async t => {
  const home = await temporaryDirectory(t);
  const root = join(home, ".gemini", "antigravity-cli");
  await mkdir(join(root, "conversations"), { recursive: true });
  await mkdir(join(root, "cache"));
  const summaryPath = join(root, "conversation_summaries.db");
  const summary = new sqlite!.DatabaseSync(summaryPath);
  summary.exec(summarySchema);
  summary.prepare("insert into conversation_summaries values (?,?,?,?,?,?)").run(
    id, "Synthetic summary", 0, "0001-01-01 00:00:00+00:00", '["file:///one","file:///two"]',
    Buffer.concat([field(4, id), timestamp(7)]),
  );
  summary.close();
  const empty = new sqlite!.DatabaseSync(join(root, "conversations", `${id}.db`));
  empty.exec(stepsSchema);
  empty.close();
  await writeFile(join(root, "cache/conversation_metadata.json"), JSON.stringify({
    "profile/key": { [otherId]: { summary: {
      ID: otherId, Title: "Cache entry", WorkspaceURIs: ["file:///tmp/cache%20workspace"], NumSteps: 3,
      UpdatedAt: "2027-01-15T09:00:00Z",
    } } },
  }));
  const inventory = await enumerateAntigravitySessions(home);
  assert.equal(inventory.dataRoot, root);
  assert.deepEqual(inventory.issues, []);
  assert.deepEqual(inventory.sessions.map(session => session.id), [otherId, id]);
  assert.equal(inventory.sessions[0]?.cwd, "/tmp/cache workspace");
  assert.match(JSON.stringify(inventory.sessions[0]?.metadataSource), /profile~1key/);

  const read = await readAntigravitySession(root, id);
  assert.deepEqual(read.session.workspacePaths, ["/one", "/two"]);
  assert.equal(read.header.cwd, undefined);
  assert.equal(read.header.timestamp, "2027-01-15T08:00:00.241Z");
  assert.deepEqual(read.records, []);
  assert.equal(read.coverage.kind, "metadata-only");
  assert.equal(read.coverage.trajectorySteps, 0);
  assert.deepEqual(read.header.nativeSource.metadata, { path: summaryPath, table: "conversation_summaries", rowid: 1 });
  const cached = await readAntigravitySession(root, otherId);
  assert.equal(cached.coverage.trajectorySteps, null);
  assert.equal(cached.coverage.expectedSteps, 3);
  await assert.rejects(() => readAntigravitySession(root, "../x"), /full conversation UUID/);
});

test("Antigravity reads committed WAL steps, joins exact tool IDs, and keeps unsupported evidence", sqliteOptions, async t => {
  const root = await temporaryDirectory(t);
  const directory = join(root, "conversations");
  await mkdir(directory);
  const databasePath = join(directory, `${id}.db`);
  const db = new sqlite!.DatabaseSync(databasePath);
  t.after(() => db.close());
  db.exec(`pragma journal_mode = wal; ${stepsSchema};
    create table trajectory_metadata_blob (id text primary key, data blob)`);
  db.prepare("insert into trajectory_metadata_blob values ('main',?)").run(
    Buffer.concat([timestamp(2), field(7, "file:///tmp/synthetic")]),
  );
  const insert = db.prepare("insert into steps values (?,?,?,?,?,?)");
  const call = (toolId: string) => Buffer.concat([field(1, toolId), field(2, "read_file"), field(3, '{"Path":"sample.txt"}')]);
  insert.run(0, 14, 3, 0, 0, step(14, 3, integer(3, 4), field(19, field(2, "Synthetic prompt"))));
  insert.run(1, 15, 3, 0, 0, step(15, 3, Buffer.alloc(0), field(20,
    field(1, "Synthetic response"), field(7, call("one")), field(7, call("two")), field(7, call("three")), field(7, call("four")),
  )));
  insert.run(2, 132, 3, 0, 0, step(132, 3, field(4, call("one")),
    field(140, field(2, field(1, "Text that could include a tool-specific error")))));
  insert.run(3, 132, 7, 0, 0, step(132, 7, field(4, call("two")), field(31, field(2, "Synthetic native failure")), field(140)));
  insert.run(4, 132, 6, 0, 0, step(132, 6, field(4, call("three")), field(140, field(2, field(1, "Partial output")))));
  insert.run(5, 132, 3, 0, 0, step(132, 3, field(4, call("orphan")), field(140, field(2, field(1, "Orphan output")))));
  insert.run(6, 15, 3, 1, 1, Buffer.from("unsupported"));
  insert.run(7, 15, 3, 0, 0, Buffer.from([0xff]));
  insert.run(8, 101, 3, 0, 0, step(101, 3, Buffer.alloc(0), field(114, field(1, "System observation"), field(3, "example"))));

  const names = (await readdir(directory)).sort();
  assert.equal(names.length, 3);
  const before = await Promise.all(names.map(name => readFile(join(directory, name))));
  const read = await readAntigravitySession(root, id);
  assert.equal(read.header.cwd, "/tmp/synthetic");
  assert.deepEqual(read.header.nativeSource.trajectoryMetadata, { path: databasePath, table: "trajectory_metadata_blob", key: "main" });
  assert.equal(read.session.stepCount, undefined);
  assert.equal(read.coverage.kind, "trajectory");
  assert.equal(read.coverage.trajectorySteps, 9);
  assert.equal(read.coverage.toolCalls, 4);
  assert.equal(read.coverage.toolResults, 2);
  assert.equal(read.coverage.genericSteps, 5);
  assert.ok(read.coverage.caveats.some(caveat => caveat.includes("Subtrajectory")));
  const messages = read.records.filter(record => record.type === "message");
  assert.deepEqual(messages[0]?.message, {
    role: "user", origin: "submitted", content: [{ type: "text", text: "Synthetic prompt" }],
  });
  const planner = messages[1]?.message as { content: Array<Record<string, unknown>> };
  assert.deepEqual(planner.content[1], { type: "toolCall", id: "one", name: "read_file", arguments: { Path: "sample.txt" } });
  assert.deepEqual(messages[2]?.message, {
    role: "toolResult", toolCallId: "one", toolName: "read_file",
    content: [{ type: "text", text: "Text that could include a tool-specific error" }],
  });
  assert.deepEqual(messages[3]?.message, {
    role: "toolResult", toolCallId: "two", toolName: "read_file", isError: true,
    content: [{ type: "text", text: "Synthetic native failure" }],
  });
  assert.deepEqual(messages[3]?.nativeSource, { path: databasePath, table: "steps", rowid: 3, step: 3 });
  const generic = read.records.filter(record => record.type === "antigravity_event");
  assert.deepEqual(generic.map(record => record.reason), [
    "unmapped-tool-result", "tool-step-without-matching-planner-call", "unknown-step-format", "malformed-step-payload", "system-step",
  ]);
  assert.equal(generic[0]?.text, "Partial output");

  const jsonl = await exportAntigravitySession(root, id);
  assert.deepEqual(jsonl.trimEnd().split("\n").map(line => JSON.parse(line)), [read.header, ...read.records]);
  assert.deepEqual((await readdir(directory)).sort(), names);
  const after = await Promise.all(names.map(name => readFile(join(directory, name))));
  assert.deepEqual(after, before);
});

test("Antigravity search chunks stay generic if the native trajectory is unavailable", sqliteOptions, async t => {
  const root = await temporaryDirectory(t);
  await mkdir(join(root, "conversations"));
  const summaryPath = join(root, "conversation_summaries.db");
  const db = new sqlite!.DatabaseSync(summaryPath);
  const fts = `create virtual table conversations_fts using fts5(
    conversation_id unindexed, chunk_index unindexed, chunk_first_step unindexed, chunk_last_step unindexed,
    last_modified_time unindexed, step_count unindexed, last_step_created_at unindexed, archived unindexed,
    user_step_byte_offsets unindexed, agent_step_byte_offsets unindexed, title, workspace, project, user_body, agent_body
  )`;
  let sql: string;
  if (db.prepare("pragma module_list").all().some(row => row.name === "fts5")) {
    db.exec(fts);
    sql = "insert into conversations_fts (conversation_id, chunk_index, chunk_first_step, chunk_last_step, user_body, agent_body) values (?,?,?,?,?,?)";
  } else {
    db.exec(`create table conversations_fts_content (id integer primary key, ${Array.from({ length: 15 }, (_, i) => `c${i}`).join(", ")});
      pragma writable_schema=ON`);
    db.prepare("insert into sqlite_schema values ('table','conversations_fts','conversations_fts',0,?)").run(fts);
    sql = "insert into conversations_fts_content (c0, c1, c2, c3, c13, c14) values (?,?,?,?,?,?)";
  }
  const insert = db.prepare(sql);
  insert.run(id, 0, 0, 0, "", "");
  insert.run(id, 1, 1, 3, "Synthetic prompt fragment", "Synthetic response fragment");
  db.close();
  await writeFile(join(root, "conversations", `${id}.db`), "unsupported database format");

  const inventory = await enumerateAntigravitySessions(root);
  assert.deepEqual(inventory.sessions.map(session => session.id), [id]);
  const read = await readAntigravitySession(root, id);
  assert.equal(read.coverage.kind, "search-index");
  assert.equal(read.coverage.trajectorySteps, null);
  assert.equal(read.coverage.userMessages, 0);
  assert.equal(read.coverage.assistantMessages, 0);
  assert.equal(read.coverage.toolCalls, 0);
  assert.equal(read.coverage.searchChunks, 1);
  assert.equal(read.coverage.issues.length, 1);
  assert.deepEqual(read.records, [{
    type: "antigravity_event", event: "sqlite_search_chunk", chunkIndex: 1, firstStep: 1, lastStep: 3,
    userBody: "Synthetic prompt fragment", agentBody: "Synthetic response fragment",
    nativeSource: { path: summaryPath, table: "conversations_fts", rowid: 2 },
  }]);
});

test("analysis discovers saved CLI and T3 profiles, with exact snapshot and native evidence references", sqliteOptions, async t => {
  const home = await temporaryDirectory(t);
  const cwd = join(home, "sample-project");
  const cli = join(home, ".gemini", "antigravity-cli");
  const acp = join(home, ".t3", "userdata", "providers", "antigravity", "synthetic profile", "antigravity-acp");
  const logs = (root: string, id: string) => join(root, "brain", id, ".system_generated", "logs");
  const workspace = JSON.stringify([`file://${cwd}`]);
  await Promise.all([cwd, join(cli, "conversations"), logs(cli, id), logs(acp, otherId)].map(path => mkdir(path, { recursive: true })));

  const databasePath = join(cli, "conversations", `${id}.db`);
  const db = new sqlite!.DatabaseSync(databasePath);
  t.after(() => db.close());
  db.exec(`pragma journal_mode = wal; ${stepsSchema}; create table trajectory_metadata_blob (id text primary key, data blob)`);
  db.prepare("insert into trajectory_metadata_blob values ('main',?)").run(Buffer.concat([timestamp(2), field(7, `file://${cwd}`)]));
  const insert = db.prepare("insert into steps values (?,?,?,?,?,?)");
  const tool = (callId: string) => Buffer.concat([field(1, callId), field(2, "read_file"), field(3, '{"Path":"sample.txt"}')]);
  insert.run(0, 14, 3, 0, 0, step(14, 3, integer(3, 4), field(19, field(2, "Synthetic prompt café"))));
  insert.run(1, 15, 3, 0, 0, step(15, 3, Buffer.alloc(0), field(20,
    field(1, "Synthetic answer"), field(7, tool("returned")), field(7, tool("missing")))));
  insert.run(2, 132, 3, 0, 0, step(132, 3, field(4, tool("returned")), field(140, field(2, field(1, "Synthetic result")))));
  const writePlanner = (output: number) => writeFile(join(logs(cli, id), "transcript_full.jsonl"), JSON.stringify({
    step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", source: "MODEL", content: "Synthetic answer",
    model: "synthetic-model", output_tokens: output,
    tool_calls: ["returned", "missing"].map(() => ({ name: "read_file", args: { Path: "sample.txt" } })),
  }) + "\n");
  await writePlanner(7);

  const summary = new sqlite!.DatabaseSync(join(acp, "conversation_summaries.db"));
  t.after(() => summary.close());
  summary.exec(summarySchema);
  const summarize = summary.prepare("insert into conversation_summaries values (?,?,?,?,?,?)");
  summarize.run(otherId, "ACP sample", 1, "2027-02-01 00:00:00+00:00", workspace, null);
  await writeFile(join(logs(acp, otherId), "transcript_full.jsonl"), JSON.stringify({
    step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content: "Synthetic ACP prompt",
  }) + "\n");

  const executable = resolve("bin/dvdst.mjs");
  const run = (...args: string[]) => spawnSync(process.execPath, [executable, ...args], {
    cwd, encoding: "utf8",
    env: { ...process.env, HOME: home, CODEX_HOME: join(home, ".codex"),
      DVDST_SOURCE: undefined, DVDST_SESSION_ROOT: undefined, PI_SESSION_FILE: undefined, DVDST_CACHE: "off" },
  });
  const runOk = (...args: string[]) => {
    const process = run(...args);
    assert.equal(process.status, 0, process.stderr);
    return process.stdout;
  };
  const rows = (...args: string[]) => runOk(...args).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const scope = ["--source", "antigravity", "--project", "sample-project"];
  const [cliRow, acpRow] = rows("overview", ...scope);
  assert.deepEqual([cliRow.session, acpRow.session], [id, otherId]);
  assert.equal(cliRow.coverage.transcriptSupplement.matchedAssistantSteps, 1);
  assert.equal(cliRow.calls, 2);
  assert.equal(acpRow.firstPrompt, "Synthetic ACP prompt");
  assert.equal(rows("overview", "latest", ...scope)[0].session, otherId);
  assert.deepEqual(rows("overview", ...scope, "--since", "2027-02-01").map(row => row.session), [otherId]);
  assert.equal(rows("overview", acpRow.path, "--since", "2027-02-01")[0].session, otherId);
  assert.equal(rows("overview", ...scope, "--last", "1")[0].session, otherId);
  assert.deepEqual(rows("overview", "--source", "all", "--project", "sample-project").map(row => row.session), [id, otherId]);
  assert.notEqual(run("overview", "latest").status, 0);

  const [returned, missing] = rows("calls", id.slice(0, -1), ...scope);
  assert.equal(returned.model, "synthetic-model");
  assert.deepEqual(returned.nativeSource, { path: databasePath, table: "steps", rowid: 1, step: 1 });
  assert.deepEqual(returned.resultNativeSource, { path: databasePath, table: "steps", rowid: 2, step: 2 });
  assert.equal(missing.resultLine, null);
  assert.equal(missing.isError, null);

  const [page] = rows("search", cliRow.path, "--query", "Synthetic result", "--in", "all", "--page");
  const hit = page.rows[0];
  assert.equal(page.complete, true);
  assert.equal(page.selectedSources, 1);
  assert.equal(hit.path, cliRow.path);
  assert.deepEqual(hit.sources[0].nativeSource, returned.resultNativeSource);
  assert.equal(hit.ref, returned.ref);
  const [detail] = rows("call", "--ref", hit.ref);
  assert.equal(detail.path, cliRow.path);
  assert.equal(detail.result.text, "Synthetic result");
  assert.equal(rows("call", id, "--seq", "1", ...scope)[0].call.ref, hit.ref);
  const exported = runOk("antigravity-import", "--session", id);
  assert.equal(detail.fingerprint, createHash("sha256").update(exported).digest("hex"));
  const { byteStart, byteEnd } = hit.sources[0];
  assert.equal(JSON.parse(Buffer.from(exported).subarray(byteStart, byteEnd).toString("utf8")).id, "step:2");
  const [result] = rows("message", "--ref", hit.messageRef, "--before", "0", "--after", "0");
  assert.equal(result.messages[0].resultCallRef, hit.ref);
  const [planner] = rows("message", "--ref", hit.ref, "--before", "0", "--after", "0");
  assert.equal(planner.messages[0].sources[0].supplementalNativeSource.stepIndex, 1);
  assert.equal(rows("message", id, "--seq", "2", ...scope)[0].anchorSeq, planner.anchorSeq);

  const [inspection] = rows("files", cliRow.path, "--contract", "exploration", "--page");
  assert.equal(inspection.complete, true);
  assert.equal(inspection.rows[0].segment, cliRow.path);
  assert.equal(inspection.rows[0].ref, hit.ref);

  // Changed bytes outside the selected view have no effect on its references.
  db.exec("create table unrelated (value text)");
  assert.equal(rows("call", "--ref", hit.ref)[0].fingerprint, detail.fingerprint);
  await writePlanner(8);
  assert.match(run("call", "--ref", hit.ref).stderr, /Stale call reference/);
  assert.match(run("message", "--ref", hit.messageRef).stderr, /Stale message reference/);
  const [fresh] = rows("calls", cliRow.path, "--limit", "1");
  db.exec("update steps set status = 7 where idx = 2");
  assert.match(run("call", "--ref", fresh.ref).stderr, /Stale call reference/);

  summarize.run(id, "Second profile with same ID", 0, "2027-01-01 00:00:00+00:00", workspace, null);
  const ambiguous = run("overview", id, ...scope);
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stderr, /matches 2 sessions/);
  assert.ok(ambiguous.stderr.includes(cliRow.path));
  assert.equal(rows("overview", cliRow.path)[0].calls, 2);

  const captureDir = join(cli, "dvdst");
  await mkdir(captureDir);
  const capture = join(captureDir, "capture.jsonl");
  await writeFile(capture, exported);
  assert.equal(rows("overview", capture, "--source", "pi")[0].path, capture);
  assert.deepEqual(rows("overview", ...scope, "--root", captureDir).map(row => row.path), [capture]);
});

test("native discovery and read errors are visible in paged queries", sqliteOptions, async t => {
  const home = await temporaryDirectory(t);
  const root = join(home, ".gemini", "antigravity-cli");
  await mkdir(join(root, "conversations"), { recursive: true });
  await mkdir(join(root, "cache"));
  const summary = new sqlite!.DatabaseSync(join(root, "conversation_summaries.db"));
  summary.exec(summarySchema);
  const insert = summary.prepare("insert into conversation_summaries values (?,?,?,?,?,?)");
  for (const session of [id, otherId]) insert.run(session, "Synthetic", 0, "2027-01-01 00:00:00+00:00", '["file:///synthetic"]', null);
  summary.close();
  const broken = join(root, "conversations", `${id}.db`);
  await writeFile(broken, "invalid SQLite");
  const cache = join(root, "cache", "conversation_metadata.json");
  await writeFile(cache, "invalid JSON");
  const run = () => spawnSync(process.execPath, [resolve("bin/dvdst.mjs"), "messages", "--project", "synthetic", "--source", "antigravity", "--page"], {
    encoding: "utf8", env: { ...process.env, HOME: home },
  });
  const partial = run();
  assert.equal(partial.status, 1);
  const firstPage = JSON.parse(partial.stdout);
  assert.equal(firstPage.complete, false);
  assert.equal(firstPage.selectedSources, 2);
  assert.deepEqual(firstPage.discoveryIssues.map((issue: { path: string }) => issue.path), [cache]);
  assert.ok(firstPage.failedSources.some((failure: { error: string }) => failure.error.includes(broken)));

  await rm(cache);
  const failedRead = run();
  assert.equal(failedRead.status, 1);
  const secondPage = JSON.parse(failedRead.stdout);
  assert.equal(secondPage.complete, false);
  assert.equal(secondPage.readSources, 1);
  assert.equal(secondPage.failedSources.length, 1);
  assert.equal(secondPage.discoveryIssues, undefined);
});

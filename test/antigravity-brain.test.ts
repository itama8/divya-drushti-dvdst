import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  antigravityBrainToJsonl, hasAntigravityBrain, loadAntigravityBrain,
  type AntigravityBrainInput,
} from "../src/sources/antigravity-brain.js";

const createdAt = "2026-01-01T00:00:00Z";

function step<T extends Record<string, unknown>>(index: number, type: string, fields: T) {
  return { step_index: index, type, created_at: createdAt, status: "DONE", source: "MODEL", ...fields };
}

const jsonl = (...rows: unknown[]) => Buffer.from(rows.map(row => JSON.stringify(row)).join("\n") + "\n");
const input = (file: string, ...rows: unknown[]): AntigravityBrainInput => ({ file, bytes: jsonl(...rows) });
// JSON output is the portable wire format, so parse it independently of the reader.
const output = (data: string) => data.trimEnd().split("\n").map(line => JSON.parse(line));

test("full standalone and chunks mirror native steps and preserve split UTF-8 locators", () => {
  const user = step(0, "USER_INPUT", {
    source: "USER_EXPLICIT", content: "Check café", media: [{ mime_type: "image/png", uri: "file:///synthetic.png" }],
  });
  const planner = step(1, "PLANNER_RESPONSE", {
    model: "synthetic-model", thinking: "Read first", input_tokens: 3,
    cache_read_tokens: 20, output_tokens: 2,
    tool_calls: [
      { name: "run_command", args: { CommandLine: "pwd", WaitMsBeforeAsync: 100 } },
      { name: "synthetic_other", args: { sample: ["x"] } },
    ],
  });
  const generic = step(2, "GENERIC", { status: "ERROR", content: "Unidentified output", error: "Synthetic error" });
  const system = step(3, "SYSTEM_MESSAGE", { source: "SYSTEM", content: "Synthetic runtime note" });
  const full = jsonl(user, planner, generic, system);
  const split = full.indexOf(Buffer.from("é")) + 1;
  const firstEnd = jsonl(user).length;

  const rows = output(antigravityBrainToJsonl([
    { file: "chunks/transcript_full/00000001.jsonl", bytes: full.subarray(split) },
    input("transcript.jsonl", { ...user, content: "Check ca", truncated_fields: ["content"] }, {
      ...planner, tool_calls: [
        { name: "run_command", args: { CommandLine: '"pwd"', WaitMsBeforeAsync: "100" } },
        { name: "synthetic_other", args: { sample: '["x"]' } },
      ],
    }, generic, system),
    { file: "transcript_full.jsonl", bytes: full },
    { file: "chunks/transcript_full/00000000.jsonl", bytes: full.subarray(0, split) },
  ], { id: "synthetic-session", cwd: "/synthetic", timestamp: createdAt }));

  assert.equal(rows.length, 5);
  assert.deepEqual(rows[0].coverage, {
    complete: true, nativeRows: 4, malformedRows: 0, unsupportedRows: 1, truncatedRows: 0,
    conflictingRows: 0, chunkGaps: 0, missingSteps: 0,
  });
  assert.equal(rows[0].type, "antigravity_session");
  assert.equal(rows[0].version, 1);
  assert.equal(rows[0].cwd, "/synthetic");
  assert.equal(rows[1].message.origin, "submitted");
  assert.equal(rows[1].message.content[0].text, "Check café");
  assert.deepEqual(rows[1].nativeSource.media, user.media);
  assert.deepEqual(rows[1].nativeSource.locators, [
    { file: "transcript_full.jsonl", line: 1, byteStart: 0, byteEnd: firstEnd },
    { file: "chunks/transcript_full/00000000.jsonl", line: 1, byteStart: 0, byteEnd: split },
    { file: "chunks/transcript_full/00000001.jsonl", line: 1, byteStart: 0, byteEnd: firstEnd - split },
  ]);
  assert.equal(rows[2].nativeSource.locators[1].line, 2);
  assert.deepEqual(rows[2].message.usage, { input: 3, output: 2, cacheRead: 20 });
  assert.equal(rows[2].message.model, "synthetic-model");
  assert.deepEqual(rows[2].message.content, [
    { type: "thinking", thinking: "Read first" },
    { type: "toolCall", id: "antigravity-brain:1:call:0", name: "run_command", arguments: planner.tool_calls[0]?.args },
    { type: "toolCall", id: "antigravity-brain:1:call:1", name: "synthetic_other", arguments: planner.tool_calls[1]?.args },
  ]);
  assert.equal(rows[3].type, "antigravity_event");
  assert.deepEqual(rows[3].native, generic);
  assert.equal(rows[4].message.role, "system");
  assert.equal(rows.some(row => row.message?.role === "toolResult"), false);
});

test("supplements overlapping windows, keeps conflicts as events and detects missing steps", () => {
  const first = step(0, "USER_INPUT", { content: "First" });
  const second = step(1, "PLANNER_RESPONSE", { content: "Full answer" });
  const third = step(2, "PLANNER_RESPONSE", {
    tool_calls: [{ name: "synthetic", args: { number: "5", bool: "true", literal: '"123"', cut: '"abc' } }],
    truncated_fields: ["tool_calls"],
  });
  const conflict = { ...second, content: "Other answer" };
  const rows = output(antigravityBrainToJsonl([
    input("transcript_full.jsonl", first, second),
    input("chunks/transcript_full/00000000.jsonl", first, conflict),
    input("transcript.jsonl", second, third, step(4, "FUTURE_STEP", { content: { opaque: 2 } })),
  ]));
  assert.equal(rows[0].id, undefined);
  assert.equal(rows[0].timestamp, undefined);
  assert.equal(rows[0].coverage.complete, false);
  assert.equal(rows[0].coverage.nativeRows, 4);
  assert.equal(rows[0].coverage.conflictingRows, 1);
  assert.equal(rows[0].coverage.truncatedRows, 1);
  assert.equal(rows[0].coverage.missingSteps, 1);
  assert.equal(rows[1].nativeSource.locators.length, 2);
  assert.equal(rows[2].message.content[0].text, "Full answer");
  assert.equal(rows[2].nativeSource.locators.length, 2);
  assert.deepEqual(rows[3].native, conflict);
  assert.equal(rows[3].reason, "conflicting-step");
  assert.deepEqual(rows[4].message.content[0].arguments, { number: 5, bool: true, literal: "123", cut: '"abc' });
  assert.deepEqual(rows[4].message.content[0].nativeArguments, third.tool_calls[0]?.args);
  assert.deepEqual(rows[4].nativeSource.truncatedFields, ["tool_calls"]);
  assert.deepEqual(rows[5].native.content, { opaque: 2 });
});

test("preserves legacy lines and malformed bytes, and refuses to stitch across a missing chunk", () => {
  const legacy = Buffer.from("legacy header\r\n");
  const manifest = { chunks: ["synthetic example"] };
  const beforeGap = Buffer.concat([legacy, Buffer.from("\r\n"), jsonl(manifest), Buffer.from('{"unfinished":')]);
  const afterGap = Buffer.concat([Buffer.from("true}\n"), Buffer.from([0xff, 0x0a]), jsonl(step(0, "USER_INPUT", { content: "Recovered" }))]);
  const rows = output(antigravityBrainToJsonl([
    { file: "chunks/transcript_full/00000000.jsonl", bytes: beforeGap },
    { file: "chunks/transcript_full/00000002.jsonl", bytes: afterGap },
  ]));
  assert.equal(rows[0].coverage.complete, false);
  assert.equal(rows[0].coverage.chunkGaps, 1);
  assert.equal(rows[0].coverage.malformedRows, 4);
  assert.equal(rows[1].message.content[0].text, "Recovered");
  const header = rows.find(row => row.rawBase64 === legacy.toString("base64"));
  assert.deepEqual(header.nativeSource.locators, [
    { file: "chunks/transcript_full/00000000.jsonl", line: 1, byteStart: 0, byteEnd: legacy.length },
  ]);
  assert.deepEqual(rows.find(row => row.reason === "unindexed-record").native, manifest);
  assert.ok(rows.some(row => row.rawBase64 === Buffer.from([0xff, 0x0a]).toString("base64")));
});

test("directory discovery distinguishes absent data from malformed or empty files", async t => {
  const dir = await mkdtemp(join(tmpdir(), "dvdst-antigravity-brain-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await hasAntigravityBrain(join(dir, "absent")), false);
  await writeFile(join(dir, "unrelated.jsonl"), "{}\n");
  assert.equal(await hasAntigravityBrain(dir), false);
  await assert.rejects(loadAntigravityBrain(dir), /No Antigravity generated transcripts/);

  const chunks = join(dir, "chunks", "transcript_full");
  await mkdir(chunks, { recursive: true });
  await writeFile(join(chunks, "00000000.jsonl"), "broken");
  assert.equal(await hasAntigravityBrain(dir), true);
  let rows = output(await loadAntigravityBrain(dir, { id: "synthetic" }));
  assert.equal(rows[0].coverage.complete, false);
  assert.equal(rows[0].coverage.malformedRows, 1);
  assert.equal(rows[0].id, "synthetic");

  await writeFile(join(chunks, "00000000.jsonl"), "\n");
  rows = output(await loadAntigravityBrain(dir));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].coverage.complete, false);
  assert.equal(rows[0].coverage.nativeRows, 0);
});

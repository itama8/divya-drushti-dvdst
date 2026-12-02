import assert from "node:assert/strict";
import test from "node:test";
import { convertAntigravityRecords, convertAntigravityStream } from "../src/sources/antigravity-stream.js";

function decode(jsonl: string) {
  const [header, ...records] = jsonl.trimEnd().split("\n").map(line => JSON.parse(line));
  return { header, records, messages: records.filter(record => record.type === "message") };
}

const init = { event: "init", conversation_id: "test-conversation", init: { cwd: "/workspace", model: "synthetic-model", tools: ["read_file"] } };
const step = (step_index: number, step_type: string, data: object = {}) => ({
  event: "step_update",
  step_update: { conversation_id: init.conversation_id, step_index, step_type, state: "DONE", ...data },
});
const final = (response: string) => ({
  event: "result",
  result: { conversation_id: init.conversation_id, status: "SUCCESS", response, usage: { input_tokens: 999 } },
});

test("print-mode JSONL keeps prompt boundaries, incremental text, and recorded usage", () => {
  const user = { event: "user", message: { content: [{ type: "text", text: "First question" }] } };
  const capture = [
    user,
    init,
    step(0, "user_input"),
    step(1, "agent_response", { state: "ACTIVE", text_delta: "First" }),
    step(1, "agent_response", { text_delta: " answer", usage: { input_tokens: 33, output_tokens: 4, cache_read_tokens: 29, thinking_tokens: 2 } }),
    step(2, "checkpoint", { usage: { input_tokens: 9 } }),
    final("First answer"),
    step(3, "user_input"),
    final("Second answer"),
  ];
  const jsonl = "\uFEFF\r\n" + capture.map(record => JSON.stringify(record)).join("\r\n") + "\r\n";
  const { header, records, messages } = decode(convertAntigravityStream(jsonl, { nativeSource: "/synthetic/trace.jsonl" }));
  assert.deepEqual(header, {
    type: "antigravity_session", version: 1, id: init.conversation_id, cwd: "/workspace",
    capture: "stream-json", coverage: { scope: "recorded capture", recordedPrompts: 1, unobservedPromptSteps: 1 },
    nativeSource: "/synthetic/trace.jsonl",
  });
  assert.equal(records.filter(record => record.type === "antigravity_event").length, capture.length);
  assert.equal(messages.length, 3);
  assert.equal(messages[0].inputLine, 2);
  assert.equal(messages[0].message.origin, "submitted");
  assert.equal(messages[0].message.content[0].text, "First question");
  assert.deepEqual(messages[1].inputSources, [{ inputLine: 5 }, { inputLine: 6 }]);
  assert.deepEqual(messages[1].message, {
    role: "assistant", model: "synthetic-model", content: [{ type: "text", text: "First answer" }],
    usage: { input: 33, output: 4, cacheRead: 29, reasoning: 2 },
  });
  assert.deepEqual(messages[2].message.content, [{ type: "text", text: "Second answer" }]);
  assert.equal(messages[2].message.usage, undefined);
});

test("print-mode tool continuations count once, preserve raw input, and distinguish missing and failed results", () => {
  const probe = [
    init,
    step(4, "tool", { state: "ACTIVE", tool_name: "read_file", tool_info: { name: "read_file", parameters: { Path: "input.txt" } } }),
    step(4, "tool", { state: "ACTIVE", tool_name: "read_file" }),
    step(4, "tool", { tool_name: "read_file", tool_info: { output: "synthetic output" }, duration_seconds: 0.04 }),
    step(4, "tool", { tool_name: "read_file", tool_info: { output: "synthetic output" } }),
    step(5, "tool", { tool_info: { name: "read_file", parameters: { Path: "missing.txt" }, error: { type: "IO", message: "missing" } } }),
    step(6, "tool", { state: "ACTIVE", tool_name: "run_command" }),
    step(7, "tool", { tool_name: "run_command" }),
    step(8, "tool", { subagent_info: { subagents: [{ conversation_id: "child" }] } }),
    { event: "future", data: { value: 1 } },
  ];
  const { messages, records } = decode(convertAntigravityRecords(probe));
  const calls = messages.filter(record => record.message.role === "assistant");
  assert.deepEqual(calls.map(record => record.message.content[0].id), ["step:4", "step:5", "step:6", "step:7"]);
  assert.deepEqual(calls[0].message.content[0].arguments, { Path: "input.txt" });
  assert.deepEqual(calls[0].message.content[0].argumentsSource, { inputIndex: 1 });
  const results = messages.filter(record => record.message.role === "toolResult");
  assert.equal(results.length, 2);
  assert.equal(results[0].message.isError, undefined);
  assert.equal(results[0].message.content[0].text, "synthetic output");
  assert.equal(results[0].message.details.durationSeconds, 0.04);
  assert.equal(results[1].message.isError, true);
  assert.equal(results[1].message.content[0].text, "missing");
  assert.deepEqual(records.at(-1).raw, probe.at(-1));
});

const rpc = (method: string, params: object, id?: string | number) => ({ jsonrpc: "2.0", method, params, id });
const update = (sessionUpdate: string, data: object, sessionId = "test-acp") => rpc("session/update", {
  sessionId, update: { sessionUpdate, ...data },
});
const response = (id: number, result: object) => ({ jsonrpc: "2.0", id, result });
const block = (text: string) => ({ type: "text", text });

test("ACP JSON captures setup, replay, submitted prompts, model and linked tool updates", () => {
  const records = [
    rpc("session/new", { cwd: "/project", mcpServers: [] }, 1),
    response(1, { sessionId: "test-acp", models: { currentModelId: "synthetic-v1" } }),
    update("user_message_chunk", { content: block("Replayed history") }),
    rpc("session/prompt", { sessionId: "test-acp", prompt: [block("Submitted"), { type: "image", data: "eA==" }] }, 2),
    update("agent_thought_chunk", { content: block("Think") }),
    update("agent_message_chunk", { content: block("Before ") }),
    update("agent_message_chunk", { content: block("tool") }),
    update("tool_call", { toolCallId: "one", title: "Read file", status: "pending" }),
    update("tool_call_update", { toolCallId: "one", name: "read_file", rawInput: { path: "a.txt" }, status: "in_progress", rawOutput: "interim" }),
    update("tool_call_update", { toolCallId: "one", status: "completed", content: [{ type: "content", content: block("done") }] }),
    update("tool_call_update", { toolCallId: "one", rawOutput: { a: true } }),
    update("agent_message_chunk", { content: block("Finished") }),
    update("usage_update", { used: 420, size: 1000, cost: { amount: 0.013, currency: "USD" } }),
    response(2, { stopReason: "end_turn" }),
    update("config_option_update", { configOptions: [{ category: "model", currentValue: "synthetic-v2" }] }),
    update("agent_message_chunk", { content: block("Another response") }),
  ];
  const result = decode(convertAntigravityStream(JSON.stringify(records, null, 2)));
  assert.equal(result.header.id, "test-acp");
  assert.equal(result.header.cwd, "/project");
  assert.equal(result.header.coverage.recordedPrompts, 1);
  assert.equal(result.messages.length, 7);
  const [replay, inbound, first, call, tool, last, another] = result.messages;
  assert.equal(replay.message.origin, undefined);
  assert.equal(inbound.message.origin, "submitted");
  assert.deepEqual(first.inputSources, [{ inputIndex: 4 }, { inputIndex: 5 }, { inputIndex: 6 }]);
  assert.deepEqual(first.message, {
    role: "assistant", model: "synthetic-v1", content: [{ type: "thinking", thinking: "Think" }, block("Before tool")],
  });
  assert.equal(call.inputIndex, 7);
  assert.deepEqual(call.message.content[0], {
    type: "toolCall", id: "one", name: "read_file", nameSource: { inputIndex: 8 },
    arguments: { path: "a.txt" }, argumentsSource: { inputIndex: 8 },
  });
  assert.equal(tool.inputIndex, 9);
  assert.equal(tool.message.isError, false);
  assert.deepEqual(tool.message.content, [block("done")]);
  assert.deepEqual(tool.message.details.rawOutputSource, { inputIndex: 10 });
  assert.equal(last.message.usage, undefined);
  assert.equal(another.message.model, "synthetic-v2");
  assert.ok(result.records.some(record => record.type === "antigravity_event" && record.raw.params?.update?.used === 420));
});

test("ACP orphan tool updates stay generic and interrupted calls lack results", () => {
  const source = [
    update("tool_call_update", { toolCallId: "orphan", status: "completed", rawOutput: "unknown origin" }),
    update("tool_call", { toolCallId: "failed", title: "Run test", rawInput: ["test"] }),
    update("tool_call_update", { toolCallId: "failed", status: "failed", rawOutput: { error: "failure" } }),
    update("tool_call", { toolCallId: "unfinished", title: "Do something" }),
    update("tool_call_update", { toolCallId: "unfinished", status: "in_progress", content: [{ type: "content", content: block("partial") }] }),
    rpc("session/cancel", { sessionId: "test-acp" }),
  ];
  const { messages } = decode(convertAntigravityRecords(source));
  assert.deepEqual(messages.map(record => record.message.role), ["assistant", "toolResult", "assistant"]);
  assert.deepEqual(messages[0].message.content[0].arguments, { rawInput: ["test"] });
  assert.equal(messages[0].message.content[0].name, "unknown");
  assert.equal(messages[1].message.isError, true);
  assert.deepEqual(messages[1].message.content, [block('{"error":"failure"}')]);
});

test("multi-session selection rejects ambiguity and keeps other sessions out", () => {
  const input = [
    rpc("session/new", { cwd: "/project-a" }, 1),
    response(1, { sessionId: "a" }),
    rpc("session/new", { cwd: "/project-b" }, 2),
    response(2, { sessionId: "b" }),
    update("agent_message_chunk", { content: block("A") }, "a"),
    update("agent_message_chunk", { content: block("B") }, "b"),
  ];
  assert.throws(() => convertAntigravityRecords(input), /multiple sessions/);
  assert.throws(() => convertAntigravityRecords(input, { sessionId: "c" }), /not found/);
  const capture = decode(convertAntigravityRecords(input, { sessionId: "b" }));
  assert.equal(capture.header.cwd, "/project-b");
  assert.deepEqual(capture.messages[0].message.content, [block("B")]);
  assert.equal(capture.records.length, 4);
});

test("unknown and malformed captures fail with a diagnostic; explicit ID can identify a standalone input", () => {
  assert.throws(() => convertAntigravityStream(" \n"), /empty/);
  assert.throws(() => convertAntigravityStream("{}\n\n{"), /input line 3/);
  assert.throws(() => convertAntigravityStream("{}"), /Unknown Antigravity capture format/);
  const user = { event: "user", message: { content: "Prompt" } };
  assert.throws(() => convertAntigravityRecords(user), /no session ID/);
  const { header, messages } = decode(convertAntigravityRecords(user, { sessionId: "standalone" }));
  assert.equal(header.id, "standalone");
  assert.equal(header.cwd, undefined);
  assert.equal(header.timestamp, undefined);
  assert.deepEqual(messages[0].message.content, [block("Prompt")]);
});

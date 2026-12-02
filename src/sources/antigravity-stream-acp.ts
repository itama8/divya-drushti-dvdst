import {
  nonempty, object, observation, observedMessage, protocolText, textBlock, toolArguments,
  type Capture, type CaptureMessage, type InputLocator, type InputRecord, type JsonObject,
} from "./antigravity-stream-records.js";

const setupMethods = new Set(["session/new", "session/load", "session/resume"]);
type RequestId = string | number;

export interface AcpRecord extends InputRecord {
  method?: string | undefined;
  params: JsonObject;
  result: JsonObject;
  sessionId?: string | undefined;
  request?: AcpRecord;
}

function requestId(value: unknown): RequestId | undefined {
  if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) return value;
  return undefined;
}

/** Pair replies to recorded requests without relying on the shape of an orphan response. */
export function indexAcpRecords(inputs: InputRecord[]): AcpRecord[] {
  const pending = new Map<RequestId, AcpRecord | null>();
  return inputs.map(input => {
    const envelope = object(input.raw);
    const record: AcpRecord = { ...input, params: {}, result: {} };
    if (envelope.jsonrpc !== "2.0") return record;

    const id = requestId(envelope.id);
    record.method = nonempty(envelope.method);
    record.params = object(envelope.params);
    record.result = object(envelope.result);
    if (record.method !== undefined) {
      record.sessionId = nonempty(record.params.sessionId);
      // Bare captures can reuse a request ID across peers. Avoid pairing ambiguous replies.
      if (id !== undefined) pending.set(id, pending.has(id) ? null : record);
    } else if (id !== undefined && ("result" in envelope || "error" in envelope)) {
      const request = pending.get(id);
      if (request === null) return record;
      pending.delete(id);
      if (!request) {
        record.sessionId = nonempty(record.result.sessionId);
        return record;
      }
      record.request = request;
      if (request.method !== undefined && setupMethods.has(request.method) && "result" in envelope) {
        request.sessionId ??= nonempty(record.result.sessionId);
      }
      record.sessionId = request.sessionId;
    }
    return record;
  });
}

function configuredModel(data: JsonObject): string | undefined {
  if (Array.isArray(data.configOptions)) {
    for (const option of data.configOptions) {
      const config = object(option);
      if (config.category === "model") {
        const model = nonempty(config.currentValue);
        if (model !== undefined) return model;
      }
    }
  }
  return nonempty(object(data.models).currentModelId);
}

interface ToolCall {
  call: JsonObject;
  status?: string;
  output?: unknown;
  outputSource?: InputLocator;
  content?: unknown[];
  contentSource?: InputLocator;
  result?: CaptureMessage;
}

function toolResultText(tool: ToolCall): string[] {
  const text = tool.content?.flatMap(block => {
    const wrapper = object(block);
    const value = wrapper.type === "content" ? protocolText(wrapper.content) : undefined;
    return value === undefined ? [] : [value];
  });
  if (text?.length) return text;
  if (tool.output === undefined) return [];
  return [typeof tool.output === "string" ? tool.output : JSON.stringify(tool.output)];
}

export function convertAcpStream(inputs: AcpRecord[]): Capture {
  const capture: Capture = { records: [], recordedPrompts: 0 };
  const tools = new Map<string, ToolCall>();
  let model: string | undefined;
  let chunk: { role: string; output: CaptureMessage; blocks: { type: string; parts: string[] }[]; sources: InputLocator[] } | undefined;

  function flushChunk() {
    if (!chunk) return;
    chunk.output.message.content = chunk.blocks.map(block => {
      const text = block.parts.join("");
      return block.type === "thinking" ? { type: "thinking", thinking: text } : textBlock(text);
    });
    chunk.output.inputSources = chunk.sources;
    chunk = undefined;
  }

  for (const input of inputs) {
    capture.records.push(observation(input));
    if (input.method !== undefined && setupMethods.has(input.method)) {
      capture.cwd ??= nonempty(input.params.cwd);
      flushChunk();
      continue;
    }
    if (input.method === undefined && "result" in object(input.raw)) {
      const requestMethod = input.request?.method;
      const modelResponse = requestMethod === "session/set_config_option"
        || (requestMethod !== undefined && setupMethods.has(requestMethod))
        || nonempty(input.result.sessionId) !== undefined;
      const responseModel = modelResponse ? configuredModel(input.result) : undefined;
      const requestedModel = input.request && requestMethod === "session/set_model"
        ? nonempty(input.request.params.modelId)
        : undefined;
      model = responseModel ?? requestedModel ?? model;
      if (requestMethod === "session/prompt") flushChunk();
      continue;
    }
    if (input.method === "session/prompt" && input.sessionId !== undefined) {
      flushChunk();
      const prompt = input.params.prompt;
      if (!Array.isArray(prompt)) continue;
      capture.recordedPrompts++;
      const content = prompt.flatMap(block => {
        const text = protocolText(block);
        return text === undefined ? [] : [textBlock(text)];
      });
      if (content.length > 0) {
        capture.records.push(observedMessage(input, { role: "user", origin: "submitted", content }));
      }
      continue;
    }
    if (input.method !== "session/update" || input.sessionId === undefined) continue;
    const update = object(input.params.update);
    const kind = update.sessionUpdate;
    if (kind === "config_option_update" || kind === "current_model_update") {
      flushChunk();
      model = (kind === "config_option_update" ? configuredModel(update) : nonempty(update.currentModelId)) ?? model;
      continue;
    }

    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk" || kind === "user_message_chunk") {
      const role = kind === "user_message_chunk" ? "user" : "assistant";
      const type = kind === "agent_thought_chunk" ? "thinking" : "text";
      if (chunk?.role !== role) flushChunk();
      const text = protocolText(update.content);
      if (text === undefined) continue;
      if (!chunk) {
        // Agent-side user chunks can be replayed history; they carry no submitted-prompt marker.
        const output = observedMessage(input, role === "assistant" ? { role, model } : { role });
        chunk = { role, output, blocks: [], sources: [] };
        capture.records.push(output);
      }
      chunk.sources.push(input.at);
      let block = chunk.blocks.at(-1);
      if (block?.type !== type) {
        block = { type, parts: [] };
        chunk.blocks.push(block);
      }
      block.parts.push(text);
      continue;
    }

    if (kind !== "tool_call" && kind !== "tool_call_update") continue;
    const id = nonempty(update.toolCallId);
    if (id === undefined) continue;
    let tool = tools.get(id);
    if (!tool && kind === "tool_call") {
      flushChunk();
      const call = { type: "toolCall", id, name: nonempty(update.name) ?? "unknown" };
      tool = { call };
      tools.set(id, tool);
      capture.records.push(observedMessage(input, { role: "assistant", model, content: [call] }));
    }
    if (tool === undefined) continue;
    const name = nonempty(update.name);
    if (name !== undefined) {
      tool.call.name = name;
      tool.call.nameSource = input.at;
    }
    const args = toolArguments(update.rawInput);
    if (args !== undefined) {
      tool.call.arguments = args;
      tool.call.argumentsSource = input.at;
    }
    if (update.rawOutput != null) {
      tool.output = update.rawOutput;
      tool.outputSource = input.at;
    }
    if (Array.isArray(update.content)) {
      tool.content = update.content;
      tool.contentSource = input.at;
    }
    if (typeof update.status === "string") tool.status = update.status;
    if (tool.status !== "completed" && tool.status !== "failed") continue;

    if (tool.result === undefined) {
      flushChunk();
      tool.result = observedMessage(input, {});
      capture.records.push(tool.result);
    }
    tool.result.message = {
      role: "toolResult", toolCallId: id, toolName: tool.call.name,
      isError: tool.status === "failed", content: toolResultText(tool).map(textBlock),
      details: { status: tool.status, rawOutputSource: tool.outputSource, contentSource: tool.contentSource },
    };
  }

  flushChunk();
  return capture;
}

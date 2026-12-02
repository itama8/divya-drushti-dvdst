import {
  nonempty, object, observation, observedMessage, protocolText, textBlock, toolArguments,
  type Capture, type CaptureMessage, type InputLocator, type InputRecord, type JsonObject,
} from "./antigravity-stream-records.js";

const payloads = new Set(["init", "step_update", "result"]);

export function cliSessionId(input: InputRecord): string | undefined {
  const record = object(input.raw);
  const event = nonempty(record.event);
  const payload = event !== undefined && payloads.has(event) ? object(record[event]) : {};
  const top = nonempty(record.conversation_id);
  const nested = nonempty(payload.conversation_id);
  if (top && nested && top !== nested) throw new Error("Antigravity stream record has conflicting conversation IDs.");
  return nested ?? top;
}

function promptContent(value: unknown): JsonObject[] | undefined {
  if (typeof value === "string") return [textBlock(value)];
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const texts = value.map(protocolText);
  return texts.every((text): text is string => text !== undefined) ? texts.map(textBlock) : undefined;
}

function stepUsage(value: unknown): JsonObject | undefined {
  const raw = object(value);
  const counts = [
    ["input", "input_tokens"], ["output", "output_tokens"], ["reasoning", "thinking_tokens"],
    ["cacheRead", "cache_read_tokens"], ["totalTokens", "total_tokens"],
  ] as const;
  const usage: JsonObject = {};
  for (const [name, key] of counts) {
    const count = raw[key];
    if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) usage[name] = count;
  }
  return Object.keys(usage).length > 0 ? usage : undefined;
}

interface ToolStep {
  name: string;
  call: JsonObject;
  terminal: boolean;
}

interface ResponseStep {
  output: CaptureMessage;
  text: string[];
  sources: InputLocator[];
}

export function convertCliStream(inputs: InputRecord[]): Capture {
  const capture: Capture & { unobservedPromptSteps: number } = { records: [], recordedPrompts: 0, unobservedPromptSteps: 0 };
  const tools = new Map<number, ToolStep>();
  const responses = new Map<number, ResponseStep>();
  const promptSteps = new Set<number>();
  let model: string | undefined;
  let pendingPromptRecords = 0;
  let hasStepText = false;

  for (const input of inputs) {
    const record = object(input.raw);
    const rawEvent = observation(input);
    capture.records.push(rawEvent);

    if (record.event === "init") {
      const init = object(record.init);
      capture.cwd ??= nonempty(init.cwd);
      model = nonempty(init.model);
      continue;
    }

    if (record.event === "user") {
      const message = object(record.message);
      const content = promptContent(message.content);
      if (content !== undefined) {
        capture.records.push(observedMessage(input, { role: "user", origin: "submitted", content }));
        capture.recordedPrompts++;
        pendingPromptRecords++;
      }
      continue;
    }

    if (record.event === "result") {
      const result = object(record.result);
      // The final response normally echoes the streamed text, while usage is cumulative.
      if (!hasStepText && nonempty(result.response) !== undefined) {
        capture.records.push(observedMessage(input, {
          role: "assistant", model, content: [textBlock(result.response as string)],
          ...(typeof result.finished_reason === "string" ? { stopReason: result.finished_reason } : {}),
        }));
      }
      hasStepText = false;
      pendingPromptRecords = 0;
      continue;
    }

    if (record.event !== "step_update") continue;
    const step = object(record.step_update);
    const stepIndex = step.step_index;
    if (typeof stepIndex !== "number" || !Number.isSafeInteger(stepIndex) || stepIndex < 0) continue;
    rawEvent.stepIndex = stepIndex;
    if (step.state !== "ACTIVE" && step.state !== "DONE") continue;

    if (step.step_type === "user_input" && !promptSteps.has(stepIndex)) {
      promptSteps.add(stepIndex);
      hasStepText = false;
      if (pendingPromptRecords > 0) pendingPromptRecords--;
      else capture.unobservedPromptSteps++;
    }

    if (step.step_type === "agent_response") {
      const delta = typeof step.text_delta === "string" ? step.text_delta : "";
      const usage = stepUsage(step.usage);
      let response = responses.get(stepIndex);
      if (response === undefined && (delta.length > 0 || usage !== undefined)) {
        const output = observedMessage(input, { role: "assistant", model, content: [] }, { stepIndex });
        response = { output, text: [], sources: [] };
        responses.set(stepIndex, response);
        capture.records.push(output);
      }
      if (response === undefined) continue;
      response.sources.push(input.at);
      if (delta.length > 0) {
        response.text.push(delta);
        hasStepText = true;
      }
      if (usage !== undefined) response.output.message.usage = usage;
      continue;
    }

    if (step.step_type !== "tool") continue;
    const info = object(step.tool_info);
    const name = nonempty(step.tool_name) ?? nonempty(info.name);
    const callId = `step:${stepIndex}`;
    let tool = tools.get(stepIndex);
    if (tool === undefined && name !== undefined) {
      const call = { type: "toolCall", id: callId, name };
      tool = { name, call, terminal: false };
      tools.set(stepIndex, tool);
      capture.records.push(observedMessage(input, { role: "assistant", model, content: [call] }, { stepIndex }));
    }
    if (tool === undefined || tool.terminal) continue;
    const args = toolArguments(info.parameters);
    if (args !== undefined) {
      tool.call.arguments = args;
      tool.call.argumentsSource = input.at;
    }
    if (step.state !== "DONE") continue;
    tool.terminal = true;
    const error = object(info.error);
    const failure = nonempty(error.message) ?? nonempty(error.type);
    if (typeof info.output !== "string" && failure === undefined) continue;
    const content = [info.output, failure].filter((value): value is string => typeof value === "string").map(textBlock);
    capture.records.push(observedMessage(input, {
      role: "toolResult", toolCallId: callId, toolName: tool.name, content,
      ...(failure === undefined ? {} : { isError: true }),
      details: { state: step.state, durationSeconds: step.duration_seconds, error: info.error },
    }, { stepIndex }));
  }

  for (const response of responses.values()) {
    if (response.text.length > 0) response.output.message.content = [textBlock(response.text.join(""))];
    response.output.inputSources = response.sources;
  }
  return capture;
}

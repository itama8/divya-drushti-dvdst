import { isObject } from "../pi/read-jsonl.js";

export { isObject };

export type JsonObject = Record<string, unknown>;
export type InputLocator = { inputLine: number } | { inputIndex: number };
export type InputRecord = { raw: unknown; at: InputLocator };

export interface CaptureRecord extends JsonObject {
  type: "message" | "antigravity_event";
}

export interface CaptureMessage extends CaptureRecord {
  type: "message";
  message: JsonObject;
}

export interface Capture {
  cwd?: string | undefined;
  records: CaptureRecord[];
  recordedPrompts: number;
  unobservedPromptSteps?: number;
}

export function object(value: unknown): JsonObject {
  return isObject(value) ? value : {};
}

export function nonempty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

export function textBlock(text: string): JsonObject {
  return { type: "text", text };
}

export function protocolText(value: unknown): string | undefined {
  const block = object(value);
  return block.type === "text" && typeof block.text === "string" ? block.text : undefined;
}

export function observedMessage(input: InputRecord, message: JsonObject, extra: JsonObject = {}): CaptureMessage {
  return { type: "message", ...input.at, ...extra, message };
}

export function observation(input: InputRecord, extra: JsonObject = {}): CaptureRecord {
  return { type: "antigravity_event", ...input.at, ...extra, raw: input.raw };
}

export function toolArguments(value: unknown): JsonObject | undefined {
  if (value == null) return undefined;
  return isObject(value) ? value : { rawInput: value };
}

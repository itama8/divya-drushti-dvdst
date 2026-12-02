import { isDeepStrictEqual } from "node:util";
import { isObject } from "../pi/read-jsonl.js";
import {
  antigravityBrainFiles, brainLines, brainWindows, readAntigravityBrainFiles,
  type AntigravityBrainInput, type BrainLine,
} from "./antigravity-brain-files.js";

export type { AntigravityBrainInput } from "./antigravity-brain-files.js";

export interface AntigravityBrainMetadata {
  id?: string;
  cwd?: string;
  timestamp?: string;
  workspacePaths?: string[];
  logsDir?: string;
}

type JsonObject = Record<string, unknown>;

interface Candidate extends BrainLine {
  priority: number;
}

interface NativeStep extends Candidate {
  value: JsonObject & { step_index: number; type: string };
}

function isStep(row: Candidate): row is NativeStep {
  const step = row.value;
  return isObject(step) && typeof step.type === "string"
    && typeof step.step_index === "number" && Number.isSafeInteger(step.step_index) && step.step_index >= 0;
}

function truncation(step: JsonObject): string[] {
  return Array.isArray(step.truncated_fields)
    ? step.truncated_fields.filter((field): field is string => typeof field === "string") : [];
}

/** Compact transcripts JSON-encode each argument value individually. */
function compactArgs(args: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(args).map(([key, value]) => {
    if (typeof value === "string") {
      try { return [key, JSON.parse(value) as unknown]; } catch { /* a truncated or opaque value */ }
    }
    return [key, value];
  }));
}

function compactTool(call: unknown): unknown {
  return isObject(call) && isObject(call.args) ? { ...call, args: compactArgs(call.args) } : call;
}

/** Same-step full and compact copies may differ in their rendering or marked truncation. */
function sameProjection(full: JsonObject, compact: JsonObject): boolean {
  const truncated = new Set(truncation(compact));
  // Preserve a different call list even if the compact arguments were cut.
  if (truncated.has("tool_calls") && Array.isArray(full.tool_calls) && Array.isArray(compact.tool_calls)) {
    const names = (calls: unknown[]) => calls.map(call => isObject(call) ? call.name : undefined);
    if (!isDeepStrictEqual(names(full.tool_calls), names(compact.tool_calls))) return false;
  }
  const comparable = (key: string) => key !== "truncated_fields" &&
    !(truncated.has(key) && ["content", "thinking", "tool_calls"].includes(key));
  return [...new Set([...Object.keys(full), ...Object.keys(compact)])].filter(comparable).every(key => {
    const value = compact[key];
    return isDeepStrictEqual(full[key], value) ||
      (key === "tool_calls" && Array.isArray(value) && isDeepStrictEqual(full[key], value.map(compactTool)));
  });
}

function replicas(a: NativeStep, b: NativeStep): boolean {
  if (isDeepStrictEqual(a.value, b.value)) return true;
  // Retain conflicts if the native identity is absent or disagrees. Two
  // versions of the same transcript variant must agree exactly.
  return a.priority < 2 && b.priority >= 2 && typeof a.value.created_at === "string" &&
    a.value.type === b.value.type && a.value.source === b.value.source &&
    a.value.created_at === b.value.created_at && sameProjection(a.value, b.value);
}

function nativeMetadata(row: Candidate): JsonObject {
  const value = isObject(row.value) ? row.value : {};
  return {
    locators: row.locators,
    stepIndex: value.step_index,
    type: value.type,
    source: value.source,
    status: value.status,
    media: value.media,
    error: value.error,
    truncatedFields: value.truncated_fields,
  };
}

function event(row: Candidate, reason: string): JsonObject {
  return {
    type: "antigravity_event",
    reason,
    timestamp: isObject(row.value) && typeof row.value.created_at === "string" ? row.value.created_at : undefined,
    nativeSource: nativeMetadata(row),
    ...(row.invalid ? { rawBase64: row.value } : { native: row.value }),
  };
}

function message(row: NativeStep): JsonObject | undefined {
  const value = row.value;
  const role = value.type === "USER_INPUT" ? "user" : value.type === "PLANNER_RESPONSE" ? "assistant"
    : value.type === "SYSTEM_MESSAGE" ? "system" : undefined;
  if (!role) return undefined;

  const id = `antigravity-brain:${value.step_index}`;
  const content: JsonObject[] = [];
  const nativeSource = nativeMetadata(row);
  if (typeof value.content === "string") content.push({ type: "text", text: value.content });
  else if (value.content !== undefined) nativeSource.content = value.content;
  const canonical: JsonObject = { role, content };

  if (role === "user" && value.source === "USER_EXPLICIT") canonical.origin = "submitted";
  if (role === "assistant") {
    if (typeof value.thinking === "string") content.push({ type: "thinking", thinking: value.thinking });
    if (typeof value.model === "string") canonical.model = value.model;
    const usage = Object.fromEntries([
      ["input", value.input_tokens], ["output", value.output_tokens], ["cacheRead", value.cache_read_tokens],
    ].filter(([, count]) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0));
    if (Object.keys(usage).length > 0) canonical.usage = usage;

    const unmappedToolCalls: unknown[] = [];
    if (Array.isArray(value.tool_calls)) {
      for (const [index, call] of value.tool_calls.entries()) {
        if (!isObject(call) || typeof call.name !== "string" || !call.name || !isObject(call.args)) {
          unmappedToolCalls.push({ index, value: call });
          continue;
        }
        const { name, args, ...nativeFields } = call;
        const decoded = row.priority >= 2 ? compactArgs(args) : args;
        content.push({
          type: "toolCall", id: `${id}:call:${index}`, name, arguments: decoded,
          ...(!isDeepStrictEqual(decoded, args) ? { nativeArguments: args } : {}),
          ...(Object.keys(nativeFields).length > 0 ? { nativeFields } : {}),
        });
      }
    } else if (value.tool_calls !== undefined) {
      unmappedToolCalls.push(value.tool_calls);
    }
    if (unmappedToolCalls.length > 0) nativeSource.unmappedToolCalls = unmappedToolCalls;
  }

  if (content.length === 0 && role !== "assistant" && value.media === undefined) return undefined;
  return {
    type: "message", id, timestamp: typeof value.created_at === "string" ? value.created_at : undefined,
    message: canonical, nativeSource,
  };
}

/**
 * Convert one native logs directory to portable Antigravity JSONL. Prefer the
 * full stream and supplement missing steps from the other physical copies.
 * Generic native steps lack a call ID, so they never close a tool call.
 */
export function antigravityBrainToJsonl(
  inputs: readonly AntigravityBrainInput[], metadata: AntigravityBrainMetadata = {},
): string {
  if (inputs.length === 0) throw new Error("No Antigravity generated transcripts found");
  const { windows, chunkGaps } = brainWindows(inputs);
  const steps = new Map<number, [NativeStep, ...NativeStep[]]>();
  const detached = new Map<string, Candidate>();
  const occurrencesByPriority = new Map<number, Map<string, number>>();
  for (const { inputs: window, priority } of windows) {
    const occurrences = occurrencesByPriority.get(priority) ?? new Map<string, number>();
    occurrencesByPriority.set(priority, occurrences);
    for (const line of brainLines(window)) {
      const row: Candidate = { ...line, priority };
      if (isStep(row)) {
        const index = row.value.step_index;
        const copies = steps.get(index);
        if (!copies) {
          steps.set(index, [row]);
          continue;
        }
        const same = copies.find(copy => replicas(copy, row));
        if (same) {
          // Cite only physical copies with the same representation as the
          // chosen row, including the spans of any split line.
          if (isDeepStrictEqual(same.value, row.value)) same.locators.push(...row.locators);
        } else {
          copies.push(row);
        }
      } else {
        // Header and malformed lines have no step identity. Match copies by
        // exact value and occurrence number within each physical window.
        const key = JSON.stringify([row.invalid === true, row.value]);
        const occurrence = (occurrences.get(key) ?? 0) + 1;
        occurrences.set(key, occurrence);
        const unique = `${occurrence}:${key}`;
        const previous = detached.get(unique);
        if (previous) previous.locators.push(...row.locators);
        else detached.set(unique, row);
      }
    }
  }

  const rows: JsonObject[] = [];
  let malformedRows = 0;
  let unsupportedRows = 0;
  let truncatedRows = 0;
  let conflictingRows = 0;
  let missingSteps = 0;
  let nextStep = 0;
  for (const [index, [primary, ...alternatives]] of [...steps].sort(([a], [b]) => a - b)) {
    missingSteps += index - nextStep;
    nextStep = index + 1;
    const canonical = message(primary);
    if (!canonical) unsupportedRows += 1;
    if (truncation(primary.value).length > 0) truncatedRows += 1;
    rows.push(canonical ?? event(primary, "unsupported-step"));
    for (const alternative of alternatives) rows.push(event(alternative, "conflicting-step"));
    conflictingRows += alternatives.length;
  }
  for (const row of detached.values()) {
    if (row.invalid) malformedRows += 1;
    else unsupportedRows += 1;
    rows.push(event(row, row.invalid ? "invalid-jsonl-line" : "unindexed-record"));
  }

  const header = {
    type: "antigravity_session", version: 1,
    id: metadata.id, cwd: metadata.cwd, timestamp: metadata.timestamp, workspacePaths: metadata.workspacePaths,
    capture: "native-brain",
    coverage: {
      complete: steps.size > 0 && malformedRows + conflictingRows + chunkGaps + missingSteps + truncatedRows === 0,
      nativeRows: steps.size, malformedRows, unsupportedRows, truncatedRows, conflictingRows, chunkGaps, missingSteps,
    },
    nativeSource: { format: "generated-jsonl", logsDir: metadata.logsDir, files: inputs.map(input => input.file).sort() },
  };
  return [header, ...rows].map(row => JSON.stringify(row)).join("\n") + "\n";
}

export async function hasAntigravityBrain(logsDir: string): Promise<boolean> {
  return (await antigravityBrainFiles(logsDir)).length > 0;
}

export async function loadAntigravityBrain(
  logsDir: string, metadata?: AntigravityBrainMetadata,
): Promise<string> {
  return antigravityBrainToJsonl(await readAntigravityBrainFiles(logsDir), { ...metadata, logsDir });
}

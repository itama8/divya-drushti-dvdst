import { isDeepStrictEqual } from "node:util";
import { isObject } from "../pi/read-jsonl.js";
import type { AntigravityNativeRead } from "./antigravity-native.js";

type JsonObject = Record<string, unknown>;

function contentEvidence(message: JsonObject): unknown[][] {
  const blocks = Array.isArray(message.content) ? message.content.filter(isObject) : [];
  return [
    blocks.filter(block => block.type === "text").map(block => block.text),
    blocks.filter(block => block.type === "thinking").map(block => block.thinking),
    blocks.filter(block => block.type === "toolCall").map(block => [block.name, block.arguments]),
  ];
}

function verifiedAssistantMatch(left: JsonObject, right: JsonObject): boolean {
  const evidence = contentEvidence(right);
  const comparable = contentEvidence(left).flatMap((blocks, index) => {
    const other = evidence[index]!;
    return blocks.length > 0 && other.length > 0 ? [isDeepStrictEqual(blocks, other)] : [];
  });
  return comparable.length > 0 && comparable.every(Boolean);
}

/**
 * Fill SQLite's missing model and token fields from the same saved planner step.
 * Both the step identity and its shared content must match. Keep one trajectory,
 * so replayed requests and results never inflate the query counts.
 */
export function serializeAntigravitySaved(native: AntigravityNativeRead, transcript?: string): string {
  let records = native.records;
  const header: JsonObject = { ...native.header, workspacePaths: native.session.workspacePaths };
  if (transcript !== undefined) {
    const [supplement, ...rows] = transcript.trimEnd().split("\n").map(line => JSON.parse(line) as JsonObject);
    if (supplement?.id !== native.header.id) throw new Error("Antigravity transcript and SQLite session IDs differ.");
    const byStep = new Map<number, { message: JsonObject; locator: JsonObject }>();
    for (const { message, nativeSource } of rows) {
      if (!isObject(message) || message.role !== "assistant" || !isObject(nativeSource) || typeof nativeSource.stepIndex !== "number") continue;
      byStep.set(nativeSource.stepIndex, { message, locator: nativeSource });
    }
    let matchedAssistantSteps = 0;
    records = records.map(record => {
      if (!("step" in record.nativeSource) || typeof record.nativeSource.step !== "number" ||
        !isObject(record.message) || record.message.role !== "assistant") return record;
      const match = byStep.get(record.nativeSource.step);
      if (!match || !verifiedAssistantMatch(record.message, match.message)) return record;
      const model = typeof match.message.model === "string" ? match.message.model : undefined;
      const usage = isObject(match.message.usage) ? match.message.usage : undefined;
      if (model === undefined && usage === undefined) return record;
      matchedAssistantSteps += 1;
      return {
        ...record,
        supplementalNativeSource: match.locator,
        message: {
          ...record.message,
          model: record.message.model ?? model,
          usage: record.message.usage ?? usage,
        },
      };
    });
    header.coverage = {
      ...native.coverage,
      transcriptSupplement: { matchedAssistantSteps, coverage: supplement.coverage },
    };
    header.nativeSource = { ...native.header.nativeSource, generatedTranscript: supplement.nativeSource };
  }
  return [header, ...records].map(record => JSON.stringify(record)).join("\n") + "\n";
}

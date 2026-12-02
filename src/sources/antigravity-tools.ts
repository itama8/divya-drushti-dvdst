import { isObject, type SourceRecord } from "../pi/read-jsonl.js";

const aliases = new Map([
  ["run_command", "bash"],
  ["read_file", "read"],
  ["edit_file", "edit"],
  ["write_file", "write"],
  ["search_web", "web_search"],
]);

function canonicalArguments(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const path = typeof args.Path === "string" ? { path: args.Path } : {};
  switch (tool) {
    case "run_command":
      return typeof args.CommandLine === "string" ? { ...args, command: args.CommandLine } : args;
    case "read_file": {
      const start = args.StartLine;
      const end = args.EndLine;
      return {
        ...args,
        ...path,
        ...(typeof start === "number" && Number.isInteger(start) && start >= 1 ? { offset: start } : {}),
        ...(typeof start === "number" && Number.isInteger(start) && start >= 1 &&
          typeof end === "number" && Number.isInteger(end) && end >= start ? { limit: end - start + 1 } : {}),
      };
    }
    case "edit_file":
      return {
        ...args,
        ...path,
        ...(typeof args.Target === "string" && typeof args.Replacement === "string"
          ? { edits: [{ oldText: args.Target, newText: args.Replacement }] } : {}),
      };
    case "write_file":
      return { ...args, ...path, ...(typeof args.Content === "string" ? { content: args.Content } : {}) };
    default:
      return args;
  }
}

export function normalizeAntigravityToolRecord(record: SourceRecord): SourceRecord {
  const entry = record.value;
  if (!isObject(entry) || entry.type !== "message" || !isObject(entry.message)) return record;
  const message = entry.message;
  if (message.role === "assistant" && Array.isArray(message.content)) {
    const content = message.content.map((block: unknown) => {
      if (!isObject(block) || block.type !== "toolCall" || typeof block.name !== "string") return block;
      const name = aliases.get(block.name);
      if (name === undefined) return block;
      return {
        ...block,
        name,
        nativeToolName: block.name,
        ...(isObject(block.arguments) ? { arguments: canonicalArguments(block.name, block.arguments) } : {}),
      };
    });
    return { ...record, value: { ...entry, message: { ...message, content } } };
  }
  if (message.role === "toolResult" && typeof message.toolName === "string") {
    const toolName = aliases.get(message.toolName);
    if (toolName !== undefined) return { ...record, value: { ...entry, message: { ...message, toolName, nativeToolName: message.toolName } } };
  }
  return record;
}

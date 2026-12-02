import { convertAcpStream, indexAcpRecords } from "./antigravity-stream-acp.js";
import { cliSessionId, convertCliStream } from "./antigravity-stream-cli.js";
import { nonempty, object, type InputRecord } from "./antigravity-stream-records.js";

export interface AntigravityStreamOptions {
  format?: "stream-json" | "acp";
  sessionId?: string;
  nativeSource?: string;
}

function parsedRecords(input: unknown): InputRecord[] {
  return (Array.isArray(input) ? input : [input]).map((raw, inputIndex) => ({ raw, at: { inputIndex } }));
}

function readRecords(text: string): InputRecord[] {
  const input = text.replace(/^\uFEFF/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return input.split("\n").flatMap((line, index) => {
      if (line.trim() === "") return [];
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        throw new Error(`Invalid JSON in Antigravity capture at input line ${index + 1}.`);
      }
      return [{ raw, at: { inputLine: index + 1 } }];
    });
  }
  if (Array.isArray(parsed)) return parsedRecords(parsed);
  const firstContent = input.search(/\S/);
  return [{ raw: parsed, at: { inputLine: input.slice(0, firstContent).split("\n").length } }];
}

function detectFormat(inputs: InputRecord[]): AntigravityStreamOptions["format"] {
  const acp = inputs.some(input => object(input.raw).jsonrpc === "2.0");
  const cli = inputs.some(input => {
    const record = object(input.raw);
    return ["init", "step_update", "result", "user"].some(event => record.event === event);
  });
  if (acp && cli) throw new Error("Antigravity capture contains both ACP and stream-json records. Specify a format.");
  if (acp) return "acp";
  if (cli) return "stream-json";
  return undefined;
}

function convert(inputs: InputRecord[], options: AntigravityStreamOptions): string {
  if (inputs.length === 0) throw new Error("Antigravity capture is empty.");
  const format = options.format ?? detectFormat(inputs);
  if (format === undefined) throw new Error("Unknown Antigravity capture format. Specify acp or stream-json.");
  const acp = format === "acp" ? indexAcpRecords(inputs) : undefined;
  const ids = acp ? acp.map(input => input.sessionId) : inputs.map(cliSessionId);
  const observedIds = new Set(ids.filter((id): id is string => id !== undefined));
  const requestedId = nonempty(options.sessionId);
  if (observedIds.size > 1 && requestedId === undefined) {
    throw new Error("Antigravity capture contains multiple sessions. Specify a session ID.");
  }
  if (requestedId !== undefined && observedIds.size > 0 && !observedIds.has(requestedId)) {
    throw new Error("Requested session ID was not found in the Antigravity capture.");
  }
  const id = requestedId ?? observedIds.values().next().value;
  if (id === undefined) throw new Error("Antigravity capture records no session ID. Specify a session ID.");

  const singleSession = observedIds.size <= 1;
  const selected = (index: number) => ids[index] === id || (singleSession && ids[index] === undefined);
  const capture = acp ? convertAcpStream(acp.filter((_, index) => selected(index)))
    : convertCliStream(inputs.filter((_, index) => selected(index)));
  const header = {
    type: "antigravity_session",
    version: 1,
    id,
    cwd: capture.cwd,
    capture: format,
    coverage: {
      scope: "recorded capture",
      recordedPrompts: capture.recordedPrompts,
      unobservedPromptSteps: capture.unobservedPromptSteps,
    },
    nativeSource: options.nativeSource,
  };
  return [header, ...capture.records].map(record => JSON.stringify(record)).join("\n") + "\n";
}

/** Convert recorded Antigravity print-mode stream-json or ACP v1 JSON / JSONL. */
export function convertAntigravityStream(text: string, options: AntigravityStreamOptions = {}): string {
  return convert(readRecords(text), options);
}

/** Convert a parsed record or ordered array of records. Input indices are zero-based. */
export function convertAntigravityRecords(input: unknown, options: AntigravityStreamOptions = {}): string {
  return convert(parsedRecords(input), options);
}

import { basename, relative } from "node:path";
import { segmentLocation } from "../sources/antigravity-locator.js";
import { parseBashEffects } from "../pi/bash-effects.js";
import { TOOL_FAMILY_DESCRIPTION, toolFamily } from "./tool-family.js";
import { classifyCommand, type CommandClassRule } from "../pi/classify-commands.js";
import { isObject, type SourceRecord } from "../pi/read-jsonl.js";
import { sessionIdFromFilename } from "../pi/sessions.js";
import { encodeCallReference } from "./call-reference.js";
import { antigravityCaptureMetadata, toolResultError } from "../sources/read-session.js";

export const ROWS_SCHEMA_VERSION = 1;

export type StreamName = "overview" | "turns" | "calls" | "context";

export interface FieldSpec {
  name: string;
  type: string;
  description: string;
  optional?: true;
}

export interface StreamSpec {
  description: string;
  fields: FieldSpec[];
}

function field(name: string, type: string, description: string): FieldSpec {
  return { name, type, description };
}

const SESSION_FIELD = field("session", "string", "Session id from the session header. Present on every row, so rows from many sessions can share one file.");

/**
 * The row contract. `dvdst schema` prints it and the tests check every emitted
 * key against it, so a field cannot appear or change without this table.
 */
export const STREAMS: Record<StreamName, StreamSpec> = {
  overview: {
    description: "One row per session: size, time, tokens, cost, and tool totals.",
    fields: [
      SESSION_FIELD,
      field("source", "string", "Session source: pi, claude, codex, or antigravity."),
      field("path", "string", "Session file path or saved Antigravity locator."),
      field("cwd", "string|null", "Working directory recorded in the session header."),
      field("startedAt", "string|null", "Timestamp of the session header."),
      field("endedAt", "string|null", "Timestamp of the last entry."),
      field("wallMs", "number|null", "endedAt minus startedAt. Includes time the session sat idle."),
      field("lines", "number", "Entries in the session file."),
      field("models", "string[]", "Distinct models that produced an assistant message, in first-use order."),
      field("firstPrompt", "string|null", "First 200 characters of the first user message, with whitespace collapsed. Null for Antigravity captures without an observed prompt."),
      field("userTurns", "number", "User messages."),
      field("turns", "number", "Canonical assistant messages. Codex rows represent response items, not guaranteed provider requests."),
      field("calls", "number", "Tool calls."),
      field("errorCalls", "number", "Tool calls whose result reported an error."),
      field("truncatedCalls", "number", "Tool calls whose result the agent cut at its output limit."),
      field("rereadCalls", "number", "Tool calls that read a whole file, or one slice of it, that the session had already read and not changed since."),
      field("rereadBytes", "number", "Result bytes of those calls."),
      field("maxFailureRun", "number", "Longest run of consecutive failed tool calls."),
      field("inlineScriptCalls", "number", "Bash calls that ran a script typed into the command, such as node -e or a python heredoc."),
      field("tools", "object", "Tool call count by tool name."),
      field("families", "object", "Tool call count by cross-agent family (calls.family): shell, poll, read, edit, write, search, web, other."),
      field("callsBeforeFirstMutation", "number|null", "Tool calls before the first edit, write, or apply_patch call. Bash mutations do not count. Null when no such call is recorded."),
      field("inputTokens", "number|null", "Sum of uncached input tokens over all turns. Null for Antigravity captures."),
      field("outputTokens", "number|null", "Sum of output tokens over all turns. Null for Antigravity captures."),
      field("cacheReadTokens", "number|null", "Sum of cache-read tokens over all turns. Null for Antigravity captures."),
      field("cacheWriteTokens", "number|null", "Sum of cache-write tokens over all turns. Null for Antigravity captures."),
      field("peakContextTokens", "number|null", "Largest input plus cache-read plus cache-write of any one turn. Null for Antigravity captures."),
      field("cost", "number|null", "Recorded cost, never priced by dvdst. Pi: sum of the per-request cost Pi recorded (costBasis requests). Claude Code: the session total from its last cost-state entry, Claude Code's own USD estimate (costBasis session); older transcripts without one, or an estimate flagged with unknown-model pricing, give null. Codex records no cost: null. Null means unknown, not zero; bases differ, so compare across agents only when both are non-null and say which basis each uses."),
      field("costBasis", "string|null", "requests (summed per-request cost), session (agent-recorded session total), or null when cost is unknown."),
      field("resultBytes", "number", "Sum of tool result text bytes."),
      field("systemPromptBytes", "number|null", "Bytes of the first system prompt across its sections. Missing prompt data is null for Antigravity and zero for older adapters."),
      field("compactions", "number", "Compaction entries."),
      { name: "capture", type: "any", description: "Producer metadata from an Antigravity capture header, when supplied.", optional: true },
      { name: "coverage", type: "any", description: "Evidence coverage and caveats reported by an Antigravity capture producer, when supplied.", optional: true },
      { name: "nativeSource", type: "any", description: "Native input location reported by an Antigravity capture producer, when supplied.", optional: true },
      { name: "workspacePaths", type: "string[]", description: "Recorded local workspace paths, when the Antigravity producer supplies them.", optional: true },
    ],
  },
  turns: {
    description: "One row per canonical assistant message: model, tokens, cost, and timing. Codex uses recorded response items.",
    fields: [
      SESSION_FIELD,
      field("turn", "number", "1-based index of the assistant message in the session. calls.turn joins to it."),
      field("line", "number", "Line of the assistant message in the file or reconstructed Antigravity snapshot."),
      field("userTurn", "number", "Count of user messages so far. All turns that answer one prompt share it."),
      field("startedAt", "string|null", "When the agent started the request. Null for Claude Code and Codex, which do not record it."),
      field("endedAt", "string|null", "When the finished message was appended. For Claude Code, when its last block arrived."),
      field("generationMs", "number|null", "endedAt minus startedAt."),
      { name: "stepTimestamp", type: "string", description: "Recorded Antigravity saved planner step creation time, when known.", optional: true },
      field("model", "string|null", "Model id."),
      field("provider", "string|null", "Provider id."),
      field("stopReason", "string|null", "Why the model stopped, for example toolUse or stop."),
      field("thinkingLevel", "string|null", "Thinking level of the request."),
      field("inputTokens", "number|null", "Uncached input tokens. Missing Antigravity usage is null."),
      field("outputTokens", "number|null", "Output tokens. Missing Antigravity usage is null."),
      field("cacheReadTokens", "number|null", "Input tokens read from cache. Missing Antigravity usage is null."),
      field("cacheWriteTokens", "number|null", "Input tokens written to cache. Missing Antigravity usage is null."),
      field("reasoningTokens", "number|null", "Reported reasoning tokens. Missing Antigravity usage is null."),
      field("contextTokens", "number|null", "Input plus cache-read plus cache-write tokens. Antigravity reports this field only when explicitly captured."),
      field("cost", "number|null", "Cost recorded for the request. Null when the source records none: Claude Code and Codex never record per-request cost (see overview.cost for Claude Code's session total)."),
      field("textBytes", "number", "Bytes of visible text in the message."),
      field("thinkingBytes", "number", "Bytes of thinking text in the message."),
      field("calls", "number", "Tool calls in the message."),
      field("tools", "string[]", "Tool names in call order."),
    ],
  },
  calls: {
    description: "One row per tool call, joined to its result: what ran, how long, how much came back, and whether it failed.",
    fields: [
      SESSION_FIELD,
      field("seq", "number", "1-based index of the call in the session."),
      field("turn", "number", "turns.turn of the assistant message that made the call."),
      field("userTurn", "number", "Count of user messages so far."),
      field("line", "number", "Line of the assistant message in the file or reconstructed Antigravity snapshot."),
      { name: "nativeSource", type: "any", description: "Native Antigravity locator of the requesting step, for direct reads.", optional: true },
      { name: "resultNativeSource", type: "any", description: "Native Antigravity locator of the matched result, for direct reads.", optional: true },
      field("resultLine", "number|null", "Line of the tool result. Null when the session has no result for the call."),
      field("callId", "string", "Tool call id. Joins to toolCallId in the store streams."),
      field("ref", "string|null", "Exact call reference for dvdst call --ref. Pins the segment and snapshot. Refresh if the snapshot changes. Null for rows derived without a fingerprint."),
      field("tool", "string", "Tool name. The core tools are bash, read, edit, and write for every source; other tools keep the name their agent gives them."),
      field("family", "string", TOOL_FAMILY_DESCRIPTION),
      field("model", "string|null", "Model that made the call."),
      field("path", "string|null", "The path argument. Relative to the session cwd when inside it."),
      field("command", "string|null", "The command argument of a bash call, in full."),
      field("verbs", "string[]", "Programs a bash call runs, in first-use order, read from the command text. Git and package-manager verbs keep their subcommand: git diff, npm run build. Empty for other tools."),
      field("classes", "string[]", "Command classes, for example test or build, from the built-in rules and the project's .dvdst/config.json."),
      field("reads", "string[]", "Files the call read. For bash, inferred from the command text: cat, sed -n, rg, and similar. Relative to the session cwd when inside it."),
      field("mutates", "string[]", "Files the call changed. For bash, inferred from the command text: sed -i, redirections, rm, and similar."),
      field("opaque", "string[]", "Reasons a bash call may change files its text does not name, for example an inline script."),
      field("rereads", "string[]", "Files in reads that the session had already read the same way and not changed since: the read tool with the same offset and limit, or a whole-file bash read such as cat."),
      field("commandAttempt", "number|null", "For bash, how many times the session has run this exact command text, counting this call. Null for other tools."),
      field("failureRun", "number", "Consecutive failed tool calls ending at this one. 0 when this call did not fail."),
      field("argBytes", "number", "Bytes of the serialized arguments."),
      field("startedAt", "string|null", "When the call was recorded: for Pi, when the assistant message was appended; for Claude Code, when the call's own block arrived."),
      field("endedAt", "string|null", "Timestamp of the tool result."),
      field("durationMs", "number|null", "endedAt minus startedAt. For Pi calls made in one message it is an upper bound, because they share startedAt."),
      field("isError", "boolean|null", "Whether the result reported an error. Null without a result or a known outcome."),
      field("exitCode", "number|null", "Exit code a failed bash result names. Null when the result names none."),
      field("resultBytes", "number|null", "Bytes of result text."),
      field("resultLines", "number|null", "Lines of result text."),
      field("truncated", "boolean|null", "Whether the agent cut the result at its output limit."),
      field("args", "object", "Full arguments. Only with --full."),
      field("resultText", "string", "Full result text. Only with --full."),
    ],
  },
  context: {
    description: "One row per system prompt section: what the session started with and how large each part was.",
    fields: [
      SESSION_FIELD,
      field("line", "number", "Line of the system message in the session file."),
      field("section", "string", "Section name, for example rules, skills, or project_context."),
      field("bytes", "number", "Bytes of the section."),
      field("text", "string", "Section text. Only with --full."),
    ],
  },
};

export type Row = Record<string, unknown>;

export interface SessionRows {
  overview: Row;
  turns: Row[];
  calls: Row[];
  context: Row[];
}

// Pi ends a cut result with a line range; Claude Code replaces it with a pointer to a saved file.
const TRUNCATION_MARKER = /\[Showing lines \d+-\d+ of \d+[^\]]*\]\s*$|^<persisted-output>/;
// Pi ends a failed bash result with the exit code; Claude Code starts with it.
const EXIT_CODE = /Command exited with code (\d+)\s*$|^Exit code (\d+)\b/;
const MUTATING_TOOLS = new Set(["edit", "write"]);
const WHOLE_FILE_READS = new Set(["cat", "nl", "bat", "less", "more"]);

function bytes(text: string): number {
  return Buffer.byteLength(text);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numberOrZero(value: unknown): number {
  return numberOrNull(value) ?? 0;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Pi writes entry timestamps as ISO strings and message timestamps as epoch milliseconds. */
function isoTimestamp(value: unknown): string | null {
  if (typeof value === "string") return Number.isNaN(Date.parse(value)) ? null : value;
    if (typeof value === "number" && Math.abs(value) <= 8.64e15) return new Date(value).toISOString();
  return null;
}

function elapsed(start: string | null, end: string | null): number | null {
  if (start === null || end === null) return null;
  return Date.parse(end) - Date.parse(start);
}

function blocks(content: unknown): Array<Record<string, unknown>> {
  return Array.isArray(content) ? content.filter(isObject) : [];
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  return blocks(content)
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n");
}

function relativeToCwd(path: string, cwd: string | null): string {
  if (cwd === null || !path.startsWith("/")) return path;
  const rel = relative(cwd, path);
  return rel.length === 0 || rel.startsWith("..") ? path : rel;
}

/**
 * Derives the analysis rows of one session from its parsed entries.
 *
 * The rows are a pure function of the session file. They carry the session id
 * and source lines, so a consumer can concatenate many sessions and still
 * trace any row back to the entry it came from.
 */
export function deriveRows(records: SourceRecord[], sourcePath: string, options: { full?: boolean; commandClasses?: CommandClassRule[]; fingerprint?: string } = {}): SessionRows {
  const full = options.full === true;
  const commandClasses = options.commandClasses ?? [];
  const segment = segmentLocation(sourcePath);
  let session = sessionIdFromFilename(basename(sourcePath)) ?? basename(sourcePath);
  let cwd: string | null = null;
  let source = "pi";
  let startedAt: string | null = null;
  let sessionCost: number | null | undefined;
  let endedAt: string | null = null;
  let firstPrompt: string | undefined;
  let userTurn = 0;
  let compactions = 0;
  let systemPromptBytes: number | undefined;
  let captureMetadata: Record<string, unknown> | undefined;

  const turns: Row[] = [];
  const calls: Row[] = [];
  const context: Row[] = [];
  const pending = new Map<string, Row>();
  /** Per call, the keys that identify what it read, for the re-read pass below. */
  const readKeys: Array<Array<{ path: string; key: string }>> = [];
  const models: string[] = [];

  for (const record of records) {
    const entry = record.value;
    if (!isObject(entry)) continue;
    const line = record.source.line;
    const entryTime = isoTimestamp(entry.timestamp);
    if (entry.type === "session") {
      if (typeof entry.id === "string") session = entry.id;
      cwd = stringOrNull(entry.cwd);
      if (typeof entry.source === "string") source = entry.source;
      if (source === "antigravity") captureMetadata = antigravityCaptureMetadata(entry);
      if (typeof entry.sessionCost === "number" || entry.sessionCost === null) sessionCost = entry.sessionCost;
      startedAt = entryTime;
      if (source !== "antigravity" && entryTime !== null) endedAt = entryTime;
      continue;
    }
    if (entryTime !== null) endedAt = entryTime;
    if (source === "antigravity" && entry.type !== "message") continue;
    if (entry.type === "compaction") compactions += 1;
    const message = entry.message;
    if (!isObject(message)) continue;
    const savedStep = captureMetadata?.capture === "native-brain" || captureMetadata?.capture === "antigravity-sqlite";

    if (message.role === "user") {
      userTurn += 1;
      firstPrompt ??= textOf(message.content).replace(/\s+/g, " ").trim().slice(0, 200);
      continue;
    }

    if (message.role === "system" && isObject(message.sections)) {
      let total = 0;
      for (const [section, value] of Object.entries(message.sections)) {
        const text = typeof value === "string" ? value : JSON.stringify(value);
        total += bytes(text);
        context.push({ session, line, section, bytes: bytes(text), ...(full ? { text } : {}) });
      }
      systemPromptBytes ??= total;
      continue;
    }

    if (message.role === "assistant") {
      const responseEnd = savedStep ? isoTimestamp(entry.nativeCompletedAt) : entryTime;
      const turn = turns.length + 1;
      const content = blocks(message.content);
      const usage = isObject(message.usage) ? message.usage : {};
      const cost = isObject(usage.cost) ? usage.cost : {};
      const model = stringOrNull(message.model);
      if (model !== null && !models.includes(model)) models.push(model);
      const toolCalls = content.filter((block) => block.type === "toolCall" && typeof block.id === "string" && typeof block.name === "string");
      const requestedAt = isoTimestamp(message.timestamp);
      const tokenCount = source === "antigravity" ? numberOrNull : numberOrZero;
      turns.push({
        session,
        turn,
        line,
        userTurn,
        startedAt: requestedAt,
        endedAt: responseEnd,
        generationMs: elapsed(requestedAt, responseEnd),
        ...(savedStep && entryTime !== null ? { stepTimestamp: entryTime } : {}),
        model,
        provider: stringOrNull(message.provider),
        stopReason: stringOrNull(message.stopReason),
        thinkingLevel: stringOrNull(message.thinkingLevel),
        inputTokens: tokenCount(usage.input),
        outputTokens: tokenCount(usage.output),
        cacheReadTokens: tokenCount(usage.cacheRead),
        cacheWriteTokens: tokenCount(usage.cacheWrite),
        reasoningTokens: tokenCount(usage.reasoning),
        contextTokens: source === "antigravity" ? numberOrNull(usage.contextTokens) : numberOrZero(usage.input) + numberOrZero(usage.cacheRead) + numberOrZero(usage.cacheWrite),
        cost: typeof cost.total === "number" ? cost.total : null,
        textBytes: bytes(textOf(content)),
        thinkingBytes: content.reduce((sum, block) => sum + (block.type === "thinking" && typeof block.thinking === "string" ? bytes(block.thinking) : 0), 0),
        calls: toolCalls.length,
        tools: toolCalls.map((block) => block.name as string),
      });

      for (const block of toolCalls) {
        const args = isObject(block.arguments) ? block.arguments : {};
        const command = block.name === "bash" ? stringOrNull(args.command) : null;
        const path = typeof args.path === "string" ? relativeToCwd(args.path, cwd) : null;
        const bash = command === null ? { effects: [], opaque: [], verbs: [] } : parseBashEffects(command);
        const bashPaths = (effect: "read" | "mutation"): string[] => [...new Set(bash.effects.filter((entry) => entry.effect === effect).map((entry) => relativeToCwd(entry.path, cwd)))];
        const call: Row = {
          session,
          seq: calls.length + 1,
          turn,
          userTurn,
          line,
          resultLine: null,
          ...(record.source.nativeSource === undefined ? {} : { nativeSource: record.source.nativeSource }),
          callId: block.id,
          ref: options.fingerprint === undefined ? null : encodeCallReference({ v: 1, path: segment, fingerprint: options.fingerprint, callId: block.id as string, line }),
          tool: block.name,
          family: toolFamily(block.name as string),
          model,
          path,
          command,
          verbs: bash.verbs,
          classes: command === null ? [] : classifyCommand(command, commandClasses),
          reads: command !== null ? bashPaths("read") : block.name === "read" && path !== null ? [path] : [],
          mutates: command !== null ? bashPaths("mutation") : MUTATING_TOOLS.has(block.name as string) && path !== null ? [path] : block.name === "apply_patch" && Array.isArray(args.paths) ? args.paths.filter((p): p is string => typeof p === "string").map(p => relativeToCwd(p, cwd)) : [],
          opaque: bash.opaque,
          rereads: [],
          commandAttempt: null,
          failureRun: 0,
          argBytes: bytes(JSON.stringify(args)),
          startedAt: isoTimestamp(block.timestamp) ?? entryTime,
          endedAt: null,
          durationMs: null,
          isError: null,
          exitCode: null,
          resultBytes: null,
          resultLines: null,
          truncated: null,
          ...(full ? { args } : {}),
        };
        calls.push(call);
        pending.set(block.id as string, call);
        if (block.name === "read" && path !== null) {
          readKeys.push([{ path, key: `read\u0000${path}\u0000${String(args.offset ?? "")}\u0000${String(args.limit ?? "")}` }]);
        } else {
          // A search or a line range shows a different part each time; only a whole-file read repeats itself.
          const whole = bash.effects.filter((entry) => entry.effect === "read" && WHOLE_FILE_READS.has(entry.via)).map((entry) => relativeToCwd(entry.path, cwd));
          readKeys.push([...new Set(whole)].map((wholePath) => ({ path: wholePath, key: `whole\u0000${wholePath}` })));
        }
      }
      continue;
    }

    if (typeof message.toolCallId === "string" && (source !== "antigravity" || message.role === "toolResult")) {
      const call = pending.get(message.toolCallId);
      if (call === undefined) continue;
      pending.delete(message.toolCallId);
      const text = textOf(message.content);
      const hasText = source !== "antigravity" || typeof message.content === "string"
        || blocks(message.content).some(block => block.type === "text" && typeof block.text === "string");
      const finishedAt = isoTimestamp(message.timestamp) ?? (savedStep ? isoTimestamp(entry.nativeCompletedAt) : entryTime);
      const exit = source === "antigravity" ? null : EXIT_CODE.exec(text);
      const details = isObject(message.details) ? message.details : {};
      const recordedDurationMs = source === "antigravity" && typeof details.durationSeconds === "number"
        ? numberOrNull(details.durationSeconds * 1000) : null;
      call.resultLine = line;
      if (record.source.nativeSource !== undefined) call.resultNativeSource = record.source.nativeSource;
      call.endedAt = finishedAt;
      call.durationMs = recordedDurationMs !== null && recordedDurationMs >= 0 ? recordedDurationMs
        : savedStep ? null : elapsed(call.startedAt as string | null, finishedAt);
      call.isError = toolResultError(message, source);
      call.exitCode = numberOrNull(details.exitCode) ?? (exit === null ? null : Number(exit[1] ?? exit[2]));
      call.resultBytes = hasText ? bytes(text) : null;
      call.resultLines = hasText ? text.length === 0 ? 0 : text.split("\n").length : null;
      call.truncated = source === "antigravity" ? typeof details.truncated === "boolean" ? details.truncated : null : TRUNCATION_MARKER.test(text);
      if (full && hasText) call.resultText = text;
    }
  }

  // Facts that depend on the calls before: repeated reads, repeated commands, and failure runs.
  const seenReads = new Map<string, Set<string>>();
  const commandCounts = new Map<string, number>();
  let failureRun = 0;
  for (const [index, call] of calls.entries()) {
    const rereads: string[] = [];
    for (const { path: readPath, key } of readKeys[index] ?? []) {
      if (source === "antigravity" && call.isError !== false) continue;
      const seen = seenReads.get(readPath) ?? new Set<string>();
      if (seen.has(key)) rereads.push(readPath);
      // A failed read showed nothing, so a later read of the file is not a repeat.
      else if (call.isError !== true) seen.add(key);
      seenReads.set(readPath, seen);
    }
    call.rereads = rereads;
    // After a change the file is new to the agent again.
    for (const changed of call.mutates as string[]) seenReads.delete(changed);
    if (typeof call.command === "string") {
      const attempt = (commandCounts.get(call.command) ?? 0) + 1;
      commandCounts.set(call.command, attempt);
      call.commandAttempt = attempt;
    }
    failureRun = call.isError === true ? failureRun + 1 : 0;
    call.failureRun = failureRun;
  }

  const tools: Record<string, number> = {};
  const families: Record<string, number> = {};
  for (const call of calls) {
    tools[call.tool as string] = (tools[call.tool as string] ?? 0) + 1;
    families[call.family as string] = (families[call.family as string] ?? 0) + 1;
  }
  const firstMutation = calls.findIndex((call) => MUTATING_TOOLS.has(call.tool as string) || call.tool === "apply_patch");
  const sum = (rows: Row[], key: string): number => rows.reduce((total, row) => total + numberOrZero(row[key]), 0);
  const requestCost = turns.some((row) => row.cost !== null);

  const overview: Row = {
    session,
    source,
    path: segment,
    cwd,
    startedAt,
    endedAt,
    wallMs: elapsed(startedAt, endedAt),
    lines: records.length,
    models,
    firstPrompt: firstPrompt ?? (source === "antigravity" ? null : ""),
    userTurns: userTurn,
    turns: turns.length,
    calls: calls.length,
    errorCalls: calls.filter((call) => call.isError === true).length,
    truncatedCalls: calls.filter((call) => call.truncated === true).length,
    rereadCalls: calls.filter((call) => (call.rereads as string[]).length > 0).length,
    rereadBytes: sum(calls.filter((call) => (call.rereads as string[]).length > 0), "resultBytes"),
    maxFailureRun: calls.reduce((longest, call) => Math.max(longest, call.failureRun as number), 0),
    inlineScriptCalls: calls.filter((call) => (call.classes as string[]).includes("inline-script")).length,
    tools: Object.fromEntries(Object.entries(tools).sort(([left], [right]) => left.localeCompare(right))),
    families: Object.fromEntries(Object.entries(families).sort(([left], [right]) => left.localeCompare(right))),
    callsBeforeFirstMutation: firstMutation < 0 ? null : firstMutation,
    inputTokens: source === "antigravity" ? null : sum(turns, "inputTokens"),
    outputTokens: source === "antigravity" ? null : sum(turns, "outputTokens"),
    cacheReadTokens: source === "antigravity" ? null : sum(turns, "cacheReadTokens"),
    cacheWriteTokens: source === "antigravity" ? null : sum(turns, "cacheWriteTokens"),
    peakContextTokens: source === "antigravity" ? null : turns.reduce((peak, row) => Math.max(peak, numberOrZero(row.contextTokens)), 0),
    cost: source !== "antigravity" && requestCost ? sum(turns, "cost") : sessionCost ?? null,
    costBasis: source !== "antigravity" && requestCost ? "requests" : typeof sessionCost === "number" ? "session" : null,
    resultBytes: sum(calls, "resultBytes"),
    systemPromptBytes: systemPromptBytes ?? (source === "antigravity" ? null : 0),
    compactions,
    ...captureMetadata,
  };

  // Rows created before the header was read would carry the filename id.
  for (const row of [...turns, ...calls, ...context]) row.session = session;
  return { overview, turns, calls, context };
}

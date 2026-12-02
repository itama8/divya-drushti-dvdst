import { isObject, parseJsonlSnapshot, readJsonlSnapshot, type SourceRecord } from "../pi/read-jsonl.js";
import { claudeToCanonical, isClaudeEntry } from "./claude.js";
import { codexToCanonical } from "./codex.js";
import { normalizeAntigravityToolRecord } from "./antigravity-tools.js";

import { parseAntigravityLocator } from "./antigravity-locator.js";
import { readAntigravitySaved } from "./antigravity-saved.js";

export const SESSION_SOURCES = ["pi", "claude", "codex", "antigravity"] as const;
export type SessionSource = typeof SESSION_SOURCES[number];

export interface AntigravityHeader extends Record<string, unknown> {
  type: "antigravity_session";
  version: 1;
  id: string;
  cwd?: string;
  timestamp?: string;
  workspacePaths?: string[];
}

export function antigravityCaptureMetadata(header: Record<string, unknown>): Record<string, unknown> {
  const { capture, coverage, nativeSource, workspacePaths } = header;
  return {
    ...(capture === undefined ? {} : { capture }),
    ...(coverage === undefined ? {} : { coverage }),
    ...(nativeSource === undefined ? {} : { nativeSource }),
    ...(workspacePaths === undefined ? {} : { workspacePaths }),
  };
}

export function isAntigravityHeader(value: unknown): value is Record<string, unknown> & { type: "antigravity_session" } {
  return isObject(value) && value.type === "antigravity_session";
}

export function validateAntigravityHeader(value: Record<string, unknown>, line: number): AntigravityHeader {
  const prefix = `Antigravity capture header on line ${line}`;
  if (value.version !== 1) throw new Error(`${prefix} must use version 1`);
  if (typeof value.id !== "string" || value.id.trim() === "") throw new Error(`${prefix} must have a session id`);
  if (value.cwd !== undefined && (typeof value.cwd !== "string" || value.cwd.trim() === "")) throw new Error(`${prefix} must have a nonempty cwd when supplied`);
  if (value.workspacePaths !== undefined && (!Array.isArray(value.workspacePaths) ||
    !value.workspacePaths.every(path => typeof path === "string" && path.trim() !== ""))) {
    throw new Error(`${prefix} must have an array of nonempty workspace paths when supplied`);
  }
  if (value.timestamp !== undefined && (typeof value.timestamp !== "string" || Number.isNaN(Date.parse(value.timestamp)))) throw new Error(`${prefix} must have a valid timestamp when supplied`);
  return value as AntigravityHeader;
}

/** Legacy adapters use a boolean default; Antigravity can observe a result without its outcome. */
export function toolResultError(message: Record<string, unknown>, source: string): boolean | null {
  if (source === "antigravity") {
    const exitCode = isObject(message.details) ? message.details.exitCode : undefined;
    if (typeof exitCode === "number" && Number.isFinite(exitCode) && exitCode !== 0) return true;
    if (typeof message.isError !== "boolean") return null;
  }
  return message.isError === true;
}

export function detectSource(records: SourceRecord[]): SessionSource {
  for (const record of records.slice(0, 50)) {
    if (isAntigravityHeader(record.value)) return "antigravity";
    if (isObject(record.value) && record.value.type === "session") return "pi";
    if (isObject(record.value) && record.value.type === "session_meta") return "codex";
    if (isClaudeEntry(record.value)) return "claude";
  }
  return "pi";
}

/**
 * Reads a session file from any supported agent and returns entries in the
 * one shape the rest of dvdst reads: a `session` header, then messages with
 * `toolCall` blocks and `toolResult` messages. A Pi session already has that
 * shape and is returned as read.
 */
export async function readSessionRecords(path: string): Promise<{ source: SessionSource; records: SourceRecord[]; lines: number; fingerprint: string }> {
  const native = parseAntigravityLocator(path);
  const { records: raw, fingerprint } = native === undefined ? await readJsonlSnapshot(path)
    : await parseJsonlSnapshot([Buffer.from(await readAntigravitySaved(native.dataRoot, native.id, { failIfUnreadable: true }))]);
  if (native !== undefined) {
    for (const record of raw) {
      if (!isObject(record.value)) continue;
      const { nativeSource, supplementalNativeSource } = record.value;
      if (nativeSource !== undefined) record.source.nativeSource = nativeSource;
      if (supplementalNativeSource !== undefined) record.source.supplementalNativeSource = supplementalNativeSource;
    }
  }
  const source = detectSource(raw);
  // `lines` counts the entries of the file itself, which a conversion may merge or drop.
  return { source, records: canonicalRecords(raw, source), lines: raw.length, fingerprint };
}

export function canonicalRecords(records: SourceRecord[], source = detectSource(records)): SourceRecord[] {
  if (source === "claude") return claudeToCanonical(records);
  if (source === "codex") return codexToCanonical(records);
  if (source !== "antigravity") return records;
  const first = records[0];
  if (!first || !isAntigravityHeader(first.value)) throw new Error("Antigravity capture must begin with an antigravity_session header");
  const header = validateAntigravityHeader(first.value, first.source.line);
  const entries = records.slice(1);
  for (const { value, source } of entries) {
    if (!isObject(value) || (value.type !== "message" && value.type !== "antigravity_event")) {
      throw new Error(`Expected an Antigravity message or event on line ${source.line}`);
    }
  }
  return [{ ...first, value: { ...header, type: "session", source: "antigravity" } }, ...entries.map(normalizeAntigravityToolRecord)];
}

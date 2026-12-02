import { readFile, readdir, stat } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { isObject } from "../pi/read-jsonl.js";
import { hasNativeTable, nativeStat, withNativeDatabase } from "./antigravity-native-sqlite.js";
import {
  decodeNativeStep, nativeSummaryCreatedAt, nativeTrajectoryMetadata,
  type NativeStep, type NativeToolCall,
} from "./antigravity-native-wire.js";
import { ANTIGRAVITY_SESSION_ID } from "./antigravity-locator.js";

type Locator =
  | { path: string; table: "conversation_summaries" | "conversations_fts" | "steps"; rowid: number; step?: number }
  | { path: string; table: "trajectory_metadata_blob"; key: string }
  | { path: string; jsonPointer: string };

export interface AntigravityNativeSession {
  id: string;
  cwd?: string;
  workspacePaths?: string[];
  timestamp?: string;
  updatedAt?: string;
  stepCount?: number;
  title?: string;
  databasePath?: string;
  metadataSource?: Locator;
}

export interface AntigravityNativeIssue {
  path: string;
  message: string;
}

export interface AntigravityNativeInventory {
  dataRoot: string;
  sessions: AntigravityNativeSession[];
  issues: AntigravityNativeIssue[];
}

export interface AntigravityNativeCoverage {
  kind: "trajectory" | "search-index" | "metadata-only" | "unavailable";
  expectedSteps: number | null;
  trajectorySteps: number | null;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  genericSteps: number;
  searchChunks: number;
  caveats: string[];
  issues: AntigravityNativeIssue[];
}

type NativeRecord = { type: "message" | "antigravity_event"; nativeSource: Locator } & Record<string, unknown>;

export interface AntigravityNativeRead {
  session: AntigravityNativeSession;
  header: {
    type: "antigravity_session";
    version: 1;
    id: string;
    cwd?: string;
    timestamp?: string;
    capture: "antigravity-sqlite";
    coverage: AntigravityNativeCoverage;
    nativeSource: { dataRoot: string; databasePath?: string; metadata?: Locator; trajectoryMetadata?: Locator };
  };
  records: NativeRecord[];
  coverage: AntigravityNativeCoverage;
}

async function directory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Lists the default CLI root and locally configured T3 ACP profile directories. */
export async function discoverAntigravityDataRoots(home: string, explicitRoot?: string): Promise<string[]> {
  if (explicitRoot !== undefined) return [resolve(explicitRoot)];
  const standard = resolve(home, ".gemini", "antigravity-cli");
  const profiles = resolve(home, ".t3", "userdata", "providers", "antigravity");
  const entries = await readdir(profiles, { withFileTypes: true }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  const roots = entries.filter(entry => entry.isDirectory()).map(entry => join(profiles, entry.name, "antigravity-acp")).sort();
  const exists = await Promise.all(roots.map(directory));
  return [standard, ...roots.filter((_, index) => exists[index])];
}

async function resolveDataRoot(homeOrDataRoot: string): Promise<string> {
  const path = resolve(homeOrDataRoot);
  const nested = join(path, ".gemini", "antigravity-cli");
  const rootMarkers = [join(path, "conversations"), join(path, "conversation_summaries.db"), join(path, "cache", "conversation_metadata.json")];
  if ((await Promise.all(rootMarkers.map(nativeStat))).some(file => file !== undefined)) return path;
  return await directory(nested) ? nested : path;
}

const nonEmpty = (value: unknown) => typeof value === "string" && value.length ? value : undefined;
const nonNegative = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function updatedAt(value: unknown): string | undefined {
  const raw = nonEmpty(value);
  if (!raw || raw.startsWith("0001-01-01")) return undefined;
  const time = Date.parse(raw.replace(" ", "T"));
  if (Number.isFinite(time)) return new Date(time).toISOString();
}

function workspaceFields(value: unknown): { cwd?: string; workspacePaths?: string[] } {
  let uris = value;
  if (typeof value === "string") {
    try { uris = JSON.parse(value); } catch { return {}; }
  }
  if (!Array.isArray(uris)) return {};
  const paths = new Set<string>();
  for (const uri of uris) {
    if (typeof uri !== "string") continue;
    try {
      const path = uri.startsWith("file:") ? fileURLToPath(uri) : uri;
      if (isAbsolute(path)) paths.add(path);
    } catch {
      // Non-local workspace URIs are not working directories.
    }
  }
  const workspacePaths = [...paths];
  const cwd = workspacePaths.length === 1 ? workspacePaths[0] : undefined;
  return { ...(workspacePaths.length ? { workspacePaths } : {}), ...(cwd ? { cwd } : {}) };
}

function addMetadata(session: AntigravityNativeSession, fields: Partial<AntigravityNativeSession>): void {
  Object.assign(session, { ...fields, ...session });
}

function trajectoryMetadataFields(db: DatabaseSync, path: string): Partial<AntigravityNativeSession> {
  if (!hasNativeTable(db, "trajectory_metadata_blob")) return {};
  const row = db.prepare("select data from trajectory_metadata_blob where id = 'main'").get();
  const metadata = nativeTrajectoryMetadata(row?.data);
  const workspace = workspaceFields(metadata.workspaceUris);
  if (!row || (!metadata.timestamp && !workspace.workspacePaths)) return {};
  return {
    ...workspace, ...(metadata.timestamp ? { timestamp: metadata.timestamp } : {}),
    metadataSource: { path, table: "trajectory_metadata_blob", key: "main" },
  };
}

const pointer = (key: string) => key.replaceAll("~", "~0").replaceAll("/", "~1");

function searchChunksSql(db: DatabaseSync): string | undefined {
  const definition = db.prepare("select sql from sqlite_schema where type = 'table' and name = 'conversations_fts'").get()?.sql;
  if (typeof definition !== "string") return undefined;
  if (db.prepare("pragma module_list").all().some(row => row.name === "fts5")) {
    return "select rowid, conversation_id, chunk_index, chunk_first_step, chunk_last_step, user_body, agent_body from conversations_fts";
  }
  // Early Node 22 builds have SQLite without FTS5. In the observed schema
  // the default FTS content table stores each indexed column by position.
  const columns = definition.match(/\bfts5\s*\(([\s\S]*)\)\s*$/i)?.[1]?.split(",").map(column => column.trim().split(/\s+/)[0]);
  if (!/\bcontent\s*=/i.test(definition) && columns?.[0] === "conversation_id" && columns[1] === "chunk_index"
    && columns[2] === "chunk_first_step" && columns[3] === "chunk_last_step"
    && columns[13] === "user_body" && columns[14] === "agent_body"
    && hasNativeTable(db, "conversations_fts_content")) {
    return `select id as rowid, c0 as conversation_id, c1 as chunk_index, c2 as chunk_first_step,
      c3 as chunk_last_step, c13 as user_body, c14 as agent_body from conversations_fts_content`;
  }
  throw new Error("This Antigravity search index requires a Node.js SQLite build with FTS5");
}

async function inventory(dataRoot: string, id?: string, discoverTrajectoryMetadata = false): Promise<AntigravityNativeInventory> {
  const issues: AntigravityNativeIssue[] = [];
  const sessions = new Map<string, AntigravityNativeSession>();
  function get(sessionId: string) {
    let session = sessions.get(sessionId);
    if (!session) {
      session = { id: sessionId };
      sessions.set(sessionId, session);
    }
    return session;
  }
  async function inspect(path: string, attempt: () => Promise<void>) {
    try {
      await attempt();
    } catch (error) {
      issues.push({ path, message: error instanceof Error ? error.message : String(error) });
    }
  }
  const summaryPath = join(dataRoot, "conversation_summaries.db");
  await inspect(summaryPath, async () => {
    if (!(await nativeStat(summaryPath))) return;
    await withNativeDatabase(summaryPath, db => {
      const sql = "select rowid, conversation_id, title, step_count, last_modified_time, workspace_uris, raw_summary from conversation_summaries";
      const rows = !hasNativeTable(db, "conversation_summaries") ? []
        : id ? db.prepare(sql + " where conversation_id = ?").all(id) : db.prepare(sql).all();
      for (const row of rows) {
        if (typeof row.conversation_id !== "string" || !ANTIGRAVITY_SESSION_ID.test(row.conversation_id) || typeof row.rowid !== "number") continue;
        const session = get(row.conversation_id);
        const timestamp = nativeSummaryCreatedAt(row.raw_summary, row.conversation_id);
        const updated = updatedAt(row.last_modified_time);
        const title = nonEmpty(row.title);
        const stepCount = nonNegative(row.step_count);
        addMetadata(session, {
          ...workspaceFields(row.workspace_uris), ...(timestamp ? { timestamp } : {}),
          ...(updated ? { updatedAt: updated } : {}), ...(title ? { title } : {}),
          ...(stepCount === undefined ? {} : { stepCount }),
          metadataSource: { path: summaryPath, table: "conversation_summaries", rowid: row.rowid },
        });
      }
      const search = !id || !sessions.has(id) ? searchChunksSql(db) : undefined;
      if (search) {
        const sql = `select conversation_id, min(rowid) as rowid from (${search})`;
        const query = id ? db.prepare(sql + " where conversation_id = ? group by conversation_id").all(id)
          : db.prepare(sql + " group by conversation_id").all();
        for (const row of query) {
          if (typeof row.conversation_id === "string" && ANTIGRAVITY_SESSION_ID.test(row.conversation_id) && typeof row.rowid === "number") {
            addMetadata(get(row.conversation_id), {
              metadataSource: { path: summaryPath, table: "conversations_fts", rowid: row.rowid },
            });
          }
        }
      }
    });
  });

  const cachePath = join(dataRoot, "cache", "conversation_metadata.json");
  await inspect(cachePath, async () => {
    const file = await nativeStat(cachePath);
    if (!file) return;
    if (!file.isFile()) throw new Error("Expected a regular conversation metadata cache");
    const cache: unknown = JSON.parse(await readFile(cachePath, "utf8"));
    if (!isObject(cache)) throw new Error("Unsupported conversation metadata cache shape");
    for (const [group, conversations] of Object.entries(cache)) {
      if (!isObject(conversations)) continue;
      for (const [sessionId, value] of Object.entries(conversations)) {
        if (!ANTIGRAVITY_SESSION_ID.test(sessionId) || (id && id !== sessionId) || !isObject(value) || !isObject(value.summary)) continue;
        const summary = value.summary;
        if (summary.ID !== sessionId) continue;
        const updated = updatedAt(summary.UpdatedAt) ?? updatedAt(value.last_modified_time);
        const title = nonEmpty(summary.Title);
        const stepCount = nonNegative(summary.NumSteps);
        addMetadata(get(sessionId), {
          ...workspaceFields(summary.WorkspaceURIs), ...(updated ? { updatedAt: updated } : {}),
          ...(title ? { title } : {}), ...(stepCount === undefined ? {} : { stepCount }),
          metadataSource: { path: cachePath, jsonPointer: `/${pointer(group)}/${pointer(sessionId)}/summary` },
        });
      }
    }
  });

  const conversationsPath = join(dataRoot, "conversations");
  await inspect(conversationsPath, async () => {
    if (id) {
      const path = join(conversationsPath, `${id}.db`);
      if ((await nativeStat(path))?.isFile()) get(id).databasePath = path;
      return;
    }
    const entries = await readdir(conversationsPath, { withFileTypes: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      const sessionId = basename(entry.name, ".db");
      if (entry.isFile() && entry.name.endsWith(".db") && ANTIGRAVITY_SESSION_ID.test(sessionId)) {
        get(sessionId).databasePath = join(conversationsPath, entry.name);
      }
    }
  });
  // A database can outlive its summary/index. Read only its trajectory header
  // when project or time discovery has no usable metadata.
  if (discoverTrajectoryMetadata) {
    for (const session of sessions.values()) {
      const path = session.databasePath;
      if (!path || (session.workspacePaths?.length && (session.timestamp || session.updatedAt))) continue;
      await inspect(path, async () => {
        addMetadata(session, await withNativeDatabase(path, db => trajectoryMetadataFields(db, path)));
      });
    }
  }
  return {
    dataRoot,
    sessions: [...sessions.values()].sort((a, b) =>
      (b.updatedAt ?? b.timestamp ?? "").localeCompare(a.updatedAt ?? a.timestamp ?? "") || a.id.localeCompare(b.id)),
    issues,
  };
}

export async function enumerateAntigravitySessions(homeOrDataRoot: string, id?: string): Promise<AntigravityNativeInventory> {
  if (id !== undefined && !ANTIGRAVITY_SESSION_ID.test(id)) throw new Error("Expected a full Antigravity conversation UUID");
  return inventory(await resolveDataRoot(homeOrDataRoot), id, true);
}

export async function inventoryAntigravityProfiles(home: string, explicitRoot?: string) {
  const roots = await discoverAntigravityDataRoots(home, explicitRoot);
  const profiles = await Promise.all(roots.map(async root => {
    try {
      return await enumerateAntigravitySessions(root);
    } catch (error) {
      return { dataRoot: root, sessions: [], issues: [{ path: root, message: error instanceof Error ? error.message : String(error) }] };
    }
  }));
  return {
    sessions: profiles.flatMap(profile => profile.sessions.map(session => ({ ...session, dataRoot: profile.dataRoot }))),
    issues: profiles.flatMap(profile => profile.issues.map(issue => ({ dataRoot: profile.dataRoot, issue }))),
  };
}

interface LocatedStep {
  index: number;
  stepType: number;
  status: number;
  format: number;
  subtrajectory: boolean;
  nativeSource: Locator;
  step: NativeStep;
}

function buildTrajectory(rows: LocatedStep[], coverage: AntigravityNativeCoverage): NativeRecord[] {
  const calls = new Map<string, NativeToolCall>();
  const joinedResults = new Set<string>();
  const records: NativeRecord[] = [];
  for (const { index, stepType, status, format, nativeSource, subtrajectory, step } of rows) {
    const timestamp = step.createdAt;
    const entry = { nativeSource, ...(timestamp ? { timestamp } : {}) };
    const id = `step:${index}`;
    if (subtrajectory && !coverage.caveats.includes("Subtrajectory content is outside this database snapshot.")) {
      coverage.caveats.push("Subtrajectory content is outside this database snapshot.");
    }
    if (step.kind === "user") {
      coverage.userMessages++;
      records.push({
        ...entry, type: "message", id,
        message: { role: "user", ...(step.submitted ? { origin: "submitted" } : {}), content: [{ type: "text", text: step.text }] },
      });
      continue;
    }
    if (step.kind === "assistant") {
      const content: Record<string, unknown>[] = [];
      if (step.thinking) content.push({ type: "thinking", thinking: step.thinking });
      if (step.text) content.push({ type: "text", text: step.text });
      for (const call of step.calls) {
        if (calls.has(call.id)) continue;
        calls.set(call.id, call);
        coverage.toolCalls++;
        content.push({ type: "toolCall", ...call });
      }
      if (content.length > 0) {
        coverage.assistantMessages++;
        records.push({
          ...entry, type: "message", id, ...(step.completedAt ? { nativeCompletedAt: step.completedAt } : {}),
          message: { role: "assistant", content },
        });
        continue;
      }
    }
    if (step.kind === "tool" && calls.get(step.call.id)?.name === step.call.name
      && !joinedResults.has(step.call.id) && step.text !== undefined && step.resultState !== undefined) {
      joinedResults.add(step.call.id);
      coverage.toolResults++;
      const durationSeconds = step.createdAt !== undefined && step.completedAt !== undefined
        ? (Date.parse(step.completedAt) - Date.parse(step.createdAt)) / 1000 : undefined;
      records.push({
        ...entry, ...(step.completedAt ? { timestamp: step.completedAt, nativeCompletedAt: step.completedAt } : {}), type: "message", id, nativeStepStatus: status,
        message: {
          role: "toolResult", toolCallId: step.call.id, toolName: step.call.name,
          ...(step.resultState === "error" ? { isError: true } : {}),
          ...(durationSeconds !== undefined && durationSeconds >= 0 ? { details: { durationSeconds } } : {}),
          content: [{ type: "text", text: step.text }],
        },
      });
      continue;
    }
    coverage.genericSteps++;
    const observation = step.kind === "tool" ? {
      reason: calls.has(step.call.id) ? "unmapped-tool-result" : "tool-step-without-matching-planner-call",
      callId: step.call.id, toolName: step.call.name,
      ...(step.call.arguments ? { arguments: step.call.arguments } : {}),
      ...(step.text !== undefined ? { text: step.text } : {}),
    } : step.kind === "system" ? {
      reason: "system-step", ...(step.text !== undefined ? { text: step.text } : {}),
      ...(step.eventType ? { eventType: step.eventType } : {}),
    } : { reason: step.kind === "unsupported" ? step.reason : "duplicate-planner-call" };
    records.push({ ...entry, type: "antigravity_event", event: "sqlite_step", stepIndex: index,
      stepType, status, stepFormat: format, hasSubtrajectory: subtrajectory, ...observation });
  }
  return records;
}

export async function readAntigravitySession(homeOrDataRoot: string, id: string): Promise<AntigravityNativeRead> {
  if (!ANTIGRAVITY_SESSION_ID.test(id)) throw new Error("Antigravity native history requires a full conversation UUID");
  const dataRoot = await resolveDataRoot(homeOrDataRoot);
  const { sessions, issues } = await inventory(dataRoot, id);
  const session = sessions[0];
  if (!session) {
    const reason = issues[0]?.message;
    throw new Error(`Antigravity conversation ${id} was not found in ${dataRoot}${reason ? `: ${reason}` : ""}`);
  }
  const coverage: AntigravityNativeCoverage = {
    kind: "metadata-only", expectedSteps: session.stepCount ?? null, trajectorySteps: null,
    userMessages: 0, assistantMessages: 0, toolCalls: 0, toolResults: 0, genericSteps: 0, searchChunks: 0,
    caveats: ["Saved SQLite steps omit model usage and cost.",
      "A saved DONE tool result alone does not establish tool success."],
    issues: [...issues],
  };
  const databasePath = session.databasePath;
  let trajectoryMetadata: Locator | undefined;
  let records: NativeRecord[] = [];
  if (databasePath) {
    try {
      const rows = await withNativeDatabase(databasePath, db => {
        try {
          const { metadataSource, ...fields } = trajectoryMetadataFields(db, databasePath);
          trajectoryMetadata = metadataSource;
          addMetadata(session, fields);
        } catch {
          coverage.caveats.push("Trajectory metadata could not be decoded.");
        }
        return db.prepare("select idx, step_type, status, step_format, has_subtrajectory, step_payload from steps order by idx").all().map(row => {
          const index = nonNegative(row.idx);
          const stepType = nonNegative(row.step_type);
          const status = nonNegative(row.status);
          const format = nonNegative(row.step_format);
          if (index === undefined || stepType === undefined || status === undefined || format === undefined) {
            throw new Error("Invalid trajectory step index, type, status, or format");
          }
          return {
            index, stepType, status, format, subtrajectory: row.has_subtrajectory === 1,
            nativeSource: { path: databasePath, table: "steps", rowid: index, step: index },
            step: decodeNativeStep(stepType, status, format, row.step_payload),
          } satisfies LocatedStep;
        });
      });
      coverage.trajectorySteps = rows.length;
      if (rows.length) {
        coverage.kind = "trajectory";
        records = buildTrajectory(rows, coverage);
      } else {
        coverage.caveats.push("The trajectory database contains no saved steps.");
      }
    } catch (error) {
      coverage.kind = "unavailable";
      coverage.issues.push({ path: databasePath, message: error instanceof Error ? error.message : String(error) });
    }
  } else {
    coverage.caveats.push("No conversation database was found.");
  }

  if (!records.length) {
    const path = join(dataRoot, "conversation_summaries.db");
    try {
      if (await nativeStat(path)) {
        records = await withNativeDatabase(path, db => {
          const search = searchChunksSql(db);
          if (!search) return [];
          return db.prepare(`select rowid, chunk_index, chunk_first_step, chunk_last_step, user_body, agent_body
            from (${search}) where conversation_id = ? order by chunk_index, rowid`).all(id).flatMap(row => {
            if (typeof row.rowid !== "number" || (!nonEmpty(row.user_body) && !nonEmpty(row.agent_body))) return [];
            return [{
              type: "antigravity_event", event: "sqlite_search_chunk",
              chunkIndex: row.chunk_index, firstStep: row.chunk_first_step, lastStep: row.chunk_last_step,
              userBody: row.user_body, agentBody: row.agent_body,
              nativeSource: { path, table: "conversations_fts", rowid: row.rowid },
            } satisfies NativeRecord];
          });
        });
        if (records.length) {
          coverage.kind = "search-index";
          coverage.searchChunks = records.length;
          coverage.caveats.push("Search index text is retained as chunks with no message boundaries or tool identities.");
        }
      }
    } catch (error) {
      coverage.issues.push({ path, message: error instanceof Error ? error.message : String(error) });
    }
  }
  if (coverage.expectedSteps !== null && coverage.trajectorySteps !== null && coverage.expectedSteps !== coverage.trajectorySteps) {
    coverage.caveats.push("The summary step count differs from the saved trajectory row count.");
  }
  if (coverage.genericSteps) coverage.caveats.push("Generic steps are excluded from canonical message and tool counts.");
  if (coverage.toolCalls > coverage.toolResults) coverage.caveats.push("Some recorded planner calls have no supported, matched tool result.");

  const header: AntigravityNativeRead["header"] = {
    type: "antigravity_session", version: 1, id, capture: "antigravity-sqlite", coverage,
    ...(session.cwd ? { cwd: session.cwd } : {}),
    ...(session.timestamp ? { timestamp: session.timestamp } : {}),
    nativeSource: {
      dataRoot, ...(databasePath ? { databasePath } : {}),
      ...(session.metadataSource ? { metadata: session.metadataSource } : {}),
      ...(trajectoryMetadata ? { trajectoryMetadata } : {}),
    },
  };
  return { session, header, records, coverage };
}

export async function exportAntigravitySession(homeOrDataRoot: string, id: string): Promise<string> {
  const { header, records } = await readAntigravitySession(homeOrDataRoot, id);
  return [header, ...records].map(record => JSON.stringify(record)).join("\n") + "\n";
}

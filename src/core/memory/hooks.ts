import type { HookInput, MemoryHookEvent } from "./types.js";

/* Memory hooks in a host's hook configuration. Claude Code settings.json and Codex hooks.json share the shape {hooks: {Event: [{matcher?, hooks: [{type, command, timeout}]}]}}. */

export const HOST_EVENTS: Record<MemoryHookEvent, string> = { "session-start": "SessionStart", stop: "Stop" };
/* Every memory hook command contains this, which is how install, status and uninstall recognize them. */
export const MEMORY_HOOK_MARKER = " memory hook ";
const HOOK_TIMEOUT_SECONDS = 30;

type HookCommand = { type?: unknown; command?: unknown; timeout?: unknown };
type HookGroup = { matcher?: unknown; hooks?: unknown };
type HookConfig = Record<string, unknown> & { hooks?: Record<string, unknown> };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMemoryCommand(hook: unknown): boolean {
  return isRecord(hook) && typeof (hook as HookCommand).command === "string" && ((hook as HookCommand).command as string).includes(MEMORY_HOOK_MARKER);
}

function groupsOf(config: HookConfig, event: string): HookGroup[] {
  const groups = isRecord(config.hooks) ? config.hooks[event] : undefined;
  return Array.isArray(groups) ? groups.filter(isRecord) : [];
}

export function memoryHookStatus(config: HookConfig): Record<MemoryHookEvent, boolean> {
  const has = (event: string) => groupsOf(config, event).some((group) => Array.isArray(group.hooks) && group.hooks.some(isMemoryCommand));
  return { "session-start": has(HOST_EVENTS["session-start"]), stop: has(HOST_EVENTS.stop) };
}

export function withoutMemoryHooks(config: HookConfig): HookConfig {
  if (!isRecord(config.hooks)) return config;
  const hooks: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(config.hooks)) {
    if (!Array.isArray(groups)) {
      hooks[event] = groups;
      continue;
    }
    const kept = groups
      .map((group) => (isRecord(group) && Array.isArray(group.hooks) ? { ...group, hooks: group.hooks.filter((hook) => !isMemoryCommand(hook)) } : group))
      .filter((group) => !(isRecord(group) && Array.isArray(group.hooks) && group.hooks.length === 0));
    if (kept.length > 0) hooks[event] = kept;
  }
  return { ...config, hooks };
}

/* Replaces any memory hooks with one per event running commandFor(event). Other hooks are kept as they are. */
export function withMemoryHooks(config: HookConfig, commandFor: (event: MemoryHookEvent) => string): HookConfig {
  const base = withoutMemoryHooks(config);
  const hooks: Record<string, unknown> = { ...(isRecord(base.hooks) ? base.hooks : {}) };
  for (const event of Object.keys(HOST_EVENTS) as MemoryHookEvent[]) {
    const command = commandFor(event);
    if (!command.includes(MEMORY_HOOK_MARKER)) throw new Error(`A memory hook command must contain "${MEMORY_HOOK_MARKER.trim()}"`);
    const name = HOST_EVENTS[event];
    hooks[name] = [...groupsOf({ hooks }, name), { hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_SECONDS }] }];
  }
  return { ...base, hooks };
}

function field(value: Record<string, unknown>, key: string): string | null {
  const entry = value[key];
  return typeof entry === "string" && entry !== "" ? entry : null;
}

export function parseHookInput(text: string): HookInput {
  let value: unknown;
  try {
    value = text.trim() === "" ? {} : JSON.parse(text);
  } catch {
    value = {};
  }
  const record = isRecord(value) ? value : {};
  return {
    event: field(record, "hook_event_name"),
    sessionId: field(record, "session_id"),
    transcriptPath: field(record, "transcript_path"),
    cwd: field(record, "cwd"),
  };
}

/* What a SessionStart hook prints so the host adds context to the session. Empty context prints nothing. */
export function sessionStartOutput(context: string): string {
  if (context === "") return "";
  return `${JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } })}\n`;
}

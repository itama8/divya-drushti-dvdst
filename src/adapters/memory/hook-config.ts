import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { HookHost } from "../../core/memory/index.js";

/* Where each host keeps user-level hooks, and reading and writing that JSON file. */

export function hookConfigPath(host: HookHost, home: string, env: Record<string, string | undefined>): string {
  if (host === "claude") return join(env.CLAUDE_CONFIG_DIR ?? join(home, ".claude"), "settings.json");
  return join(env.CODEX_HOME !== undefined && env.CODEX_HOME !== "" ? env.CODEX_HOME : join(home, ".codex"), "hooks.json");
}

export async function readHookConfig(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const value: unknown = text.trim() === "" ? {} : JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path} does not hold a JSON object`);
  return value as Record<string, unknown>;
}

/* Keeps the previous file as <path>.dvdst-backup and replaces the file in one rename. */
export async function writeHookConfig(path: string, config: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await copyFile(path, `${path}.dvdst-backup`).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  const temporary = `${path}.dvdst-${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`);
  await rename(temporary, path);
}

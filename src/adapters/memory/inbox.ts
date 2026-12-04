import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { candidateKey, type Candidate } from "../../core/memory/index.js";
import { MEMORY_DIRECTORY } from "./lesson-files.js";

/* Candidates queued by the stop hook for the next distill review: one JSON object per line, each candidate once. */

export function inboxPath(home: string): string {
  return join(home, MEMORY_DIRECTORY, "inbox.jsonl");
}

export async function readInbox(path: string): Promise<Candidate[]> {
  const text = await readFile(path, "utf8").catch(() => "");
  const candidates: Candidate[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      candidates.push(JSON.parse(line) as Candidate);
    } catch {
      /* A torn final line from an interrupted append is skipped. */
    }
  }
  return candidates;
}

/* Appends the candidates not already queued and returns how many were new. */
export async function appendToInbox(path: string, candidates: readonly Candidate[]): Promise<number> {
  const known = new Set((await readInbox(path)).map(candidateKey));
  const fresh = candidates.filter((candidate) => !known.has(candidateKey(candidate)));
  if (fresh.length === 0) return 0;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await appendFile(path, fresh.map((candidate) => `${JSON.stringify(candidate)}\n`).join(""), { mode: 0o600 });
  return fresh.length;
}

/* Rewrites the inbox without the candidates whose keys are given. */
export async function removeFromInbox(path: string, keys: ReadonlySet<string>): Promise<number> {
  const queued = await readInbox(path);
  const kept = queued.filter((candidate) => !keys.has(candidateKey(candidate)));
  if (kept.length === queued.length) return 0;
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, kept.map((candidate) => `${JSON.stringify(candidate)}\n`).join(""), { mode: 0o600 });
  await rename(temporary, path);
  return queued.length - kept.length;
}

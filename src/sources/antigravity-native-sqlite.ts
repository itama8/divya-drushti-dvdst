import { constants } from "node:fs";
import { copyFile, lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export async function nativeStat(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

const sidecars = ["", "-wal", "-journal"];

async function signatures(path: string): Promise<(string | undefined)[]> {
  return Promise.all(sidecars.map(async suffix => {
    const file = await nativeStat(path + suffix);
    if (file === undefined) return undefined;
    if (!file.isFile()) throw new Error("Expected a regular SQLite file");
    return `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
  }));
}

export async function withNativeDatabase<T>(path: string, read: (db: DatabaseSync) => T): Promise<T> {
  const { DatabaseSync } = await import("node:sqlite").catch(error => {
    if ((error as NodeJS.ErrnoException).code !== "ERR_UNKNOWN_BUILTIN_MODULE") throw error;
    throw new Error("Antigravity SQLite history requires Node.js 22.13+ or a Node.js release with node:sqlite enabled");
  });
  // Even a read-only SQLite connection can create or update WAL shared memory.
  // Open a private, short-lived copy, including a stable WAL or rollback journal.
  const directory = await mkdtemp(join(tmpdir(), "dvdst-antigravity-"));
  const snapshot = join(directory, "history.db");
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await signatures(path);
      if (before[0] === undefined) throw new Error("SQLite database is missing");
      try {
        for (const [index, suffix] of sidecars.entries()) {
          if (before[index] === undefined) await rm(snapshot + suffix, { force: true });
          else await copyFile(path + suffix, snapshot + suffix, constants.COPYFILE_FICLONE);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      const after = await signatures(path);
      if (before.some((signature, index) => signature !== after[index])) continue;
      const db = new DatabaseSync(snapshot, { readOnly: true });
      try {
        db.exec("PRAGMA trusted_schema=OFF");
        return read(db);
      } finally {
        db.close();
      }
    }
    throw new Error("SQLite database changed while being read; retry after the session settles");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function hasNativeTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("select 1 from sqlite_schema where type = 'table' and name = ?").get(name) !== undefined;
}

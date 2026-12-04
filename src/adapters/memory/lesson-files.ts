import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseLesson, type Lesson, type LessonScope } from "../../core/memory/index.js";

/* Lessons are Markdown files in <repo>/.agents/memory and ~/.agents/memory. */

export const MEMORY_DIRECTORY = join(".agents", "memory");

export function projectRoot(cwd: string): string {
  let directory = resolve(cwd);
  for (;;) {
    if (existsSync(join(directory, ".git"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return resolve(cwd);
    directory = parent;
  }
}

export function lessonDirectories(cwd: string, home: string): Array<{ directory: string; scope: LessonScope }> {
  const project = join(projectRoot(cwd), MEMORY_DIRECTORY);
  const global = join(home, MEMORY_DIRECTORY);
  return project === global ? [{ directory: global, scope: "global" }] : [{ directory: project, scope: "project" }, { directory: global, scope: "global" }];
}

export async function readLessons(cwd: string, home: string): Promise<Lesson[]> {
  const lessons: Lesson[] = [];
  for (const { directory, scope } of lessonDirectories(cwd, home)) {
    const names = await readdir(directory).catch(() => [] as string[]);
    for (const name of names.filter((entry) => entry.endsWith(".md")).sort()) {
      const path = join(directory, name);
      lessons.push(parseLesson(await readFile(path, "utf8"), path, scope));
    }
  }
  return lessons;
}

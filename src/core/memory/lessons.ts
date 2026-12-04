import type { Lesson, LessonScope } from "./types.js";

/* Lesson files: Markdown with a small frontmatter of scalars, inline lists [a, b], and dash lists. */

type Frontmatter = Record<string, string | string[]>;

function scalar(value: string): string {
  return value.replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2");
}

export function parseFrontmatter(text: string): { fields: Frontmatter; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (match === null) return { fields: {}, body: text.trim() };
  const fields: Frontmatter = {};
  let listKey: string | null = null;
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item !== null && listKey !== null) {
      (fields[listKey] as string[]).push(scalar(item[1] ?? ""));
      continue;
    }
    const pair = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (pair === null) continue;
    const key = pair[1]!;
    const value = scalar(pair[2] ?? "");
    listKey = null;
    if (value === "") {
      fields[key] = [];
      listKey = key;
    } else if (/^\[.*\]$/.test(value)) {
      fields[key] = value.slice(1, -1).split(",").map(scalar).filter((entry) => entry !== "");
    } else {
      fields[key] = value;
    }
  }
  return { fields, body: (match[2] ?? "").trim() };
}

function text(fields: Frontmatter, key: string): string | null {
  const value = fields[key];
  return typeof value === "string" && value !== "" ? value : null;
}

function list(fields: Frontmatter, key: string): string[] {
  const value = fields[key];
  return Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
}

export function parseLesson(source: string, path: string, scope: LessonScope): Lesson {
  const { fields, body } = parseFrontmatter(source);
  const slug = path.split(/[\\/]/).pop()!.replace(/\.md$/, "");
  return {
    path, slug, scope,
    title: text(fields, "title") ?? slug,
    kind: text(fields, "kind"),
    keywords: list(fields, "keywords"),
    appliesWhen: text(fields, "applies_when"),
    evidence: list(fields, "evidence"),
    approved: text(fields, "approved"),
    promoted: text(fields, "promoted"),
    body,
  };
}

/* Lessons whose title, keywords, situation or body contain every term. No terms keeps all. */
export function matchingLessons(lessons: readonly Lesson[], terms: readonly string[]): Lesson[] {
  const needles = terms.map((term) => term.toLowerCase()).filter((term) => term !== "");
  return lessons.filter((lesson) => {
    const haystack = [lesson.title, lesson.appliesWhen ?? "", lesson.keywords.join(" "), lesson.body].join("\n").toLowerCase();
    return needles.every((needle) => haystack.includes(needle));
  });
}

const CONTEXT_LIMIT = 6000;

/* The text a session-start hook adds to the agent's context. Promoted lessons are already loaded elsewhere; project lessons come first. */
export function recallContext(lessons: readonly Lesson[]): string {
  const active = lessons.filter((lesson) => lesson.promoted === null)
    .sort((a, b) => (a.scope === b.scope ? a.title.localeCompare(b.title) : a.scope === "project" ? -1 : 1));
  if (active.length === 0) return "";
  const header = "Lessons the user approved from earlier agent sessions (dvdst memory). Follow each one whose situation matches your task, and read its file before relying on details. The user's current instructions win over a lesson.";
  const lines = [header];
  let size = header.length;
  for (const [index, lesson] of active.entries()) {
    const line = `- [${lesson.scope}] ${lesson.title}${lesson.appliesWhen === null ? "" : ` (when: ${lesson.appliesWhen})`}: ${lesson.path}`;
    if (size + line.length + 1 > CONTEXT_LIMIT) {
      lines.push(`- …and ${active.length - index} more in the same directories.`);
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join("\n");
}

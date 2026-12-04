import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, normalize, relative } from "node:path";
import { describe, it } from "node:test";

/* The layer rules of docs/architecture.md, checked over every import in src/. */

const LEGACY = ["analysis", "artifacts", "cli", "config", "devlog", "events", "export", "handoff", "live", "normalize", "pi", "probe", "skills", "sources", "stage", "store"];
const IO_BUILTINS = ["fs", "fs/promises", "child_process", "os", "sqlite", "net", "http", "https", "worker_threads", "readline"];

type Import = { file: string; target: string };

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : Promise.resolve(path.endsWith(".ts") ? [path] : []);
  }));
  return files.flat();
}

async function imports(): Promise<{ relativeImports: Import[]; builtinImports: Import[]; processUses: string[] }> {
  const relativeImports: Import[] = [];
  const builtinImports: Import[] = [];
  const processUses: string[] = [];
  for (const file of await sourceFiles("src")) {
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const specifier = match[1]!;
      if (specifier.startsWith(".")) relativeImports.push({ file, target: normalize(join(dirname(file), specifier)).replace(/\.js$/, ".ts") });
      else if (specifier.startsWith("node:")) builtinImports.push({ file, target: specifier.slice(5) });
    }
    if (/\bprocess\./.test(text)) processUses.push(file);
  }
  return { relativeImports, builtinImports, processUses };
}

function layerOf(file: string): string {
  return relative("src", file).split(/[\\/]/)[0]!;
}

async function moduleNames(): Promise<string[]> {
  const text = await readFile("src/modules.ts", "utf8");
  return [...text.matchAll(/import\s+"\.\/([\w-]+)\/index\.js"/g)].map((match) => match[1]!);
}

describe("architecture", () => {
  it("keeps core pure: it imports only core and no IO builtin, and never touches process", async () => {
    const { relativeImports, builtinImports, processUses } = await imports();
    const inCore = (file: string) => layerOf(file) === "core";
    assert.deepEqual(relativeImports.filter(({ file, target }) => inCore(file) && !inCore(target)), []);
    assert.deepEqual(builtinImports.filter(({ file, target }) => inCore(file) && IO_BUILTINS.includes(target)), []);
    assert.deepEqual(processUses.filter(inCore), []);
  });

  it("lets adapters import only core and adapters", async () => {
    const { relativeImports } = await imports();
    assert.deepEqual(relativeImports.filter(({ file, target }) => layerOf(file) === "adapters" && !["core", "adapters"].includes(layerOf(target))), []);
  });

  it("reaches a module only through its index.ts, and only from src/modules.ts outside the modules", async () => {
    const modules = await moduleNames();
    assert.ok(modules.length > 0);
    const { relativeImports } = await imports();
    const violations = relativeImports.filter(({ file, target }) => {
      const to = layerOf(target);
      const from = layerOf(file);
      if (!modules.includes(to) || from === to) return false;
      if (relative("src", target) !== join(to, "index.ts")) return true;
      return !modules.includes(from) && relative("src", file) !== "modules.ts";
    });
    assert.deepEqual(violations, []);
  });

  it("has a home for every folder in src", async () => {
    const modules = await moduleNames();
    const folders = (await readdir("src", { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    const known = ["app", "core", "adapters", ...modules, ...LEGACY];
    assert.deepEqual(folders.filter((folder) => !known.includes(folder)), [], "a new folder is a module (listed in src/modules.ts), core, adapters, or app");
  });
});

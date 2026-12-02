import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const STREAMS = ["transcript_full", "transcript"] as const;
const CHUNK_NAME = /^(\d{8})\.jsonl$/;

export interface AntigravityBrainInput {
  /** Relative to the native logs directory, using slash separators. */
  file: string;
  bytes: Uint8Array;
}

export interface BrainLocator {
  file: string;
  line: number;
  byteStart: number;
  byteEnd: number;
}

export interface BrainLine {
  locators: BrainLocator[];
  value: unknown;
  invalid?: true;
}

interface BrainWindow {
  /** Lower values prefer full data, then the standalone copy. */
  priority: number;
  inputs: AntigravityBrainInput[];
}

async function entries(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function antigravityBrainFiles(logsDir: string): Promise<string[]> {
  const root = await entries(logsDir);
  const chunks = await Promise.all(STREAMS.map(async stream => {
    const dir = `chunks/${stream}`;
    return (await entries(join(logsDir, dir)))
      .filter(entry => CHUNK_NAME.test(entry.name))
      .map(entry => `${dir}/${entry.name}`)
      .sort();
  }));
  return STREAMS.flatMap((stream, index) => {
    const file = `${stream}.jsonl`;
    return [...root.filter(entry => entry.name === file).map(() => file), ...chunks[index]!];
  });
}

export async function readAntigravityBrainFiles(logsDir: string): Promise<AntigravityBrainInput[]> {
  return Promise.all((await antigravityBrainFiles(logsDir)).map(async file => ({
    file, bytes: await readFile(join(logsDir, file)),
  })));
}

/** Chunks are byte ranges, so decode only after a contiguous range is assembled. */
export function brainWindows(inputs: readonly AntigravityBrainInput[]): { windows: BrainWindow[]; chunkGaps: number } {
  const byFile = new Map(inputs.map(input => [input.file, input]));
  if (byFile.size !== inputs.length) throw new Error("Duplicate Antigravity transcript file");
  const windows: BrainWindow[] = [];
  let chunkGaps = 0;
  for (const [index, stream] of STREAMS.entries()) {
    const standalone = byFile.get(`${stream}.jsonl`);
    if (standalone) {
      byFile.delete(standalone.file);
      windows.push({ priority: 2 * index, inputs: [standalone] });
    }

    const prefix = `chunks/${stream}/`;
    let next = 0;
    let window: BrainWindow | undefined;
    for (const [file, input] of [...byFile].sort(([a], [b]) => a.localeCompare(b))) {
      if (!file.startsWith(prefix)) continue;
      const match = CHUNK_NAME.exec(file.slice(prefix.length));
      if (!match) continue;
      byFile.delete(file);
      const number = Number(match[1]);
      if (number !== next) {
        chunkGaps += number - next;
        window = undefined;
      }
      if (!window) {
        window = { priority: 2 * index + 1, inputs: [] };
        windows.push(window);
      }
      window.inputs.push(input);
      next = number + 1;
    }
  }
  if (byFile.size > 0) throw new Error("Unrecognized Antigravity transcript file");
  return { windows, chunkGaps };
}

export function* brainLines(inputs: AntigravityBrainInput[]): Generator<BrainLine> {
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let parts: Buffer[] = [];
  let locators: BrainLocator[] = [];

  function parse(): BrainLine | undefined {
    const bytes = Buffer.concat(parts);
    const source = locators;
    parts = [];
    locators = [];
    try {
      const line = utf8.decode(bytes);
      if (line.trim()) return { locators: source, value: JSON.parse(line) as unknown };
      return undefined;
    } catch {
      // Keep malformed bytes losslessly without echoing private content in errors.
      return { locators: source, value: bytes.toString("base64"), invalid: true };
    }
  }

  for (const { file, bytes } of inputs) {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let start = 0;
    let line = 1;
    while (start < buffer.length) {
      const newline = buffer.indexOf(0x0a, start);
      const end = newline === -1 ? buffer.length : newline + 1;
      parts.push(buffer.subarray(start, end));
      locators.push({ file, line, byteStart: start, byteEnd: end });
      if (newline !== -1) {
        const record = parse();
        if (record) yield record;
      }
      start = end;
      line += 1;
    }
  }
  if (locators.length > 0) {
    const record = parse();
    if (record) yield record;
  }
}

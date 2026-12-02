import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, normalize, resolve, sep } from "node:path";
import { isObject } from "./read-jsonl.js";
import { isAntigravityHeader, SESSION_SOURCES, type SessionSource } from "../sources/read-session.js";
import { antigravityLocator, parseAntigravityLocator } from "../sources/antigravity-locator.js";
import { enumerateAntigravitySessions, inventoryAntigravityProfiles, type AntigravityNativeIssue } from "../sources/antigravity-native.js";
import { sessionIdFromFilename } from "./sessions.js";

export type SourceSelection = SessionSource | "all";

export function antigravityCaptureRoot(home = homedir()): string {
  return join(home, ".gemini", "antigravity-cli", "dvdst");
}

export interface ResolveSessionsOptions {
  /** Session specs: a file, a directory, a session id, an id or timestamp prefix, or `latest`. */
  specs: string[];
  /** Directory that holds session files. Overrides the default lookup. */
  root?: string;
  /** Project directory name or trailing part of it, for example `omakase-v2`. */
  project?: string;
  /** Agent whose sessions `latest`, `--last`, and `--since` select. Defaults to `DVDST_SOURCE`, then `pi`. An id is looked up in every source. */
  source?: SourceSelection;
  /** Keep only the newest N sessions. */
  last?: number;
  /** Keep sessions started at or after this UTC date or timestamp. */
  since?: string;
  cwd?: string;
  env?: Record<string, string | undefined>;
  home?: string;
  /** Include saved Antigravity history in read-only analysis. File workflows leave this off. */
  nativeAntigravity?: boolean;
  /** Called for unreadable native discovery inputs that could limit selection. */
  onDiscoveryIssue?: (issue: AntigravityNativeIssue) => void;
  /**
   * Receives human-readable discovery notices, such as falling back from the
   * working directory's projects to every project. Defaults to stderr, so
   * stdout stays machine-readable; pass a no-op to silence it.
   */
  onNotice?: (message: string) => void;
}

export class SessionResolveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionResolveError";
  }
}

interface Candidate {
  path: string;
  filename: string;
  /** Session id, from a capture header or encoded in the filename. */
  id: string | undefined;
  /** ISO start time, falling back to the update time for saved Antigravity history. */
  startedAt: string | null;
  antigravity?: true;
  native?: true;
  cwd?: string;
  workspacePaths?: string[];
}

interface SourceLayout {
  name: "pi" | "claude";
  base(home: string): string;
  /** Name of the project directory the agent uses for a working directory. */
  directoryFor(cwd: string): string;
  matchesProject(directory: string, project: string): boolean;
}

const LAYOUTS: SourceLayout[] = [
  {
    name: "pi",
    base: (home) => join(home, ".pi", "agent", "sessions"),
    // Pi names a project directory after the working directory, with `/` as `-`.
    directoryFor: (cwd) => `--${resolve(cwd).replace(/^\/+/, "").replace(/\//g, "-")}--`,
    matchesProject: (directory, project) => directory.endsWith(`-${project}--`),
  },
  {
    name: "claude",
    base: (home) => join(home, ".claude", "projects"),
    // Claude Code replaces every character that is not a letter or digit with `-`.
    directoryFor: (cwd) => resolve(cwd).replace(/[^A-Za-z0-9]/g, "-"),
    matchesProject: (directory, project) => directory.endsWith(`-${project.replace(/[^A-Za-z0-9]/g, "-")}`),
  },
];

const PI_FILENAME_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z_/;
const FIRST_TIMESTAMP = /"timestamp":\s*"(\d{4}-\d{2}-\d{2}T[^"]+)"/;

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then((info) => info.isDirectory()).catch(() => false);
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then((info) => info.isFile()).catch(() => false);
}

/**
 * A Pi filename states when the session started. Other files state it in
 * their first entries, and the modification time is the last resort.
 */
async function startTime(path: string, filename: string): Promise<string> {
  const named = PI_FILENAME_TIME.exec(filename);
  if (named !== null) return `${named[1]}T${named[2]}:${named[3]}:${named[4]}.${named[5]}Z`;
  const handle = await open(path, "r").catch(() => undefined);
  if (handle !== undefined) {
    try {
      const buffer = Buffer.alloc(64 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const match = FIRST_TIMESTAMP.exec(buffer.subarray(0, bytesRead).toString("utf8"));
      if (match !== null) return match[1]!;
    } finally {
      await handle.close();
    }
  }
  const info = await stat(path).catch(() => undefined);
  return new Date(info?.mtimeMs ?? 0).toISOString();
}

async function firstEntry(path: string): Promise<unknown> {
  const stream = createReadStream(path);
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      return JSON.parse(line) as unknown;
    }
  } catch { /* Not a readable JSONL header. */ }
  finally { lines.close(); stream.destroy(); }
  return undefined;
}

async function codexHeader(path: string): Promise<Record<string, unknown> | undefined> {
  const entry = await firstEntry(path);
  return isObject(entry) && entry.type === "session_meta" && isObject(entry.payload) ? entry.payload : undefined;
}

async function codexFiles(home: string, options: ResolveSessionsOptions, localOnly = false): Promise<string[]> {
  const base = join((options.env ?? process.env).CODEX_HOME ?? join(home, ".codex"), "sessions");
  const found: string[] = [];
  const walk = async (directory: string, depth: number): Promise<void> => {
    for (const item of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const path = join(directory, item.name);
      if (item.isDirectory() && depth < 3) await walk(path, depth + 1);
      else if (item.isFile() && item.name.startsWith("rollout-") && item.name.endsWith(".jsonl")) {
        const header = await codexHeader(path);
        if (!header || typeof header.cwd !== "string") continue;
        if (options.project !== undefined && !(header.cwd === options.project || header.cwd.endsWith(`/${options.project}`))) continue;
        found.push(path);
      }
    }
  };
  await walk(base, 0);
  if (options.project !== undefined || !localOnly) return found;
  const cwd = resolve(options.cwd ?? process.cwd());
  const local: string[] = [];
  for (const path of found) if ((await codexHeader(path))?.cwd === cwd) local.push(path);
  return local;
}

async function legacyCandidate(path: string): Promise<Candidate> {
  const filename = basename(path);
  return { path, filename, id: sessionIdFromFilename(filename) ?? /([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/.exec(filename)?.[1] ?? filename.replace(/\.jsonl$/, ""), startedAt: await startTime(path, filename) };
}

async function antigravityCandidate(path: string): Promise<Candidate | undefined> {
  const first = await firstEntry(path);
  if (!isAntigravityHeader(first)) return undefined;
  // Recognized captures reach analysis even when validation will fail there.
  const timestamp = typeof first.timestamp === "string" ? Date.parse(first.timestamp) : NaN;
  return {
    path, filename: basename(path), antigravity: true, id: typeof first.id === "string" ? first.id : undefined,
    startedAt: Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString(),
    ...(typeof first.cwd === "string" ? { cwd: first.cwd } : {}),
    ...(Array.isArray(first.workspacePaths) ? { workspacePaths: first.workspacePaths.filter((path): path is string => typeof path === "string") } : {}),
  };
}

type CandidateReader = (path: string) => Promise<Candidate | undefined>;

async function candidatesIn(directories: string[], read: CandidateReader = legacyCandidate): Promise<Candidate[]> {
  const found: Candidate[] = [];
  const add = async (path: string) => {
    const entry = await read(path);
    if (entry !== undefined) found.push(entry);
  };
  for (const directory of directories) {
    if (await isFile(directory)) { await add(directory); continue; }
    const names = (await readdir(directory).catch(() => [] as string[])).filter((name) => name.endsWith(".jsonl"));
    for (const name of names) {
      const path = join(directory, name);
      const info = await stat(path).catch(() => undefined);
      if (info === undefined || !info.isFile() || info.size === 0) continue;
      await add(path);
    }
  }
  return found.sort(byStart);
}

function byStart(left: Candidate, right: Candidate): number {
  const a = left.startedAt ?? "";
  const b = right.startedAt ?? "";
  return a < b ? -1 : a > b ? 1 : left.path.localeCompare(right.path);
}

export function antigravityMatchesProject(path: string | undefined, project: string): boolean {
  if (!path || !project) return false;
  const wanted = normalize(project).replace(/[\\/]+$/, "");
  const workspace = normalize(path).replace(/[\\/]+$/, "");
  return workspace === wanted || workspace.startsWith(`${wanted}${sep}`) ||
    workspace.endsWith(`${sep}${wanted}`) || workspace.split(sep).includes(wanted);
}

function readFlatCandidate(source: SourceSelection, project?: string): CandidateReader {
  return async path => {
    const capture = await antigravityCandidate(path);
    if (capture === undefined) return source === "antigravity" ? undefined : legacyCandidate(path);
    if (source !== "antigravity" && source !== "all") return undefined;
    if (project !== undefined && ![capture.cwd, ...capture.workspacePaths ?? []].some(path => antigravityMatchesProject(path, project))) return undefined;
    return capture;
  };
}

async function antigravityCaptures(home: string, project: string | undefined): Promise<Candidate[]> {
  return candidatesIn([antigravityCaptureRoot(home)], readFlatCandidate("antigravity", project));
}

async function nativeCandidates(home: string, onIssue: (issue: AntigravityNativeIssue) => void): Promise<Candidate[]> {
  try {
    const { sessions, issues } = await inventoryAntigravityProfiles(home);
    for (const { issue } of issues) onIssue(issue);
    return sessions.map(({ id, dataRoot, timestamp, updatedAt, cwd, workspacePaths }) => ({
      path: antigravityLocator(dataRoot, id), filename: id, id, antigravity: true, native: true,
      startedAt: timestamp ?? updatedAt ?? null,
      ...(cwd === undefined ? {} : { cwd }),
      ...(workspacePaths === undefined ? {} : { workspacePaths }),
    }));
  } catch (error) {
    onIssue({ path: home, message: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

async function projectDirectories(home: string, layouts: SourceLayout[]): Promise<string[]> {
  const directories: string[] = [];
  for (const layout of layouts) {
    const names = await readdir(layout.base(home)).catch(() => [] as string[]);
    directories.push(...names.sort().map((name) => join(layout.base(home), name)));
  }
  return directories;
}

function layoutsFor(source: SourceSelection): SourceLayout[] {
  return LAYOUTS.filter((layout) => source === "all" || layout.name === source);
}

interface Roots {
  directories: string[];
  antigravity?: Candidate[];
  read?: CandidateReader;
  /** Further candidates to search when an id matches no local session. */
  widen?: () => Promise<Candidate[]>;
  /** Set when no session matched the working directory and every project of the source is used instead. */
  fallback?: string;
}

async function rootCandidates(roots: Roots): Promise<Candidate[]> {
  return [...await candidatesIn(roots.directories, roots.read), ...(roots.antigravity ?? [])].sort(byStart);
}

function flatReader(options: ResolveSessionsOptions, source: SourceSelection): CandidateReader {
  const env = options.env ?? process.env;
  return readFlatCandidate(options.source === undefined && source !== "all" && env.DVDST_SOURCE === undefined ? "all" : source, options.project);
}

async function sessionRoots(options: ResolveSessionsOptions, home: string, source: SourceSelection, saved: () => Promise<Candidate[]>): Promise<Roots> {
  const env = options.env ?? process.env;
  if (options.root !== undefined) {
    if (!(await isDirectory(options.root))) throw new SessionResolveError(`--root ${options.root} is not a directory`);
    return { directories: [options.root], read: flatReader(options, source) };
  }
  const layouts = layoutsFor(source);
  const findAntigravity = source === "antigravity" || source === "all";
  const configured = env.DVDST_SESSION_ROOT;
  if (options.project === undefined && configured !== undefined && configured.length > 0) {
    return { directories: [configured], read: flatReader(options, source) };
  }
  const antigravity = findAntigravity ? await saved() : [];
  const codex = source === "codex" || source === "all" ? await codexFiles(home, options, true) : [];
  if (options.project !== undefined) {
    const wanted = options.project;
    const matches: string[] = [...codex];
    for (const layout of layouts) {
      const names = await readdir(layout.base(home)).catch(() => [] as string[]);
      matches.push(...names.sort().filter((name) => layout.matchesProject(name, wanted)).map((name) => join(layout.base(home), name)));
    }
    if (matches.length === 0 && antigravity.length === 0) {
      const bases = layouts.map(layout => layout.base(home));
      if (source === "all" || source === "codex") bases.push(join(env.CODEX_HOME ?? join(home, ".codex"), "sessions"));
      if (findAntigravity) bases.push(antigravityCaptureRoot(home), ...(options.nativeAntigravity ? ["local Antigravity profiles"] : []));
      throw new SessionResolveError(`--project ${wanted} matches no sessions under ${bases.join(" or ")}`);
    }
    return { directories: matches, antigravity };
  }
  const cwd = options.cwd ?? process.cwd();
  const forCwd: string[] = [];
  for (const layout of layouts) {
    const directory = join(layout.base(home), layout.directoryFor(cwd));
    if (await isDirectory(directory)) forCwd.push(directory);
  }
  const localAntigravity = antigravity.filter(entry => [entry.cwd, ...entry.workspacePaths ?? []].includes(resolve(cwd)));
  if (forCwd.length > 0 || codex.length > 0 || localAntigravity.length > 0) {
    return { directories: [...forCwd, ...codex], antigravity: localAntigravity, ...(findAntigravity ? { widen: async () => antigravity } : {}) };
  }
  return {
    directories: [...await projectDirectories(home, layouts), ...(source === "codex" || source === "all" ? await codexFiles(home, options) : [])],
    antigravity,
    fallback: `no ${source === "all" ? "pi, claude, codex, or antigravity" : source} sessions recorded for the working directory ${resolve(cwd)}; selecting from every project instead. Pass --project <name> or --root <dir> to choose, or run from the project directory.`,
  };
}

function sinceKey(since: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(since)) throw new SessionResolveError(`--since ${since} must start with a YYYY-MM-DD date`);
  return since;
}

function matchesSpec(entry: Candidate, spec: string): boolean {
  if (entry.native && entry.id?.toLowerCase().startsWith(spec.toLowerCase())) return true;
  return entry.filename.startsWith(spec) || entry.id?.startsWith(spec) === true || (entry.antigravity === true && entry.startedAt?.startsWith(spec) === true);
}

async function resolveSpec(spec: string, roots: Roots, notice: (message: string) => void, read: CandidateReader, options: ResolveSessionsOptions): Promise<Candidate[]> {
  if (await isFile(spec)) return [await antigravityCandidate(spec) ?? await legacyCandidate(spec)];
  if (await isDirectory(spec)) return candidatesIn([spec], read);
  const native = options.nativeAntigravity ? parseAntigravityLocator(spec) : undefined;
  if (native !== undefined) {
    const metadata = options.since === undefined ? undefined : (await enumerateAntigravitySessions(native.dataRoot, native.id)).sessions[0];
    return [{ path: spec, filename: native.id, id: native.id, antigravity: true, native: true, startedAt: metadata?.timestamp ?? metadata?.updatedAt ?? null }];
  }

  if (spec === "latest") {
    if (roots.fallback !== undefined) notice(roots.fallback);
    const newest = (await rootCandidates(roots)).at(-1);
    if (newest === undefined) throw new SessionResolveError("No session files match the selected source and scope");
    return [newest];
  }
  // An id names one session whichever agent wrote it, so the lookup covers
  // every source: first the projects of the working directory, then all of them.
  let found = (await rootCandidates(roots)).filter((entry) => matchesSpec(entry, spec));
  if (found.length === 0 && roots.widen !== undefined) {
    found = (await roots.widen()).filter((entry) => matchesSpec(entry, spec));
  }
  if (found.length === 1) return found;
  if (found.length === 0) {
    throw new SessionResolveError(
      `No session matches ${JSON.stringify(spec)}. Pass a session file, a directory, a session id or id prefix, a timestamp prefix, or "latest". Use --root <dir> or --project <name> to choose where to look, and --source to choose an agent.`,
    );
  }
  const shown = found.slice(-5).map((entry) => `  ${entry.native ? entry.path : entry.filename}`).join("\n");
  const hint = found.some(entry => entry.native) ? "use a longer prefix or specify the exact file path or saved Antigravity locator" : "use a longer prefix";
  throw new SessionResolveError(`${JSON.stringify(spec)} matches ${found.length} sessions; ${hint}. Newest matches:\n${shown}`);
}

function selectedSource(options: ResolveSessionsOptions): SourceSelection {
  const value = options.source ?? (options.env ?? process.env).DVDST_SOURCE ?? "pi";
  if (value !== "all" && !(SESSION_SOURCES as readonly string[]).includes(value)) throw new SessionResolveError(`--source must be pi, claude, codex, antigravity, or all, not ${JSON.stringify(value)}`);
  return value as SourceSelection;
}

/**
 * Resolves session specs to file paths or enabled native locators, oldest first.
 *
 * Every command that reads a session accepts the same specs, so a caller can
 * pass whatever it has: `$PI_SESSION_FILE`, an id copied from a log, or
 * `latest`. With no spec, `--last` and `--since` select from the session
 * directory, and `PI_SESSION_FILE` names the current session. `latest`,
 * `--last`, and `--since` select from one agent's sessions unless `--source
 * all` is given; an id is looked up across every agent.
 */
export async function resolveSessions(options: ResolveSessionsOptions): Promise<string[]> {
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const source = selectedSource(options);
  const notice = options.onNotice ?? ((message: string) => { process.stderr.write(`dvdst: ${message}\n`); });
  const onIssue = (issue: AntigravityNativeIssue) => {
    notice(`could not inventory ${issue.path}: ${issue.message}`);
    options.onDiscoveryIssue?.(issue);
  };
  let savedCandidates: Promise<Candidate[]> | undefined;
  const saved = () => savedCandidates ??= Promise.all([
    antigravityCaptures(home, options.project),
    options.nativeAntigravity ? nativeCandidates(home, onIssue) : [],
  ]).then(([captures, native]) => {
    const project = options.project;
    const inScope = project === undefined ? native : native.filter(entry =>
      [entry.cwd, ...entry.workspacePaths ?? []].some(path => antigravityMatchesProject(path, project)));
    return [...captures, ...inScope];
  });
  const selecting = options.last !== undefined || options.since !== undefined || options.root !== undefined || options.project !== undefined || options.source !== undefined;
  if (options.last !== undefined && (!Number.isSafeInteger(options.last) || options.last < 1)) {
    throw new SessionResolveError("--last must be a whole number of at least 1");
  }

  let candidates: Candidate[];
  if (options.specs.length > 0) {
    const paths = await Promise.all(options.specs.map(async spec => await isFile(spec) || await isDirectory(spec) || (options.nativeAntigravity === true && parseAntigravityLocator(spec) !== undefined)));
    const needsIdLookup = options.specs.some((spec, i) => spec !== "latest" && !paths[i]);
    const roots: Roots = paths.every(Boolean) ? { directories: [] } : await sessionRoots(options, home, source, saved);
    const explicit = options.root !== undefined || options.project !== undefined || options.source !== undefined;
    // `latest` stays inside the selected source; an id search may cross sources.
    const idRoots: Roots = explicit || !needsIdLookup ? roots : {
      ...(await sessionRoots(options, home, "all", saved)),
      widen: async () => rootCandidates({
        directories: [...await projectDirectories(home, LAYOUTS), ...await codexFiles(home, options)],
        antigravity: await saved(),
      }),
    };
    const read = flatReader(options, source);
    const seen = new Set<string>();
    candidates = [];
    for (const spec of options.specs) {
      for (const entry of await resolveSpec(spec, spec === "latest" ? roots : idRoots, notice, read, options)) {
        if (!seen.has(entry.path)) {
          seen.add(entry.path);
          candidates.push(entry);
        }
      }
    }
  } else if (selecting) {
    const roots = await sessionRoots(options, home, source, saved);
    if (roots.fallback !== undefined) notice(roots.fallback);
    candidates = await rootCandidates(roots);
  } else {
    const current = env.PI_SESSION_FILE;
    if (current === undefined || current.length === 0) {
      throw new SessionResolveError('No session given. Pass a session file, id, id prefix, or "latest", or select several with --last <n> or --since <date>.');
    }
    return [current];
  }

  if (options.since !== undefined) {
    const key = sinceKey(options.since);
    const timestamp = Date.parse(key);
    const captureKey = Number.isNaN(timestamp) ? key : new Date(timestamp).toISOString();
    candidates = candidates.filter((entry) => entry.startedAt !== null && entry.startedAt >= (entry.antigravity ? captureKey : key));
  }
  if (options.last !== undefined) candidates = candidates.slice(-options.last);
  return candidates.map((entry) => entry.path);
}

/** Resolves a spec that must name exactly one session. */
export async function resolveSession(spec: string | undefined, options: Omit<ResolveSessionsOptions, "specs"> = {}): Promise<string> {
  const paths = await resolveSessions({ ...options, specs: spec === undefined ? [] : [spec] });
  if (paths.length !== 1) {
    throw new SessionResolveError(`Expected one session, but ${JSON.stringify(spec ?? "")} resolves to ${paths.length}. Name one session file or id.`);
  }
  return paths[0]!;
}

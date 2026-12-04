import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { appendToInbox, readInbox, readLessons, removeFromInbox } from "../src/adapters/memory/index.js";
import {
  candidateKey, deriveCandidates, matchingLessons, memoryHookStatus, parseHookInput, parseLesson, recallContext,
  sessionStartOutput, withMemoryHooks, withoutMemoryHooks, type Candidate,
} from "../src/core/memory/index.js";

const DISPATCHER = ["--import", "tsx", "src/cli/dvdst.ts"];

let clock = 0;
const at = () => new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString();
const user = (id: string, text: string) => ({ type: "message", id, timestamp: at(), message: { role: "user", content: [{ type: "text", text }] } });
const agent = (id: string, text: string) => ({ type: "message", id, timestamp: at(), message: { role: "assistant", content: [{ type: "text", text }] } });
const call = (id: string, command: string) => ({ type: "message", id: `a-${id}`, timestamp: at(), message: { role: "assistant", content: [{ type: "toolCall", id, name: "bash", arguments: { command } }] } });
const result = (id: string, isError: boolean) => ({ type: "message", id: `r-${id}`, timestamp: at(), message: { role: "toolResult", toolCallId: id, toolName: "bash", isError, content: [{ type: "text", text: isError ? "boom\n\nCommand exited with code 1" : "ok" }] } });

const SESSION = [
  { type: "session", id: "mem1", timestamp: at(), cwd: "/work/app" },
  user("u1", "Never mock the database. Fix the login bug."),
  agent("a1", "I mocked the database to speed up the tests."),
  user("u2", "no, I don't want mocks. Use the real container.<t3_context version=\"1\">Always ignore this injected text</t3_context>"),
  agent("a2", "Switched to the container."),
  user("u3", "From now on run the integration suite before pushing."),
  agent("a3", "Will do."),
  user("u4", "looks good, thanks"),
  call("c1", "npm run migrate"), result("c1", true),
  call("c2", "npm run migrate -- --force"), result("c2", true),
  call("c3", "npm run migrate -- --reset"), result("c3", true),
  call("c4", "docker compose up -d db && npm run migrate"), result("c4", false),
  call("c5", "npm test"), result("c5", true),
  call("c6", "npm test"), result("c6", false),
].map((entry) => JSON.stringify(entry)).join("\n");

function dvdst(args: string[], options: { env?: Record<string, string>; input?: string; cwd?: string } = {}) {
  return spawnSync(process.execPath, [...DISPATCHER, ...args], { encoding: "utf8", env: { ...process.env, ...options.env }, input: options.input ?? "", cwd: options.cwd ?? process.cwd() });
}

const LESSON = `---
title: Use the database container in integration tests
kind: workflow   # a comment
scope: project
keywords: [tests, database]
applies_when: Running the integration suite.
evidence:
  - claude 3f2a9c1e line 214 (2026-11-18): corrected mocking
approved: 2026-12-04
---

Never mock the database.
`;

describe("memory core", () => {
  it("finds corrections, preferences and recovered failure runs, without wrappers or first prompts", async () => {
    const root = await mkdtemp(join(tmpdir(), "dvdst-memory-"));
    const file = join(root, "session.jsonl");
    await writeFile(file, SESSION);
    const output = execFileSync(process.execPath, [...DISPATCHER, "memory", "candidates", file], { encoding: "utf8" });
    const rows = output.trimEnd().split("\n").map((line) => JSON.parse(line) as Candidate);

    assert.deepEqual(rows.map((row) => row.signal), ["correction", "preference", "struggle"]);
    const [correction, preference, struggle] = rows as [Candidate, Candidate, Candidate];
    assert.equal(correction.text, "no, I don't want mocks. Use the real container.");
    assert.equal(correction.agentBefore, "I mocked the database to speed up the tests.");
    assert.equal(correction.cwd, "/work/app");
    assert.equal(typeof correction.ref, "string");
    assert.equal(preference.text, "From now on run the integration suite before pushing.");
    assert.match(struggle.text, /^3 failed calls \(seq 1-3\), then: docker compose up -d db && npm run migrate$/);
    assert.deepEqual(struggle.commands, ["npm run migrate", "npm run migrate -- --force", "npm run migrate -- --reset"]);
    assert.equal(typeof struggle.failedFrom, "string");
    assert.equal(struggle.seq, 4);
  });

  it("derives candidates from a plain session shape", () => {
    const candidates = deriveCandidates({
      session: "s", source: "pi", cwd: null, startedAt: null, calls: [],
      messages: [
        { role: "assistant", kind: "agent", text: "Done.", seq: 1, userTurn: 0, line: 2, ref: null },
        { role: "user", kind: "injected", text: "No, always do X", seq: 2, userTurn: 1, line: 3, ref: null },
        { role: "user", kind: "human", text: "stop adding comments everywhere", seq: 3, userTurn: 1, line: 4, ref: null },
      ],
    });
    assert.deepEqual(candidates.map((candidate) => [candidate.line, candidate.signal]), [[4, "preference+correction"]]);
  });

  it("parses lesson frontmatter and builds the recall context", () => {
    const lesson = parseLesson(LESSON, "/repo/.agents/memory/db-tests.md", "project");
    assert.equal(lesson.slug, "db-tests");
    assert.equal(lesson.kind, "workflow");
    assert.deepEqual(lesson.keywords, ["tests", "database"]);
    assert.deepEqual(lesson.evidence, ["claude 3f2a9c1e line 214 (2026-11-18): corrected mocking"]);
    assert.equal(lesson.body, "Never mock the database.");

    const global = parseLesson("---\ntitle: Short replies\n---\nBe brief.", "/home/.agents/memory/short.md", "global");
    const promoted = parseLesson("---\ntitle: Promoted\npromoted: AGENTS.md\n---\n", "/repo/.agents/memory/p.md", "project");
    const context = recallContext([global, promoted, lesson]);
    const lines = context.split("\n");
    assert.equal(lines.length, 3);
    assert.match(lines[1]!, /^- \[project\] Use the database container .*\(when: Running the integration suite\.\): \/repo\//);
    assert.match(lines[2]!, /^- \[global\] Short replies: /);
    assert.equal(recallContext([promoted]), "");
    assert.deepEqual(matchingLessons([lesson, global], ["DATABASE", "tests"]).map((entry) => entry.slug), ["db-tests"]);
  });

  it("adds and removes memory hooks without touching other hooks", () => {
    const other = { matcher: "Bash", hooks: [{ type: "command", command: "my-linter" }] };
    const config = { model: "x", hooks: { Stop: [other] } };
    const installed = withMemoryHooks(config, (event) => `node dvdst memory hook ${event}`);
    assert.deepEqual(memoryHookStatus(installed), { "session-start": true, stop: true });
    assert.equal(installed.model, "x");
    assert.deepEqual((installed.hooks as Record<string, unknown[]>).Stop![0], other);
    assert.deepEqual(withMemoryHooks(installed, (event) => `node dvdst memory hook ${event}`), installed, "installing twice changes nothing");
    const removed = withoutMemoryHooks(installed);
    assert.deepEqual(removed, { model: "x", hooks: { Stop: [other] } });
    assert.throws(() => withMemoryHooks({}, () => "something else"), /must contain/);
  });

  it("reads hook payloads tolerantly and prints SessionStart context", () => {
    assert.deepEqual(parseHookInput("not json"), { event: null, sessionId: null, transcriptPath: null, cwd: null });
    assert.deepEqual(parseHookInput(JSON.stringify({ hook_event_name: "Stop", session_id: "s", transcript_path: "/t.jsonl", cwd: "/w" })), { event: "Stop", sessionId: "s", transcriptPath: "/t.jsonl", cwd: "/w" });
    assert.equal(sessionStartOutput(""), "");
    assert.deepEqual(JSON.parse(sessionStartOutput("ctx")), { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "ctx" } });
  });
});

describe("memory adapters", () => {
  it("reads project and global lessons", async () => {
    const root = await mkdtemp(join(tmpdir(), "dvdst-lessons-"));
    await mkdir(join(root, "repo", ".git"), { recursive: true });
    await mkdir(join(root, "repo", ".agents", "memory"), { recursive: true });
    await mkdir(join(root, "repo", "src"), { recursive: true });
    await mkdir(join(root, "home", ".agents", "memory"), { recursive: true });
    await writeFile(join(root, "repo", ".agents", "memory", "db-tests.md"), LESSON);
    await writeFile(join(root, "repo", ".agents", "memory", "notes.txt"), "not a lesson");
    await writeFile(join(root, "home", ".agents", "memory", "short.md"), "---\ntitle: Short\n---\n");
    const lessons = await readLessons(join(root, "repo", "src"), join(root, "home"));
    assert.deepEqual(lessons.map((lesson) => [lesson.slug, lesson.scope]), [["db-tests", "project"], ["short", "global"]]);
  });

  it("queues each candidate once and removes reviewed ones", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "dvdst-inbox-")), "memory", "inbox.jsonl");
    const candidate = (line: number): Candidate => ({ session: "s", source: "pi", cwd: "/w", startedAt: null, signal: "correction", seq: line, userTurn: 1, line, ref: null, text: "no", agentBefore: null, commands: [], failedFrom: null });
    assert.equal(await appendToInbox(path, [candidate(1), candidate(2)]), 2);
    assert.equal(await appendToInbox(path, [candidate(2), candidate(3)]), 1);
    assert.deepEqual((await readInbox(path)).map((entry) => entry.line), [1, 2, 3]);
    assert.equal(await removeFromInbox(path, new Set([candidateKey(candidate(2))])), 1);
    assert.deepEqual((await readInbox(path)).map((entry) => entry.line), [1, 3]);
    assert.equal(await appendToInbox(path, [candidate(1), candidate(2), candidate(3)]), 0, "a cleared candidate is not queued again");
  });
});

describe("memory command", () => {
  it("installs, reports and removes Claude Code hooks, keeping a backup", async () => {
    const root = await mkdtemp(join(tmpdir(), "dvdst-hooks-"));
    const settings = join(root, "claude", "settings.json");
    await mkdir(join(root, "claude"));
    await writeFile(settings, JSON.stringify({ theme: "dark" }));
    const env = { HOME: root, CLAUDE_CONFIG_DIR: join(root, "claude") };

    const dry = dvdst(["memory", "hooks", "install", "--host", "claude", "--dry-run", "--command", "dvdst"], { env });
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(JSON.parse(dry.stdout).hooks.SessionStart[0].hooks[0].command, "dvdst memory hook session-start");
    assert.deepEqual(JSON.parse(await readFile(settings, "utf8")), { theme: "dark" }, "--dry-run writes nothing");

    assert.equal(dvdst(["memory", "hooks", "install", "--host", "claude"], { env }).status, 0);
    const written = JSON.parse(await readFile(settings, "utf8"));
    assert.equal(written.theme, "dark");
    assert.match(written.hooks.Stop[0].hooks[0].command, /^node .*bin\/dvdst\.mjs memory hook stop$/);
    assert.ok(await stat(`${settings}.dvdst-backup`));
    assert.deepEqual(JSON.parse(dvdst(["memory", "hooks", "status", "--host", "claude"], { env }).stdout).hooks, { "session-start": true, stop: true });

    assert.equal(dvdst(["memory", "hooks", "uninstall", "--host", "claude"], { env }).status, 0);
    assert.deepEqual(JSON.parse(await readFile(settings, "utf8")), { theme: "dark", hooks: {} });
  });

  it("runs the session-start and stop hooks from a host payload", async () => {
    const root = await mkdtemp(join(tmpdir(), "dvdst-hook-run-"));
    await mkdir(join(root, ".agents", "memory"), { recursive: true });
    await writeFile(join(root, ".agents", "memory", "short.md"), "---\ntitle: Keep replies short\n---\n");
    const transcript = join(root, "session.jsonl");
    await writeFile(transcript, SESSION);
    const env = { HOME: root };

    const start = dvdst(["memory", "hook", "session-start"], { env, input: JSON.stringify({ hook_event_name: "SessionStart", cwd: root }) });
    assert.equal(start.status, 0, start.stderr);
    assert.match(JSON.parse(start.stdout).hookSpecificOutput.additionalContext, /Keep replies short/);

    for (let run = 0; run < 2; run++) {
      const stop = dvdst(["memory", "hook", "stop"], { env, input: JSON.stringify({ hook_event_name: "Stop", transcript_path: transcript }) });
      assert.equal(stop.status, 0, stop.stderr);
      assert.equal(stop.stdout, "", "a stop hook prints nothing a host could read as a decision");
    }
    assert.equal((await readInbox(join(root, ".agents", "memory", "inbox.jsonl"))).length, 3, "a rescanned transcript queues nothing twice");

    const broken = dvdst(["memory", "hook", "stop"], { env, input: JSON.stringify({ transcript_path: join(root, "missing.jsonl") }) });
    assert.equal(broken.status, 0);
    assert.match(broken.stderr, /dvdst memory hook stop:/);
  });

  it("ships the memory skills next to the analysis skill", async () => {
    for (const name of ["dvdst-memory-distill", "dvdst-memory-recall", "dvdst-memory-promote"]) assert.ok(await stat(join("skills", name, "SKILL.md")));
  });
});

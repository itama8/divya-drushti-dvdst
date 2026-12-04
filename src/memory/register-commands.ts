import { defineCommand } from "../app/commands.js";
import { MEMORY_OPTIONS } from "./options.js";

defineCommand("memory", {
  script: "../memory/cli.ts",
  summary: "lesson candidates, recall, inbox, and session hooks for reviewed memory",
  group: "memory",
  sessionSources: ["pi", "claude", "codex", "antigravity"],
  effects: [
    { kind: "file-write", when: "candidates --inbox and the stop hook append to ~/.agents/memory/inbox.jsonl; inbox --clear rewrites it." },
    { kind: "file-write", when: "hooks install/uninstall without --dry-run replace the host's user hook file, keeping <file>.dvdst-backup." },
  ],
  options: MEMORY_OPTIONS,
  positionals: { name: "subcommand-and-arguments", min: 1, description: "candidates [sessions...] | recall | inbox | hook <session-start|stop> | hooks <install|uninstall|status>." },
  constraints: [
    "--host is required by hooks. hook reads the host's JSON payload on stdin and always exits 0.",
    "Session selection options apply to candidates only.",
  ],
  limitations: [
    "Candidates are literal, English-only matches: leads to read, not lessons. They do not show the agent complied or the user accepted the result.",
    "Hook output follows the Claude Code SessionStart contract; Codex is assumed to accept the same shape.",
  ],
  examples: [["memory", "candidates", "--source", "all", "--last", "5"], ["memory", "recall", "--format", "json"], ["memory", "hooks", "status", "--host", "claude"]],
  output: { formats: ["jsonl", "json", "tsv", "text"], defaultFormat: "jsonl", shape: "candidates/inbox: candidate rows. recall: context text, or lesson objects with --format json. hook session-start: the host's additionalContext JSON. hooks: status object or the hook file.", schema: null },
  requiredOptions: [],
});

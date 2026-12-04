import { CLI_OPTIONS } from "../cli/command-options.js";
import type { CatalogOption } from "../app/commands.js";

const { root, project, last, since, source, config, help } = CLI_OPTIONS.analysis;
const selection = { root, project, last, since, source, config, help };

export const MEMORY_OPTIONS = {
  ...selection,
  format: { type: "string", description: "Output encoding. candidates and inbox: jsonl, json, tsv. recall: text, json.", choices: ["jsonl", "json", "tsv", "text"], defaultDescription: "jsonl for candidates and inbox, text for recall." },
  inbox: { type: "boolean", description: "candidates: append new candidates to the inbox instead of printing them.", default: false },
  cwd: { type: "string", description: "recall, inbox: directory whose project lessons or candidates to use.", defaultDescription: "The working directory." },
  query: { type: "string", description: "recall: space-separated terms a lesson must all contain." },
  all: { type: "boolean", description: "inbox: candidates of every project, not only the one --cwd is in.", default: false },
  clear: { type: "boolean", description: "inbox: remove the selected candidates after printing them.", default: false },
  host: { type: "string", description: "hooks: agent whose user-level hook file to change or read.", choices: ["claude", "codex"] },
  "dry-run": { type: "boolean", description: "hooks install, uninstall: print the resulting hook file instead of writing it.", default: false },
  command: { type: "string", description: "hooks install: command that runs dvdst, placed before `memory hook <event>`.", defaultDescription: "node from PATH and the absolute path of this checkout's bin/dvdst.mjs." },
} satisfies Record<string, CatalogOption>;

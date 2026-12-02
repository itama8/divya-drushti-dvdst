import type { AntigravityNativeIssue } from "../sources/antigravity-native.js";
import { emitQuery, queryFields, queryFormat } from "./query-output.js";
import { CLI_OPTIONS, parserOptions, CONVERSATION_ALLOWED } from "./command-options.js";
import { parseArgs } from "node:util";
import { loadConversation, listMessages, readMessage, searchConversation, validateRoles, type RoleSelection, type SearchScope } from "../analysis/conversation.js";
import { MESSAGES_SCHEMA, SEARCH_SCHEMA } from "../analysis/conversation-schema.js";
import { integerOption } from "../analysis/read-call.js";
import { parseKinds } from "../analysis/message-kind.js";
import { resolveSessions, type SourceSelection } from "../pi/resolve-sessions.js";
import { guardStdout } from "./stdout.js";

guardStdout();

function help() {
  console.error("Usage: dvdst messages [session...] [--role user,assistant|all] [--kind kinds] [--nonempty] [--limit rows] [--offset rows] [--text-limit chars | --full]");
  console.error("       dvdst search [session...] --query <literal> [--in messages|commands|results|all] [--ignore-case] [--role roles] [--kind kinds]");
  console.error("       Both accept --source pi|claude|codex|antigravity|all, --project <name>, --root <dir>, --last <n>, --since <date>,");
  console.error("                   --fields <names>, --limit <rows>, --offset <rows>, --text-limit <chars>, --full, --format jsonl|json|tsv, --page.");
  console.error("       Output: jsonl (default) is one row per line; --format json is a bare JSON array of rows; --page is one JSON envelope");
  console.error("       object {schemaVersion, rows, matched, offset, returned, nextOffset, complete, selectedSources, readSources, failedSources}.");
  console.error("       Default: 20 rows, 240 chars per excerpt. An --offset at or past the matched rows prints a stderr notice (stdout stays data).");
  console.error("       --nonempty (messages) skips thinking-only and tool-call-only messages; seq keeps the full canonical numbering.");
  console.error("       --kind keeps human,injected,skill-expansion,notification,agent,tool,unknown messages (search: by enclosing message).");
  console.error("       --full returns complete text (totalChars, truncated: false) instead of a --text-limit prefix (1-4096).");
  console.error("       dvdst message <session> --seq <n> [--source <agent>] [--project <name>] [--before <n>] [--after <n>] [--limit chars] [--text-offset <n>]");
  console.error("       dvdst message --ref <messageRef> [--before <n>] [--after <n>] [--limit chars] [--text-offset <n>]");
  console.error("       message returns one JSON object {schemaVersion, source, session, path, fingerprint, anchorSeq, messages, beforeRef, afterRef};");
  console.error("       the anchor and neighbors are messages rows under messages (anchor: seq === anchorSeq). Run dvdst schema message.");
  console.error("       Default: 2 neighbors each side, 2000 chars per message; --text-offset applies to the anchor only.");
  console.error("       message --ref also accepts a call ref to anchor at the requesting assistant message.");
  console.error("Run dvdst schema messages, dvdst schema search, or dvdst schema message for output fields.");
}

async function main() {
  const command = process.argv[2];
  if (!["messages", "search", "message"].includes(command ?? "")) throw new Error("Expected messages, search, or message.");
  const { values, positionals } = parseArgs({ args: process.argv.slice(3), allowPositionals: true, options: parserOptions(CLI_OPTIONS.conversation) });
  if (values.help) { help(); return; }
  const allowed = new Set<string>(CONVERSATION_ALLOWED[command as keyof typeof CONVERSATION_ALLOWED]);
  for (const name of Object.keys(values)) if (!allowed.has(name)) throw new Error(`--${name} does not apply to ${command}. Run dvdst ${command} --help.`);

  if (command === "message") {
    if (positionals.length > 1) throw new Error("Expected at most one session. Run dvdst message --help.");
    if (values.format !== undefined && values.format !== "json") throw new Error("message supports --format json only.");
    const result = await readMessage({
      ...(values.source !== undefined || values.project !== undefined || values.root !== undefined ? { selection: {
        ...(values.source === undefined ? {} : { source: values.source as SourceSelection }),
        ...(values.project === undefined ? {} : { project: values.project }),
        ...(values.root === undefined ? {} : { root: values.root }),
      } } : {}),
      ...(positionals[0] === undefined ? {} : { session: positionals[0] }),
      ...(values.ref === undefined ? {} : { ref: values.ref }),
      ...(values.seq === undefined ? {} : { seq: integerOption(values.seq, "--seq", 1)! }),
      ...(values.before === undefined ? {} : { before: integerOption(values.before, "--before", 0, 10)! }),
      ...(values.after === undefined ? {} : { after: integerOption(values.after, "--after", 0, 10)! }),
      ...(values.limit === undefined ? {} : { limit: integerOption(values.limit, "--limit", 1, 65536)! }),
      ...(values["text-offset"] === undefined ? {} : { textOffset: integerOption(values["text-offset"], "--text-offset", 0)! }),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }

  if (command === "search" && (values.query === undefined || values.query.length === 0)) throw new Error("search requires a nonempty --query <literal>.");
  const scope = values.in ?? "messages";
  if (!["messages", "commands", "results", "all"].includes(scope)) throw new Error("--in must be messages, commands, results, or all.");
  const roles: RoleSelection | undefined = values.role === undefined ? undefined : values.role === "all" ? "all" : values.role.split(",");
  validateRoles(roles);
  const kinds = parseKinds(values.kind);
  const limit = integerOption(values.limit ?? "20", "--limit", 1)!;
  const offset = integerOption(values.offset ?? "0", "--offset", 0)!;
  const full = values.full ?? false;
  if (full && values["text-limit"] !== undefined) throw new Error("Use --full or --text-limit, not both.");
  const textLimit = integerOption(values["text-limit"] ?? "240", "--text-limit", 1, 4096)!;
  const format = queryFormat(values.format, values.page ?? false);
  const schema = command === "messages" ? MESSAGES_SCHEMA : SEARCH_SCHEMA;
  const fields = queryFields(schema, values.fields);
  const discoveryIssues: AntigravityNativeIssue[] = [];
  const paths = await resolveSessions({ nativeAntigravity: true, onDiscoveryIssue: issue => discoveryIssues.push(issue), specs: positionals,
    ...(values.source === undefined ? {} : { source: values.source as SourceSelection }),
    ...(values.project === undefined ? {} : { project: values.project }),
    ...(values.root === undefined ? {} : { root: values.root }),
    ...(values.last === undefined ? {} : { last: integerOption(values.last, "--last", 1)! }),
    ...(values.since === undefined ? {} : { since: values.since }),
  });
  await emitQuery({ paths, discoveryIssues, fields, format, page: values.page ?? false, offset, limit,
    read: async (path, offset, limit) => {
      const conversation = await loadConversation(path);
      const options = { offset, limit, textLimit, full, nonempty: values.nonempty ?? false, ...(roles === undefined ? {} : { roles }), ...(kinds === undefined ? {} : { kinds }) };
      return command === "messages" ? listMessages(conversation, options)
        : searchConversation(conversation, { ...options, query: values.query!, scope: scope as SearchScope, ignoreCase: values["ignore-case"] ?? false });
    },
  });
}

try { await main(); }
catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

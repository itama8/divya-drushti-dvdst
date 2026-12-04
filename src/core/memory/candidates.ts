import type { Candidate, CandidateCall, CandidateSession, CandidateSignal } from "./types.js";

/* Leads for a lesson: a user correction, a stated standing rule, or a failure run the session got past. Literal, English-only matching. */

const TEXT_LIMIT = 400;
const CONTEXT_LIMIT = 240;
/* Longer user messages are pasted documents, not the user talking to the agent. */
const PASTE_LIMIT = 2500;
const STRUGGLE_MIN = 3;

const WRAPPERS = [
  /<assistant_citations>[\s\S]*?<\/assistant_citations>/g,
  /<t3_context\b[\s\S]*?<\/t3_context>/g,
  /<system-reminder>[\s\S]*?<\/system-reminder>/g,
  /<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>/g,
  /\[assistant-quote-\d+\]/g,
  /\[(?:File|Image): [^\]]*\]/g,
  /\[Attached image [^\]]*\]/g,
];
const INJECTED_PREFIXES = [/^#\s*AGENTS\.md instructions/i, /^Worked for \d/i, /^You are in a side chat/i, /^<command-/i, /^Caveat:/i];

const PREFERENCE = /\b(always|never|from now on|going forward|by default|every time|make sure (?:to|you|that)|remember (?:to|that)|don'?t ever|do not ever|stop (?:doing|using|adding|creating)|prefer(?:ably)?|the rule is|we (?:always|never|don'?t ever))\b/i;
const CORRECTION_START = /^(?:no\b|nope|not like|wrong|actually|instead|undo|revert|stop\b|don'?t\b|dont\b|do not\b|why (?:are|did|is|would) you|i (?:said|asked|meant|told you)|that'?s not|this isn'?t|it'?s not|you (?:forgot|missed|broke|didn'?t))/i;
const CORRECTION_ANY = /\b(?:isn'?t (?:working|right|what)|doesn'?t (?:work|look right)|(?:is|are) (?:still )?broken|still (?:broken|failing|not|wrong|there)|not what i|i (?:do not|don'?t|dont) (?:want|like|need)|you (?:forgot|missed|broke|didn'?t|shouldn'?t)|instead of|rather than|should(?:n'?t| not) have|why (?:are|did|is) you|this is wrong|that'?s wrong|not (?:much )?use|too (?:slow|long|big)|comically|meh\b)/i;

export function withoutWrappers(text: string): string {
  let result = text;
  for (const pattern of WRAPPERS) result = result.replace(pattern, " ");
  return result.replace(/\s+/g, " ").trim();
}

export function clipped(text: string, limit: number): string {
  const chars = Array.from(text);
  return chars.length <= limit ? text : `${chars.slice(0, limit).join("")}…`;
}

export function signalOf(text: string): CandidateSignal | null {
  const preference = PREFERENCE.test(text);
  const correction = CORRECTION_START.test(text) || CORRECTION_ANY.test(text);
  if (preference && correction) return "preference+correction";
  if (preference) return "preference";
  return correction ? "correction" : null;
}

function firstLine(call: CandidateCall): string {
  return (call.command ?? call.path ?? call.tool).split("\n")[0] ?? "";
}

function messageCandidates(session: CandidateSession): Candidate[] {
  const candidates: Candidate[] = [];
  let agentText: string | null = null;
  for (const message of session.messages) {
    if (message.role === "assistant" && message.text.trim() !== "") agentText = message.text;
    if (message.kind !== "human" || message.role !== "user" || agentText === null) continue;
    const text = withoutWrappers(message.text);
    if (text === "" || Array.from(text).length > PASTE_LIMIT || INJECTED_PREFIXES.some((prefix) => prefix.test(text))) continue;
    const signal = signalOf(text);
    if (signal === null) continue;
    candidates.push({
      session: session.session, source: session.source, cwd: session.cwd, startedAt: session.startedAt,
      signal, seq: message.seq, userTurn: message.userTurn, line: message.line, ref: message.ref,
      text: clipped(text, TEXT_LIMIT), agentBefore: clipped(withoutWrappers(agentText), CONTEXT_LIMIT), commands: [], failedFrom: null,
    });
  }
  return candidates;
}

function struggleCandidates(session: CandidateSession): Candidate[] {
  const candidates: Candidate[] = [];
  const calls = session.calls;
  let start = -1;
  for (let index = 0; index <= calls.length; index++) {
    const call = calls[index];
    const failed = call?.isError === true;
    if (failed && start === -1) start = index;
    if (failed || start === -1) continue;
    const run = calls.slice(start, index);
    start = -1;
    const first = run[0];
    const last = run.at(-1);
    if (run.length < STRUGGLE_MIN || call === undefined || call.isError !== false || first === undefined || last === undefined) continue;
    candidates.push({
      session: session.session, source: session.source, cwd: session.cwd, startedAt: session.startedAt,
      signal: "struggle", seq: call.seq, userTurn: call.userTurn, line: call.line, ref: call.ref,
      text: clipped(`${run.length} failed calls (seq ${first.seq}-${last.seq}), then: ${firstLine(call)}`, TEXT_LIMIT),
      agentBefore: null, commands: [...new Set(run.map(firstLine))].slice(0, 3).map((command) => clipped(command, 120)), failedFrom: first.ref,
    });
  }
  return candidates;
}

export function deriveCandidates(session: CandidateSession): Candidate[] {
  return [...messageCandidates(session), ...struggleCandidates(session)].sort((a, b) => a.line - b.line);
}

/* Identifies a candidate across repeated scans of a growing transcript. */
export function candidateKey(candidate: Pick<Candidate, "session" | "line" | "signal">): string {
  return `${candidate.session}:${candidate.line}:${candidate.signal}`;
}

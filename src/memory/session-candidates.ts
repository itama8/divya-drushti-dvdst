import { conversationFromSession } from "../analysis/conversation.js";
import type { SessionData } from "../analysis/session.js";
import { deriveCandidates, type Candidate, type CandidateSession } from "../core/memory/index.js";

export function toCandidateSession(session: SessionData): CandidateSession {
  return {
    session: session.session,
    source: session.source,
    cwd: session.cwd,
    startedAt: typeof session.overview.startedAt === "string" ? session.overview.startedAt : null,
    messages: conversationFromSession(session).messages.map(({ metadata, text }) => ({
      role: metadata.role, kind: metadata.kind, text, seq: metadata.seq, userTurn: metadata.userTurn, line: metadata.line, ref: metadata.ref,
    })),
    calls: session.calls.map((call) => ({
      seq: call.seq as number, userTurn: call.userTurn as number, line: call.line as number, ref: (call.ref as string | null) ?? null,
      tool: call.tool as string, command: (call.command as string | null) ?? null, path: (call.path as string | null) ?? null, isError: (call.isError as boolean | null) ?? null,
    })),
  };
}

export function sessionCandidates(session: SessionData): Candidate[] {
  return deriveCandidates(toCandidateSession(session));
}

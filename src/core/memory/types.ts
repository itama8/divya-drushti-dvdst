/* A session reduced to what candidate detection reads. Built from parsed sessions outside core. */
export type CandidateMessage = {
  role: string;
  kind: string;
  text: string;
  seq: number;
  userTurn: number;
  line: number;
  ref: string | null;
};

export type CandidateCall = {
  seq: number;
  userTurn: number;
  line: number;
  ref: string | null;
  tool: string;
  command: string | null;
  path: string | null;
  isError: boolean | null;
};

export type CandidateSession = {
  session: string;
  source: string;
  cwd: string | null;
  startedAt: string | null;
  messages: readonly CandidateMessage[];
  calls: readonly CandidateCall[];
};

export type CandidateSignal = "correction" | "preference" | "preference+correction" | "struggle";

export type Candidate = {
  session: string;
  source: string;
  cwd: string | null;
  startedAt: string | null;
  signal: CandidateSignal;
  seq: number;
  userTurn: number;
  line: number;
  ref: string | null;
  text: string;
  agentBefore: string | null;
  commands: string[];
  failedFrom: string | null;
};

export type LessonScope = "project" | "global";

export type Lesson = {
  path: string;
  slug: string;
  scope: LessonScope;
  title: string;
  kind: string | null;
  keywords: string[];
  appliesWhen: string | null;
  evidence: string[];
  approved: string | null;
  promoted: string | null;
  body: string;
};

/* What a host passes a hook on stdin, reduced to the fields memory hooks use. */
export type HookInput = {
  event: string | null;
  sessionId: string | null;
  transcriptPath: string | null;
  cwd: string | null;
};

export type HookHost = "claude" | "codex";
export type MemoryHookEvent = "session-start" | "stop";

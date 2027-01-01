// The public shape of search: its queries, rows and answers, and the two reasons a search cannot answer.
import type { ModelRef } from "@earendil-works/pi-durable";
import type { ShownStatus } from "../engine/runs.ts";
import type { Trigger } from "../engine/run-doc.ts";

export type TriggerKind = Trigger["kind"];

/** The filters of one executions page. Times are epoch milliseconds, both bounds included. */
export type ExecutionQuery = {
  workflow?: string;
  version?: number;
  status?: ShownStatus;
  /** Only executions that are paused, or only ones that are not. */
  paused?: boolean;
  /** Every pair must match a tag of the top-level run. */
  tags?: Record<string, string>;
  trigger?: { kind: TriggerKind; name?: string };
  startKey?: string;
  since?: number;
  until?: number;
  limit?: number;
  cursor?: string;
};

/** One execution as the index knows it: list data only, never an input, result or answer. */
export type ExecutionRow = {
  id: number;
  workflow: string;
  version: number;
  status: ShownStatus;
  /** When the pause in force started, or null. */
  pausedAt: number | null;
  startKey: string;
  trigger: Trigger;
  tags: Record<string, string>;
  created: number;
  ended: number | null;
  duration: number | null;
  error: string | null;
  runs: number;
  operations: number;
  sessions: number;
  tokens: number;
  cost: number;
  /** The execution this one retries, or null. */
  retryOf: number | null;
  /** The execution that retries this one, or null. */
  retriedBy: number | null;
  /** The execution this one branches, or null. */
  branchOf: number | null;
  /** The operation key this execution branches from, or null. */
  branchAt: string | null;
  /** The newest execution that branches this one, or null. */
  branchedBy: number | null;
};

export type ExecutionPage = { executions: ExecutionRow[]; cursor?: string; pending: number };

/** The filters of one sessions page. `model` matches a provider and/or a model ID. */
export type SessionQuery = {
  execution?: number;
  workflow?: string;
  agent?: string;
  model?: { provider?: string; modelId: string };
  since?: number;
  until?: number;
  limit?: number;
  cursor?: string;
};

export type SessionRow = {
  conversation: number;
  execution: number;
  run: number;
  session: string;
  agent: string | null;
  model: ModelRef | null;
  thinking: string | null;
  tools: string[];
  /** Earliest agent operation start of this session; null when none is stored. */
  created: number | null;
  /** Latest agent operation end of this session; null while none ended. */
  ended: number | null;
  /** An agent operation of this session has not ended: working, queued for a slot, or waiting to retry. */
  running: boolean;
  tokens: number;
  cost: number;
};

export type SessionPage = { sessions: SessionRow[]; cursor?: string; pending: number };

/** A session's own state: a live agent operation, or how its agent operations ended. */
export type SessionState = "running" | "done" | "failed" | "cancelled";

/** The filters of one session-groups page; agents and running apply to sessions, text to executions. */
export type SessionGroupsQuery = {
  /** Text contained in the execution's workflow name or start key, case-insensitive. */
  text?: string;
  /** Only sessions of these agents; none means every agent. */
  agents?: string[];
  /** Only sessions with a live agent operation. */
  running?: boolean;
  limit?: number;
  /** The last row of the previous page, as `<created>:<id>`. */
  cursor?: string;
};

/** One session under its execution in the sidebar: the fields its line shows. */
export type SessionGroupSession = {
  conversation: number;
  run: number;
  session: string;
  agent: string | null;
  state: SessionState;
};

/** One workflow execution of the sidebar, with the sessions the filters leave in it. */
export type SessionGroupRow = {
  id: number;
  workflow: string;
  version: number;
  status: ShownStatus;
  /** When the pause in force started, or null. */
  pausedAt: number | null;
  startKey: string;
  /** The lead name carried as the `lead` tag, or null for executions without one. */
  lead: string | null;
  /** The execution that retried this one, or null. */
  retriedBy: number | null;
  created: number;
  /** What every session of this execution spent. */
  tokens: number;
  cost: number;
  /** Matching sessions in this execution, including the ones beyond `items`. */
  sessions: number;
  /** How many of the matching sessions have a live agent operation. */
  running: number;
  /** Matching sessions left out because one group lists at most 100. */
  more: number;
  items: SessionGroupSession[];
};

export type SessionGroupsPage = { groups: SessionGroupRow[]; cursor?: string; pending: number };

export type SummaryQuery = { since?: number; until?: number };

export type StatusCounts = Record<ShownStatus, number>;

export type SummaryRow = {
  workflow: string;
  counts: StatusCounts;
  tokens: number;
  cost: number;
  /** From start to end of the completed executions, waits included; null without one. */
  averageMs: number | null;
};

/** The sessions of one agent with one model and thinking level, and how their agent steps ended. */
export type AgentSummaryRow = {
  agent: string | null;
  /** `provider/model`, null for a session that never began. */
  model: string | null;
  thinking: string | null;
  sessions: number;
  steps: StatusCounts;
  tokens: number;
  cost: number;
  averageStepMs: number | null;
};

/** Executions and sessions are counted by when they began. */
export type SummaryAnswer = { workflows: SummaryRow[]; agents: AgentSummaryRow[]; pending: number };

export type IndexState = "starting" | "ready" | "unavailable";

export type IndexInfo = {
  version: string;
  databaseSize: number;
  indexSize: number;
  /** Null unless the index is ready. */
  executions: StatusCounts | null;
  index: { state: IndexState; pending: number; indexed: number | null };
};

/** What `host.search` offers. Every answer carries how many changed executions the index has not caught up with. */
export type Search = {
  executions(query?: ExecutionQuery): Promise<ExecutionPage>;
  sessions(query?: SessionQuery): Promise<SessionPage>;
  sessionGroups(query?: SessionGroupsQuery): Promise<SessionGroupsPage>;
  /** The agent names that have sessions, sorted; an agent the app no longer defines stays. */
  agents(): Promise<string[]>;
  summary(query?: SummaryQuery): Promise<SummaryAnswer>;
  info(): Promise<IndexInfo>;
};

/** The index is not open: it failed, or the host is closing. Only search answers this, with a fixed text. */
export class IndexUnavailable extends Error {
  constructor() {
    super(INDEX_UNAVAILABLE_TEXT);
    this.name = "IndexUnavailable";
  }
}

/** The only text a 503 answer carries; the cause goes to `onReport`. */
export const INDEX_UNAVAILABLE_TEXT = "The search index is not available";

/** A query value that cannot be used; its message names the filter. */
export class BadFilter extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadFilter";
  }
}

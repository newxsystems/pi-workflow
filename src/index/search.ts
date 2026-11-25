// The public shape of search: its queries, rows and answers, and the two reasons a search cannot answer.
import type { ModelRef } from "@earendil-works/pi-durable";
import type { RunStatus } from "../engine/runs.ts";
import type { Trigger } from "../engine/run-doc.ts";

export type TriggerKind = Trigger["kind"];

/** The filters of one executions page. Times are epoch milliseconds, both bounds included. */
export type ExecutionQuery = {
  workflow?: string;
  version?: number;
  status?: RunStatus;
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
  status: RunStatus;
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
  tokens: number;
  cost: number;
};

export type SessionPage = { sessions: SessionRow[]; cursor?: string; pending: number };

export type SummaryQuery = { since?: number; until?: number };

export type StatusCounts = Record<RunStatus, number>;

export type SummaryRow = { workflow: string; counts: StatusCounts; tokens: number; cost: number };

export type SummaryAnswer = { workflows: SummaryRow[]; pending: number };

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

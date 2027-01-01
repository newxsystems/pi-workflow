// The viewer's data: API reads, manual retry, the open session's event stream, and the entry loader for older pages.
import type { Context } from "@earendil-works/chord/context";
import {
  ConversationTranscript,
  type ConversationView,
  type Cursor,
  type EntryId,
  type EntryQuery,
  type EntryRecord,
  type Page,
  type TranscriptView,
} from "@earendil-works/pi-durable";
import { useEffect, useRef, useState } from "react";

export type RunStatus = "running" | "waiting" | "completed" | "failed" | "cancelled";
/** `idle`: a waiting run that only the next message of a person wakes up. */
export type ShownStatus = RunStatus | "idle";
export type TriggerKind = "manual" | "webhook" | "schedule" | "retry" | "branch";

export type ExecutionRow = {
  id: number;
  workflow: string;
  version: number;
  status: ShownStatus;
  /** When the pause in force started, or null. */
  pausedAt: number | null;
  startKey: string;
  trigger: { kind: TriggerKind; name?: string };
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
  retryOf: number | null;
  retriedBy: number | null;
  branchOf: number | null;
  branchAt: string | null;
  branchedBy: number | null;
};

export type ExecutionPage = { executions: ExecutionRow[]; cursor?: string; pending: number };

export type SessionState = "running" | "done" | "failed" | "cancelled";

/** One session under its execution in the sidebar. */
export type SessionGroupSession = {
  conversation: number;
  run: number;
  session: string;
  agent: string | null;
  state: SessionState;
};

/** One execution in the sidebar, with the sessions its filters leave in it. */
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
  tokens: number;
  cost: number;
  sessions: number;
  running: number;
  more: number;
  items: SessionGroupSession[];
};

export type SessionGroupsPage = { groups: SessionGroupRow[]; cursor?: string; pending: number };

export type SessionGroupsQuery = {
  text?: string;
  agents?: string[];
  running?: boolean;
  limit?: number;
  cursor?: string;
};

export type SessionUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  totalTokens: number;
  cost: number;
};

export type SessionInfo = {
  conversationId: number;
  executionId: number;
  runId: number;
  session: string;
  agent: string | null;
  model: { provider: string; modelId: string } | null;
  thinking: string | null;
  tools: string[];
  environment: unknown;
  tags: Record<string, string>;
  /** The session this one began as a copy of, or null. */
  continues: number | null;
  usage: SessionUsage;
};

export type SessionsResult = { groups: { runId: number; sessions: SessionInfo[] }[] };

/** The estimated active context of one session and, when known, the model's window. */
export type SessionContext = {
  used: number;
  limit: number | null;
};

export type OperationStatus =
  | "pending"
  | "running"
  | "waiting"
  | "sleeping"
  | "completed"
  | "failed"
  | "aborted"
  | "orphaned"
  | "faulted"
  | "reused";

export type ExecutionOperation = {
  kind: "agent" | "subagent" | "child" | "wait" | "sleep" | "step" | "checkpoint" | string;
  key: string;
  /** The agent step whose subagent this is, or null. */
  parent: string | null;
  taskId: number | null;
  session: string | null;
  agent: string | null;
  status: OperationStatus;
  attempt: number | null;
  startedAt: number | null;
  endedAt: number | null;
  error: string | null;
  value: unknown;
  reusedFrom?: number | null;
};

export type ExecutionRun = {
  id: number;
  executionId: number;
  parentRunId: number | null;
  parentKey: string | null;
  workflow: string;
  version: number;
  startKey: string;
  trigger: { kind: TriggerKind; name?: string; ref?: string } | null;
  tags: Record<string, string>;
  createdAt: number;
  endedAt: number | null;
  status: RunStatus;
  idle: boolean;
  paused: { at: number; by: string | null } | null;
  error: string | null;
  retriedBy: number | null;
  reminders: ReminderRow[];
  operations: ExecutionOperation[];
  children: ExecutionRun[];
};

/** One reminder of a run, as `GET /runs/:id` returns it; `session` is the session name that set it. */
export type ReminderRow = {
  id: string;
  session: string;
  note: string;
  setAt: number;
  dueAt: number;
  setBy: string;
  status: "pending" | "fired" | "cancelled";
  turn: string | null;
};

export type Execution = { id: number; runs: ExecutionRun[] };

export type WorkflowInfo = { name: string; version: number; input: unknown };

/** One custom app dashboard link advertised by `GET /info`. */
export type AppRouteLink = { label: string; path: string };

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** One API read; a non-2xx answer is an `ApiError` carrying its status. */
export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    headers: { accept: "application/json" },
    credentials: "same-origin",
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) {
    let message = `The server answered HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: unknown }; // the API's error body is JSON
      if (typeof body.error === "string" && body.error !== "") message = body.error;
    } catch {
      // Keep the status line when the body is not JSON.
    }
    throw new ApiError(response.status, message);
  }
  return (await response.json()) as T; // the API writes the shape its route documents
}

export type RetryAnswer = { id: number; started: boolean };

/** Starts (or finds) the manual retry of one failed or cancelled top-level run. */
export async function retryRun(id: number): Promise<RetryAnswer> {
  const response = await fetch(`/runs/${id}/retry`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "x-pi-workflows-ui": "1",
    },
    credentials: "same-origin",
    body: JSON.stringify({ by: "ui" }),
  });
  if (!response.ok) {
    let message = `The server answered HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: unknown }; // the API's error body is JSON
      if (typeof body.error === "string" && body.error !== "") message = body.error;
    } catch {
      // Keep the status line when the body is not JSON.
    }
    throw new ApiError(response.status, message);
  }
  return (await response.json()) as RetryAnswer; // POST /runs/:id/retry returns { id, started }
}

/** What the UI shows for a failed read: the login hint for a 401, else the server's text. */
export function problemText(error: unknown): string {
  if (error instanceof ApiError && error.status === 401) return "Unauthorized. Open the link printed at start.";
  return error instanceof Error ? error.message : String(error);
}

function sessionGroupsParams(query: SessionGroupsQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.text !== undefined) params.set("text", query.text);
  for (const agent of query.agents ?? []) params.append("agent", agent);
  if (query.running === true) params.set("running", "true");
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.cursor !== undefined) params.set("cursor", query.cursor);
  return params;
}

/** One page of the sidebar's executions; the cursor names the last execution of the page before. */
export function getSessionGroups(query: SessionGroupsQuery, signal?: AbortSignal): Promise<SessionGroupsPage> {
  return getJson<SessionGroupsPage>(`/session-groups?${sessionGroupsParams(query).toString()}`, signal);
}

/** The agent names that have sessions, sorted. */
export function getAgents(signal?: AbortSignal): Promise<string[]> {
  return getJson<string[]>("/agents", signal);
}

/** Custom app route links advertised by the server's `/info` route; stays empty when unauthenticated or absent. */
export function useAppRoutes(): AppRouteLink[] {
  const [routes, setRoutes] = useState<AppRouteLink[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void getJson<{ routes?: unknown }>("/info", controller.signal)
      .then((info) => {
        if (!Array.isArray(info.routes)) return;
        setRoutes(info.routes.filter(isAppRouteLink));
      })
      .catch(() => {
        // Ignore unauthenticated or transient info errors; the main screen already surfaces login state.
      });
    return () => controller.abort();
  }, []);
  return routes;
}

function isAppRouteLink(entry: unknown): entry is AppRouteLink {
  if (typeof entry !== "object" || entry === null) return false;
  const item = entry as Record<string, unknown>; // checked field by field below
  return typeof item["label"] === "string" && typeof item["path"] === "string" && item["path"].startsWith("/app/");
}

export type Polled<T> = { data?: T; error?: string; loading: boolean };

/** Loads `load` now and every `ms`, with the previous answer kept while the next one is on its way. */
export function usePoll<T>(key: string, load: (signal: AbortSignal) => Promise<T>, ms = 2_000): Polled<T> {
  const [state, setState] = useState<Polled<T>>({ loading: true });
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    if (key === "") return;
    const controller = new AbortController();
    let running = false;
    const read = async (): Promise<void> => {
      if (running) return;
      running = true;
      try {
        const data = await latest.current(controller.signal);
        if (!controller.signal.aborted) setState({ data, loading: false });
      } catch (error) {
        if (!controller.signal.aborted) setState((before) => ({ ...before, error: problemText(error), loading: false }));
      } finally {
        running = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), ms);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [key, ms]);
  return state;
}

/** The next event of a session: a whole view after opening or reconnecting, then deltas of what changed. */
export type SessionEvent =
  | { kind: "view"; view: ConversationView }
  | {
      kind: "delta";
      conversation: ConversationView["conversation"];
      entries: EntryRecord[];
      before?: EntryId;
      docs: ConversationView["docs"];
      docKeys: string[];
    };

/** Why the session stream is not live; an EventSource error carries no status, so a closed one asks an API read. */
export type SessionStreamFailure =
  | { kind: "retrying" }
  | { kind: "unauthorized" }
  | { kind: "missing" }
  | { kind: "lost" };

/** Opens the session's server-sent events; the returned function closes the stream. */
export function openSessionView(
  conversation: number,
  onEvent: (event: SessionEvent) => void,
  onFailure: (failure: SessionStreamFailure) => void,
  onOpen: () => void,
): () => void {
  const source = new EventSource(`/sessions/${conversation}/view`);
  let checked = false;
  source.addEventListener("view", (event) => {
    const view = JSON.parse((event as MessageEvent<string>).data) as ConversationView; // the server sends the view
    onEvent({ kind: "view", view });
  });
  source.addEventListener("delta", (event) => {
    const delta = JSON.parse((event as MessageEvent<string>).data) as Omit<Extract<SessionEvent, { kind: "delta" }>, "kind">; // the server's delta payload
    onEvent({ kind: "delta", ...delta });
  });
  source.addEventListener("open", () => {
    checked = false;
    onOpen();
  });
  source.addEventListener("error", () => {
    if (source.readyState !== EventSource.CLOSED) {
      onFailure({ kind: "retrying" });
      return;
    }
    // Closed for good: the stream knows no status, so ask a read route once which status it was.
    if (checked) return;
    checked = true;
    void getJson(`/sessions/${conversation}/transcript?limit=1`).then(
      () => onFailure({ kind: "lost" }),
      (error: unknown) => onFailure(failureOf(error)),
    );
  });
  return () => source.close();
}

function failureOf(error: unknown): SessionStreamFailure {
  if (error instanceof ApiError) {
    if (error.status === 401) return { kind: "unauthorized" };
    if (error.status === 404) return { kind: "missing" };
  }
  return { kind: "lost" };
}

/** The live view and the merged transcript after one event, with the docs a delta did not change kept. */
export type MergedSession = { view: TranscriptView; live: ConversationView };

/** Joins one event into the transcript: a whole view, or a delta whose changed docs join the ones before it. */
export function mergeSession(
  transcript: ConversationTranscript,
  event: SessionEvent,
  before: ConversationView | undefined,
): MergedSession {
  if (event.kind === "view") return { view: transcript.merge(event.view), live: event.view };
  const live = viewOf(event, before);
  return { view: transcript.merge(live), live };
}

/** Turns a delta into a `ConversationView` for `ConversationTranscript.merge()`: only what it brought changed. */
export function viewOf(event: Extract<SessionEvent, { kind: "delta" }>, before: ConversationView | undefined): ConversationView {
  const docs: Record<string, ConversationView["docs"][string]> = {};
  for (const key of event.docKeys) {
    const value = event.docs[key] ?? before?.docs[key];
    if (value !== undefined) docs[key] = value;
  }
  return {
    conversation: event.conversation,
    entries: event.entries,
    ...(event.before === undefined ? {} : { before: event.before }),
    docs,
  };
}

/** `ConversationTranscript`'s loader: one page of a session's entries through the API. */
export function entryLoader(conversation: number) {
  return async (query: Omit<EntryQuery, "conversationId">, limit: number, context: Context): Promise<Page<EntryRecord, Cursor>> => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (query.minEntryId !== undefined) params.set("min", String(query.minEntryId));
    if (query.maxEntryId !== undefined) params.set("max", String(query.maxEntryId));
    if (query.order !== undefined) params.set("order", query.order);
    const answer = await getJson<{ entries: EntryRecord[]; more: boolean }>(
      `/sessions/${conversation}/entries?${params.toString()}`,
      context.abortSignal,
    );
    return {
      items: answer.entries,
      ...(answer.more ? { next: { more: true } } : {}),
    };
  };
}

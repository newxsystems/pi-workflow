// The background indexer: one change observer, one pass at a time, a catch-up at open, and the search answers.
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
  CommitChange,
  CommitObservation,
  CommitObserver,
  ConversationId,
  Cursor,
  EntryId,
  EntryRecord,
  Harness,
  Storage,
  TaskRecord,
  Tx,
} from "@earendil-works/pi-durable";
import { errorText } from "../engine/bounds.ts";
import { clipError, EventEntry, type WorkflowEvent } from "../engine/events.ts";
import { shownStatus, type ExecutionOperation, type ExecutionRun, type Runs, type RunId } from "../engine/runs.ts";
import type { Trigger } from "../engine/run-doc.ts";
import { SessionDoc } from "../engine/session-doc.ts";
import type { Workflow } from "../engine/context.ts";
import { DatabaseId } from "./database-id.ts";
import {
  IndexDb,
  deleteIndexFiles,
  type ExecutionWrite,
  type IndexEvent,
  type IndexOperation,
  type IndexRun,
  type IndexSession,
} from "./index-db.ts";
import {
  BadFilter,
  IndexUnavailable,
  type ExecutionPage,
  type ExecutionQuery,
  type IndexInfo,
  type Search,
  type SessionGroupsPage,
  type SessionGroupsQuery,
  type SessionPage,
  type SessionQuery,
  type SessionState,
  type SummaryAnswer,
  type SummaryQuery,
} from "./search.ts";

/** At most one pass in this interval. */
const PASS_INTERVAL_MS = 500;
/** How long an idle loop waits for a change before it looks again. */
const IDLE_WAIT_MS = 500;
const EVENT_PAGE = 1_000;
/** Documents whose changes can change indexed rows. */
const INDEXED_DOC_KINDS = new Set(["wf.run-doc", "wf.session", "pi.usage"]);

export type IndexerOptions = {
  database: string;
  /** The host's root conversation, which owns schedules and no execution. */
  rootConversationId: ConversationId;
  storage: Storage;
  harness: Harness;
  runs: Runs;
  workflows: readonly Workflow[];
  report: (error: unknown) => void;
};

export type Indexer = {
  readonly search: Search;
  /** Starts the index in the background; it never delays or fails the host. */
  start(): void;
  /** Finishes the pass in progress, then closes the index file. No write follows. */
  close(): Promise<void>;
};

type OpenResult = { ok: true } | { ok: false; message: string };

/** One index of one open host. */
export function createIndexer(options: IndexerOptions): Indexer {
  const database = resolve(options.database);
  const indexPath = `${database}.index.sqlite`;
  let db: IndexDb | undefined;
  let observation: CommitObservation | undefined;
  let state: "starting" | "ready" | "unavailable" = "starting";
  let pendingExecutions = new Set<number>();
  let pendingConversations = new Set<ConversationId>();
  /** Conversations whose execution a commit already showed; entry-only changes are mapped without a read. */
  const conversationExecutions = new Map<ConversationId, number>();
  /** The same map, per execution, so its entries can be dropped when it is written as final. */
  const executionConversations = new Map<number, Set<ConversationId>>();
  let indexing = 0;
  let resolving = 0;
  let closing = false;
  let closed = false;
  let openedMarked = false;
  let wake: (() => void) | undefined;
  let lastPassStart = 0;
  let startTask: Promise<void> | undefined;
  let loopTask: Promise<void> = Promise.resolve();
  let resolveOpened: (result: OpenResult) => void = () => {};
  const opened = new Promise<OpenResult>((resolveNow) => {
    resolveOpened = resolveNow;
  });

  const markOpened = (result: OpenResult): void => {
    if (openedMarked) return;
    openedMarked = true;
    resolveOpened(result);
  };

  const signalWork = (): void => {
    const resume = wake;
    wake = undefined;
    resume?.();
  };

  const rememberConversation = (conversationId: ConversationId, executionId: number): void => {
    const previous = conversationExecutions.get(conversationId);
    if (previous === executionId) return;
    if (previous !== undefined) executionConversations.get(previous)?.delete(conversationId);
    conversationExecutions.set(conversationId, executionId);
    let conversations = executionConversations.get(executionId);
    if (conversations === undefined) {
      conversations = new Set();
      executionConversations.set(executionId, conversations);
    }
    conversations.add(conversationId);
  };

  const forgetExecutionConversations = (executionId: number): void => {
    const conversations = executionConversations.get(executionId);
    if (conversations === undefined) return;
    for (const conversationId of conversations) conversationExecutions.delete(conversationId);
    executionConversations.delete(executionId);
  };

  const fail = (error: unknown): void => {
    if (state === "unavailable") return;
    state = "unavailable";
    let cause = errorText(error);
    observation?.detach();
    observation = undefined;
    const store = db;
    db = undefined;
    try {
      store?.close();
    } catch {
      // The file may already be unusable; its files are deleted below.
    }
    try {
      deleteIndexFiles(indexPath);
    } catch (deleteError) {
      cause += `; deleting the index failed: ${errorText(deleteError)}`;
    }
    pendingExecutions.clear();
    pendingConversations.clear();
    conversationExecutions.clear();
    executionConversations.clear();
    markOpened({ ok: false, message: cause });
    signalWork();
    if (!closing) {
      try {
        options.report(new Error(`The search index is unavailable: ${cause}`));
      } catch {
        // A reporter that throws must not fail the observer or the loop.
      }
    }
  };

  const waitForWork = (ms: number): Promise<void> =>
    new Promise((resolveWait) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        if (timer !== undefined) clearTimeout(timer);
        if (wake === finish) wake = undefined;
        resolveWait();
      };
      const timer: ReturnType<typeof setTimeout> = setTimeout(finish, ms);
      wake = finish;
    });

  const observer: CommitObserver = {
    advance(publication) {
      // Only notes changes; reading and writing happen in the pass, never here.
      try {
        for (const change of publication.changes) {
          if (!indexedChange(change)) continue;
          const conversationId = changedConversation(change);
          if (conversationId === options.rootConversationId) continue;
          const executionId = executionOfChange(change);
          if (executionId !== undefined) {
            pendingExecutions.add(executionId);
            if (conversationId !== undefined) rememberConversation(conversationId, executionId);
            continue;
          }
          if (conversationId === undefined) continue;
          const known = conversationExecutions.get(conversationId);
          if (known !== undefined) pendingExecutions.add(known);
          else pendingConversations.add(conversationId);
        }
        signalWork();
      } catch (error) {
        fail(error);
      }
    },
    end() {
      // A closed Session is a database failure, which the pass discovers on its own reads.
    },
  };

  const executionOfConversation = async (conversationId: ConversationId): Promise<number | undefined> => {
    const session = await options.harness.snapshot(SessionDoc, conversationId, BACKGROUND_CONTEXT);
    if (session !== undefined && Number.isInteger(session.executionId) && session.executionId > 0) {
      return session.executionId;
    }
    // The first task of an execution's own conversation is its top-level run; an agent task names its execution.
    const page = await options.storage.scanTasks(
      { conversationId, order: "ascending" },
      1,
      undefined,
      BACKGROUND_CONTEXT,
    );
    const first = page.items[0];
    if (first === undefined) return undefined;
    const input = first.input;
    if (typeof input === "object" && input !== null && !Array.isArray(input)) {
      const executionId = input["executionId"];
      if (typeof executionId === "number" && Number.isInteger(executionId) && executionId > 0) return executionId;
    }
    return first.kind.startsWith("wf.run.") ? first.id : undefined;
  };

  const indexExecution = async (id: number): Promise<void> => {
    const store = db;
    if (store === undefined || state !== "ready") return;
    indexing++;
    try {
      // Execution IDs are the numeric top-level task IDs.
      const runId = id as RunId;
      const tree = await options.runs.execution(runId);
      if (tree === undefined) return;
      const top = tree.runs.find((run) => run.id === id) ?? tree.runs[0];
      if (top === undefined) return;
      const nodes = flatten(tree.runs);
      const sessions = await options.runs.sessions(runId);
      const record = await options.harness.getTask(runId, BACKGROUND_CONTEXT);
      const events =
        record === undefined ? [] : await readEvents(store, options.storage, id, record.conversationId);
      const sessionInfos = sessions?.groups.flatMap((group) => group.sessions) ?? [];
      // Every conversation this execution owns is now known, so later entry-only changes need no read.
      if (record !== undefined) rememberConversation(record.conversationId, id);
      for (const session of sessionInfos) rememberConversation(session.conversationId, id);
      const times = sessionTimes(nodes);
      const states = sessionStates(nodes);
      const sessionRows: IndexSession[] = [];
      let tokens = 0;
      let cost = 0;
      for (const session of sessionInfos) {
        const time = times.get(sessionKey(session.runId, session.session));
        tokens += session.usage.totalTokens;
        cost += session.usage.cost;
        sessionRows.push({
          conversationId: session.conversationId,
          executionId: id,
          runId: session.runId,
          session: session.session,
          agent: session.agent,
          modelProvider: session.model?.provider ?? null,
          modelId: session.model?.modelId ?? null,
          thinking: session.thinking,
          tools: session.tools,
          created: time?.created ?? null,
          ended: time?.ended ?? null,
          state: states.get(sessionKey(session.runId, session.session)) ?? "done",
          input: session.usage.input,
          output: session.usage.output,
          cacheRead: session.usage.cacheRead,
          cacheWrite: session.usage.cacheWrite,
          reasoning: session.usage.reasoning,
          tokens: session.usage.totalTokens,
          cost: session.usage.cost,
        });
      }
      const operations: IndexOperation[] = [];
      let operationCount = 0;
      for (const node of nodes) {
        for (const operation of node.operations) operations.push(operationRow(node.id, operation));
        operationCount += node.operations.length;
      }
      const everyTerminal = nodes.every(
        (node) => node.status === "completed" || node.status === "failed" || node.status === "cancelled",
      );
      // A change that arrived during this pass stays pending; this read cannot mark the execution final, also
      // when the newer change is only a conversation entry whose execution is not resolved yet.
      const final = everyTerminal && !pendingExecutions.has(id) && pendingConversations.size === 0;
      const trigger: Trigger = top.trigger ?? { kind: "manual" };
      const write: ExecutionWrite = {
        execution: {
          id,
          workflow: top.workflow,
          version: top.version,
          status: shownStatus(top),
          pausedAt: top.paused?.at ?? null,
          startKey: top.startKey,
          trigger,
          created: top.createdAt,
          ended: top.endedAt,
          error: top.error === null ? null : clipError(top.error),
          runCount: nodes.length,
          operationCount,
          sessionCount: sessionRows.length,
          tokens,
          cost,
          retryOf: retryOf(trigger),
          branchOf: refId(trigger, "branch"),
          branchAt: trigger.kind === "branch" && trigger.at !== undefined ? trigger.at : null,
          final,
        },
        tags: top.tags,
        runs: nodes.map((node) => runRow(id, node)),
        operations,
        sessions: sessionRows,
        events,
      };
      if (state !== "ready") return;
      store.write(write);
      // A later change of a final execution has no indexed row left to update; an unknown conversation is read.
      if (final) forgetExecutionConversations(id);
    } finally {
      indexing--;
    }
  };

  const pass = async (): Promise<void> => {
    const conversations = [...pendingConversations];
    for (const conversationId of conversations) {
      if (state !== "ready" || closing) return;
      // Removed before the await: a change that arrives meanwhile keeps its own mark for the next pass.
      pendingConversations.delete(conversationId);
      const known = conversationExecutions.get(conversationId);
      if (known !== undefined) {
        pendingExecutions.add(known);
      } else {
        resolving++;
        try {
          const executionId = await executionOfConversation(conversationId);
          if (executionId !== undefined) {
            rememberConversation(conversationId, executionId);
            pendingExecutions.add(executionId);
          }
        } finally {
          resolving--;
        }
      }
      await yieldToEventLoop();
    }
    // Ascending IDs keep the newest indexed execution the newest started one, so a pass cut off in the
    // middle is found again by "newer than the newest indexed".
    const taking = [...pendingExecutions].sort((left, right) => left - right);
    for (const id of taking) {
      if (state !== "ready" || closing) return;
      // Removed before the reads: a newer change marks it again and the next pass sees it.
      pendingExecutions.delete(id);
      await indexExecution(id);
      await yieldToEventLoop();
    }
  };

  const runLoop = async (): Promise<void> => {
    try {
      for (;;) {
        if (closing) return;
        if (pendingExecutions.size === 0 && pendingConversations.size === 0) {
          await waitForWork(IDLE_WAIT_MS);
          continue;
        }
        const wait = PASS_INTERVAL_MS - (Date.now() - lastPassStart);
        if (wait > 0) {
          await waitForWork(wait);
          continue;
        }
        lastPassStart = Date.now();
        await pass();
      }
    } catch (error) {
      fail(error);
    }
  };

  const catchUp = async (store: IndexDb): Promise<void> => {
    const newest = store.maxExecutionId();
    for (const id of await newerExecutions(options.storage, newest, () => closing)) pendingExecutions.add(id);
    for (const id of store.notFinalIds()) pendingExecutions.add(id);
    signalWork();
  };

  const startAsync = async (): Promise<void> => {
    try {
      const databaseId = await readDatabaseId(options.harness);
      if (closing) {
        markOpened({ ok: false, message: "the host closed before the index opened" });
        return;
      }
      const store = IndexDb.open(indexPath, databaseId);
      db = store;
      observation = options.harness.observeCommits(observer);
      if (closing) {
        observation.detach();
        observation = undefined;
        return;
      }
      // Searches wait for the catch-up scan, so an early answer never claims nothing is pending.
      await catchUp(store);
      if (closing || state !== "starting") return;
      state = "ready";
      markOpened({ ok: true });
      loopTask = runLoop();
    } catch (error) {
      fail(error);
    }
  };

  const requireDb = async (): Promise<IndexDb> => {
    const result = await opened;
    if (!result.ok) throw new IndexUnavailable();
    if (state !== "ready" || db === undefined) throw new IndexUnavailable();
    return db;
  };

  /** One search query; a SQL or disk failure ends the index and is answered as unavailable, never as a run failure. */
  const withStore = async <T>(work: (store: IndexDb) => T): Promise<T> => {
    const store = await requireDb();
    try {
      return work(store);
    } catch (error) {
      if (error instanceof BadFilter) throw error;
      fail(error);
      throw new IndexUnavailable();
    }
  };

  const search: Search = {
    async executions(query: ExecutionQuery = {}): Promise<ExecutionPage> {
      const page = await withStore((store) => store.executions(query));
      return {
        executions: page.rows,
        ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
        pending: pendingCount(),
      };
    },
    async sessions(query: SessionQuery = {}): Promise<SessionPage> {
      const page = await withStore((store) => store.sessions(query));
      return {
        sessions: page.rows,
        ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
        pending: pendingCount(),
      };
    },
    async sessionGroups(query: SessionGroupsQuery = {}): Promise<SessionGroupsPage> {
      const page = await withStore((store) => store.sessionGroups(query));
      return {
        groups: page.rows,
        ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
        pending: pendingCount(),
      };
    },
    async agents(): Promise<string[]> {
      return withStore((store) => store.agents());
    },
    async summary(query: SummaryQuery = {}): Promise<SummaryAnswer> {
      const answer = await withStore((store) => ({ workflows: store.summary(query), agents: store.agentSummary(query) }));
      return { ...answer, pending: pendingCount() };
    },
    async info(): Promise<IndexInfo> {
      const version = await packageVersion();
      const databaseSize = await fileSize(database);
      const indexSize = await fileSize(indexPath);
      const store = db;
      if (state === "starting") {
        return {
          version,
          databaseSize,
          indexSize,
          executions: null,
          index: { state: "starting", pending: pendingCount(), indexed: null },
        };
      }
      if (state !== "ready" || store === undefined) {
        return {
          version,
          databaseSize,
          indexSize,
          executions: null,
          index: { state: "unavailable", pending: 0, indexed: null },
        };
      }
      try {
        return {
          version,
          databaseSize,
          indexSize,
          executions: store.executionsByStatus(),
          index: { state: "ready", pending: pendingCount(), indexed: store.executionsCount() },
        };
      } catch (error) {
        fail(error);
        return {
          version,
          databaseSize,
          indexSize,
          executions: null,
          index: { state: "unavailable", pending: 0, indexed: null },
        };
      }
    },
  };

  const pendingCount = (): number =>
    pendingExecutions.size + pendingConversations.size + indexing + resolving;

  return {
    search,
    start() {
      if (startTask !== undefined || closed) return;
      startTask = startAsync();
    },
    async close() {
      if (closed) return;
      closed = true;
      closing = true;
      signalWork();
      observation?.detach();
      observation = undefined;
      if (startTask !== undefined) await startTask;
      await loopTask;
      const store = db;
      db = undefined;
      state = "unavailable";
      markOpened({ ok: false, message: "the host is closed" });
      if (store !== undefined) store.close();
    },
  };
}

/** Whether one commit change can change indexed rows. Streaming progress and answers cannot. */
function indexedChange(change: CommitChange): boolean {
  if (change.type === "task") return change.value.kind.startsWith("wf.");
  if (change.type === "entry") return change.value.kind === "wf.event";
  if (change.type === "document") return INDEXED_DOC_KINDS.has(change.record.kind);
  return false;
}

/** The conversation one commit change belongs to, or undefined for session-wide changes. */
function changedConversation(change: CommitChange): ConversationId | undefined {
  if (change.type === "entry" || change.type === "task") return change.value.conversationId;
  if (change.type !== "document") return undefined;
  const scope = change.record.scope;
  return scope.kind === "conversation" ? scope.conversationId : undefined;
}

/** Hands the event loop a macrotask so HTTP, webhooks and runs are served while the index catches up. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolveYield) => setImmediate(resolveYield));
}

/** The execution a commit change names by itself, or undefined when only a read can tell. */
function executionOfChange(change: CommitChange): number | undefined {
  if (change.type === "task") {
    const input = change.value.input;
    if (typeof input === "object" && input !== null && !Array.isArray(input)) {
      const executionId = input["executionId"];
      if (typeof executionId === "number" && Number.isInteger(executionId) && executionId > 0) return executionId;
    }
    // A top-level run task's own ID is its execution; schedules and other kinds name none.
    return change.value.kind.startsWith("wf.run.") ? change.value.id : undefined;
  }
  if (change.type !== "document" || change.kind !== "change") return undefined;
  const value = change.value;
  const executionId = "executionId" in value ? value["executionId"] : undefined;
  return typeof executionId === "number" && Number.isInteger(executionId) && executionId > 0
    ? executionId
    : undefined;
}

/** Every top-level run started after the newest indexed execution, of any workflow the database holds. */
async function newerExecutions(storage: Storage, newest: number, stopped: () => boolean): Promise<number[]> {
  const found: number[] = [];
  let cursor: Cursor | undefined;
  let belowNewest = false;
  do {
    if (stopped()) break;
    // No kind filter: an execution of a workflow this host no longer registers is rebuilt too.
    const page = await storage.scanTasks({ order: "descending" }, 1_000, cursor, BACKGROUND_CONTEXT);
    for (const record of page.items) {
      if (newest !== 0 && record.id <= newest) {
        belowNewest = true;
        break;
      }
      if (isTopLevelRun(record)) found.push(record.id);
    }
    cursor = page.next;
    await yieldToEventLoop();
  } while (cursor !== undefined && !belowNewest);
  return found;
}

function isTopLevelRun(record: TaskRecord<JsonValue, JsonValue, JsonValue>): boolean {
  return record.owner === undefined && record.background === true && record.kind.startsWith("wf.run.");
}

/** The events of one execution not indexed yet, from the last indexed entry on. */
async function readEvents(
  store: IndexDb,
  storage: Storage,
  executionId: number,
  conversationId: ConversationId,
): Promise<IndexEvent[]> {
  const after = store.eventsFrom(executionId);
  // Entry IDs are positive integers; the scan's lower bound is inclusive.
  const minEntryId = after === 0 ? undefined : ((after + 1) as EntryId);
  const found: IndexEvent[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanEntries(
      { conversationId, order: "ascending", ...(minEntryId === undefined ? {} : { minEntryId }) },
      EVENT_PAGE,
      cursor,
      BACKGROUND_CONTEXT,
    );
    for (const record of page.items) {
      if (!EventEntry.is(record)) continue;
      found.push(eventRow(record, executionId));
    }
    cursor = page.next;
    await yieldToEventLoop();
  } while (cursor !== undefined);
  return found;
}

function eventRow(record: EntryRecord & { readonly data: WorkflowEvent }, executionId: number): IndexEvent {
  const event = record.data;
  const key =
    event.type === "run.started" || event.type === "run.ended" || event.type === "run.cancel-requested" ||
        event.type === "run.paused" || event.type === "run.resumed" || event.type === "workspace.restored" ||
        event.type === "snapshots.removed"
      ? null
      : event.key;
  const status =
    event.type === "run.ended" || event.type === "op.ended" || event.type === "step.ended" ? event.status : null;
  const error = "error" in event && typeof event.error === "string" ? clipError(event.error) : null;
  return {
    entryId: Number(record.id),
    executionId,
    runId: event.runId,
    at: event.at,
    type: event.type,
    key,
    status,
    error,
  };
}

function runRow(executionId: number, run: ExecutionRun): IndexRun {
  return {
    id: run.id,
    executionId,
    parentRunId: run.parentRunId,
    parentKey: run.parentKey,
    workflow: run.workflow,
    version: run.version,
    startKey: run.startKey,
    trigger: run.trigger,
    status: run.status,
    created: run.createdAt,
    ended: run.endedAt,
    error: run.error === null ? null : clipError(run.error),
  };
}

function operationRow(runId: number, operation: ExecutionOperation): IndexOperation {
  return {
    runId,
    key: operation.key,
    kind: operation.kind,
    session: operation.session,
    agent: operation.agent,
    status: operation.status,
    attempt: operation.attempt,
    startedAt: operation.startedAt,
    endedAt: operation.endedAt,
    error: operation.error === null ? null : clipError(operation.error),
    reusedFrom: operation.reusedFrom,
  };
}

function flatten(runs: readonly ExecutionRun[]): ExecutionRun[] {
  const found: ExecutionRun[] = [];
  for (const run of runs) {
    found.push(run);
    found.push(...flatten(run.children));
  }
  return found;
}

function sessionKey(runId: number, session: string): string {
  return `${runId}:${session}`;
}

/**
 * Each session's state from its own agent operations: a live one wins (the agent works, waits for a slot or waits to
 * retry), then failed, cancelled and done. A session's `ended` cannot show this, because a shared session ends its
 * first step while its second still works.
 */
function sessionStates(nodes: readonly ExecutionRun[]): Map<string, SessionState> {
  const states = new Map<string, SessionState>();
  for (const node of nodes) {
    for (const operation of node.operations) {
      if ((operation.kind !== "agent" && operation.kind !== "subagent") || operation.session === null) continue;
      const key = sessionKey(node.id, operation.session);
      states.set(key, strongerState(states.get(key), sessionStateOf(operation.status, node)));
    }
  }
  return states;
}

function sessionStateOf(status: string, run: ExecutionRun): SessionState {
  if (status === "pending" || status === "running" || status === "waiting" || status === "sleeping") {
    // A run that ended while an operation still looked live did not leave that session running.
    if (run.status === "cancelled") return "cancelled";
    if (run.status === "completed" || run.status === "failed") return "failed";
    return "running";
  }
  if (status === "aborted") return "cancelled";
  if (status === "failed" || status === "faulted" || status === "orphaned") return "failed";
  return "done";
}

const STATE_RANK: Record<SessionState, number> = { done: 0, cancelled: 1, failed: 2, running: 3 };

function strongerState(before: SessionState | undefined, next: SessionState): SessionState {
  if (before === undefined) return next;
  return STATE_RANK[next] > STATE_RANK[before] ? next : before;
}

/** Earliest start and latest end of each session's agent operations, both from Durable's task records. */
function sessionTimes(nodes: readonly ExecutionRun[]): Map<string, { created: number | null; ended: number | null }> {
  const times = new Map<string, { created: number | null; ended: number | null }>();
  for (const node of nodes) {
    for (const operation of node.operations) {
      if (operation.session === null) continue;
      const key = sessionKey(node.id, operation.session);
      const time = times.get(key) ?? { created: null, ended: null };
      if (operation.startedAt !== null) {
        time.created = time.created === null ? operation.startedAt : Math.min(time.created, operation.startedAt);
      }
      if (operation.endedAt !== null) {
        time.ended = time.ended === null ? operation.endedAt : Math.max(time.ended, operation.endedAt);
      }
      times.set(key, time);
    }
  }
  return times;
}

function retryOf(trigger: Trigger): number | null {
  return refId(trigger, "retry");
}

/** The numeric execution ID a retry or a branch ref names, or null. */
function refId(trigger: Trigger, kind: "retry" | "branch"): number | null {
  if (trigger.kind !== kind || trigger.ref === undefined || !/^\d+$/.test(trigger.ref)) return null;
  const id = Number(trigger.ref);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** The stable id of the database, created in its first open and kept there. */
async function readDatabaseId(harness: Harness): Promise<string> {
  return harness.commit(async (tx: Tx) => {
    const doc = await tx.doc(DatabaseId);
    if (doc.id === "") doc.id = randomUUID();
    return doc.id;
  }, BACKGROUND_CONTEXT);
}

let versionCache: string | undefined;

/** The package version from package.json, or "unknown" when the file is not readable. */
async function packageVersion(): Promise<string> {
  if (versionCache !== undefined) return versionCache;
  try {
    const text = await readFile(new URL("../../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(text) as unknown; // package.json is JSON data
    const version = typeof parsed === "object" && parsed !== null && "version" in parsed ? parsed.version : undefined;
    versionCache = typeof version === "string" ? version : "unknown";
  } catch {
    versionCache = "unknown";
  }
  return versionCache;
}

/** One file's size with its write-ahead log, or 0 when it does not exist yet. */
async function fileSize(path: string): Promise<number> {
  let total = 0;
  for (const suffix of ["", "-wal"]) {
    try {
      const info = await stat(`${path}${suffix}`);
      if (info.isFile()) total += info.size;
    } catch {
      // A missing or inaccessible file has size 0 for the answer.
    }
  }
  return total;
}

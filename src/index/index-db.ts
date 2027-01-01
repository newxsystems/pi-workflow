// The index file: its schema, one transaction per execution, and every search query with bound parameters.
import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { RunStatus, ShownStatus } from "../engine/runs.ts";
import type { Trigger } from "../engine/run-doc.ts";
import { tagProblem } from "../engine/tags.ts";
import {
  BadFilter,
  type AgentSummaryRow,
  type ExecutionPage,
  type ExecutionQuery,
  type ExecutionRow,
  type SessionGroupRow,
  type SessionGroupsQuery,
  type SessionPage,
  type SessionQuery,
  type SessionRow,
  type SessionState,
  type StatusCounts,
  type SummaryQuery,
  type SummaryRow,
  type TriggerKind,
} from "./search.ts";

/** The index schema version; another one deletes and rebuilds the file. */
export const INDEX_SCHEMA_VERSION = "6";

const META_SCHEMA = "schema";
const META_DATABASE = "database";
const DEFAULT_LIMIT = 50;
/** The sidebar's page: at most this many executions, and at most this many sessions under each. */
const DEFAULT_GROUP_LIMIT = 50;
const GROUP_LIMIT_MAX = 100;
const GROUP_SESSION_LIMIT = 100;

const STATUSES: readonly ShownStatus[] = ["running", "waiting", "idle", "completed", "failed", "cancelled"];
const TRIGGER_KINDS: readonly TriggerKind[] = ["manual", "webhook", "schedule", "retry", "branch"];

type Param = number | string | null;
type Row = Record<string, unknown>;

/** One execution's row, flattened from the run tree the readers return. */
export type IndexExecution = {
  id: number;
  workflow: string;
  version: number;
  status: ShownStatus;
  pausedAt: number | null;
  startKey: string;
  trigger: Trigger;
  created: number;
  ended: number | null;
  error: string | null;
  runCount: number;
  operationCount: number;
  sessionCount: number;
  tokens: number;
  cost: number;
  retryOf: number | null;
  /** The execution this one branches and the operation key it starts from. */
  branchOf: number | null;
  branchAt: string | null;
  /** Every run task of this execution was terminal when the pass read them. */
  final: boolean;
};

export type IndexRun = {
  id: number;
  executionId: number;
  parentRunId: number | null;
  parentKey: string | null;
  workflow: string;
  version: number;
  startKey: string;
  trigger: Trigger | null;
  status: RunStatus;
  created: number;
  ended: number | null;
  error: string | null;
};

export type IndexOperation = {
  runId: number;
  key: string;
  kind: string;
  session: string | null;
  agent: string | null;
  status: string;
  attempt: number | null;
  startedAt: number | null;
  endedAt: number | null;
  error: string | null;
  /** The source run of an operation a branch reused; null otherwise. */
  reusedFrom: number | null;
};

export type IndexSession = {
  conversationId: number;
  executionId: number;
  runId: number;
  session: string;
  agent: string | null;
  modelProvider: string | null;
  modelId: string | null;
  thinking: string | null;
  tools: readonly string[];
  created: number | null;
  ended: number | null;
  /** From the agent operations of the same run and session: a live one wins, then failed, cancelled, done. */
  state: SessionState;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  tokens: number;
  cost: number;
};

export type IndexEvent = {
  entryId: number;
  executionId: number;
  runId: number;
  at: number;
  type: string;
  key: string | null;
  status: string | null;
  error: string | null;
};

/** Everything one pass replaces for one execution; events are only the ones not indexed yet. */
export type ExecutionWrite = {
  execution: IndexExecution;
  tags: Record<string, string>;
  runs: readonly IndexRun[];
  operations: readonly IndexOperation[];
  sessions: readonly IndexSession[];
  events: readonly IndexEvent[];
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS executions (
  id INTEGER PRIMARY KEY,
  workflow TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  paused_at INTEGER,
  start_key TEXT NOT NULL,
  workflow_lower TEXT NOT NULL,
  start_key_lower TEXT NOT NULL,
  trigger_kind TEXT NOT NULL,
  trigger_name TEXT,
  created INTEGER NOT NULL,
  ended INTEGER,
  error TEXT,
  run_count INTEGER NOT NULL,
  operation_count INTEGER NOT NULL,
  session_count INTEGER NOT NULL,
  tokens INTEGER NOT NULL,
  cost REAL NOT NULL,
  retry_of INTEGER,
  branch_of INTEGER,
  branch_at TEXT,
  final INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS executions_workflow ON executions (workflow, version, id);
CREATE INDEX IF NOT EXISTS executions_version ON executions (version, id);
CREATE INDEX IF NOT EXISTS executions_status ON executions (status, id);
CREATE INDEX IF NOT EXISTS executions_created ON executions (created, id);
CREATE INDEX IF NOT EXISTS executions_start_key ON executions (start_key, id);
CREATE INDEX IF NOT EXISTS executions_trigger ON executions (trigger_kind, trigger_name, id);
CREATE INDEX IF NOT EXISTS executions_retry_of ON executions (retry_of);
CREATE INDEX IF NOT EXISTS executions_branch_of ON executions (branch_of);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  execution_id INTEGER NOT NULL,
  parent_run_id INTEGER,
  parent_key TEXT,
  workflow TEXT NOT NULL,
  version INTEGER NOT NULL,
  start_key TEXT NOT NULL,
  trigger_kind TEXT,
  trigger_name TEXT,
  status TEXT NOT NULL,
  created INTEGER NOT NULL,
  ended INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS runs_execution ON runs (execution_id);
CREATE INDEX IF NOT EXISTS runs_workflow ON runs (workflow, version);
CREATE TABLE IF NOT EXISTS tags (
  execution_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (execution_id, key)
);
CREATE INDEX IF NOT EXISTS tags_lookup ON tags (key, value, execution_id);
CREATE TABLE IF NOT EXISTS operations (
  run_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  execution_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  session TEXT,
  agent TEXT,
  status TEXT NOT NULL,
  attempt INTEGER,
  started_at INTEGER,
  ended_at INTEGER,
  error TEXT,
  reused_from INTEGER,
  PRIMARY KEY (run_id, key)
);
CREATE INDEX IF NOT EXISTS operations_execution ON operations (execution_id);
CREATE INDEX IF NOT EXISTS operations_session ON operations (session);
CREATE TABLE IF NOT EXISTS sessions (
  conversation_id INTEGER PRIMARY KEY,
  execution_id INTEGER NOT NULL,
  run_id INTEGER NOT NULL,
  session TEXT NOT NULL,
  agent TEXT,
  model_provider TEXT,
  model_id TEXT,
  thinking TEXT,
  tools TEXT NOT NULL,
  created INTEGER,
  ended INTEGER,
  state TEXT NOT NULL,
  input INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  reasoning INTEGER NOT NULL,
  tokens INTEGER NOT NULL,
  cost REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_execution ON sessions (execution_id);
CREATE INDEX IF NOT EXISTS sessions_execution_agent ON sessions (execution_id, agent);
CREATE INDEX IF NOT EXISTS sessions_agent ON sessions (agent, conversation_id);
CREATE INDEX IF NOT EXISTS sessions_model ON sessions (model_provider, model_id, conversation_id);
CREATE INDEX IF NOT EXISTS sessions_model_id ON sessions (model_id, conversation_id);
CREATE INDEX IF NOT EXISTS sessions_created ON sessions (created, conversation_id);
CREATE INDEX IF NOT EXISTS sessions_running ON sessions (execution_id) WHERE state = 'running';
CREATE TABLE IF NOT EXISTS events (
  entry_id INTEGER PRIMARY KEY,
  execution_id INTEGER NOT NULL,
  run_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  type TEXT NOT NULL,
  key TEXT,
  status TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS events_execution ON events (execution_id, entry_id);
CREATE INDEX IF NOT EXISTS events_run ON events (run_id, entry_id);
`;

/** The index of one open host. Every method is synchronous; the background loop awaits between calls. */
export class IndexDb {
  readonly #db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /**
   * Opens the index file. A missing, unreadable or foreign file is deleted and created again. `databaseId` is the
   * stable id of the Durable database this index copies, so an index copied from another database is noticed.
   */
  static open(path: string, databaseId: string): IndexDb {
    let db: DatabaseSync;
    try {
      db = openFile(path);
    } catch {
      deleteIndexFiles(path);
      db = openFile(path);
    }
    const schema = metaValue(db, META_SCHEMA);
    const owner = metaValue(db, META_DATABASE);
    if (schema === INDEX_SCHEMA_VERSION && owner === databaseId) return new IndexDb(db);
    db.close();
    deleteIndexFiles(path);
    const fresh = openFile(path);
    try {
      fresh.exec(SCHEMA);
      const set = fresh.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)");
      set.run(META_SCHEMA, INDEX_SCHEMA_VERSION);
      set.run(META_DATABASE, databaseId);
    } catch (error) {
      fresh.close();
      throw error;
    }
    return new IndexDb(fresh);
  }

  close(): void {
    this.#db.close();
  }

  /** How many event entries of one execution are already indexed; the next scan starts after it. */
  eventsFrom(executionId: number): number {
    const row = this.#db
      .prepare("SELECT COALESCE(MAX(entry_id), 0) AS newest FROM events WHERE execution_id = ?")
      .get(executionId);
    return row === undefined ? 0 : numberAt(row, "newest");
  }

  maxExecutionId(): number {
    const row = this.#db.prepare("SELECT COALESCE(MAX(id), 0) AS newest FROM executions").get();
    return row === undefined ? 0 : numberAt(row, "newest");
  }

  notFinalIds(): number[] {
    const rows = this.#db.prepare("SELECT id FROM executions WHERE final = 0 ORDER BY id").all();
    return rows.map((row) => numberAt(row, "id"));
  }

  executionsCount(): number {
    const row = this.#db.prepare("SELECT COUNT(*) AS n FROM executions").get();
    return row === undefined ? 0 : numberAt(row, "n");
  }

  executionsByStatus(): StatusCounts {
    const counts = emptyStatusCounts();
    const rows = this.#db.prepare("SELECT status, COUNT(*) AS n FROM executions GROUP BY status").all();
    for (const row of rows) {
      const status = statusAt(textAt(row, "status"));
      if (status !== undefined) counts[status] = numberAt(row, "n");
    }
    return counts;
  }

  /** Replaces every row of one execution in one transaction; its indexed events stay and new ones are added. */
  write(write: ExecutionWrite): void {
    const db = this.#db;
    let began = false;
    try {
      db.exec("BEGIN IMMEDIATE");
      began = true;
      const executionId = write.execution.id;
      db.prepare("DELETE FROM runs WHERE execution_id = ?").run(executionId);
      db.prepare("DELETE FROM tags WHERE execution_id = ?").run(executionId);
      db.prepare("DELETE FROM operations WHERE execution_id = ?").run(executionId);
      db.prepare("DELETE FROM sessions WHERE execution_id = ?").run(executionId);
      db.prepare("DELETE FROM executions WHERE id = ?").run(executionId);
      const execution = write.execution;
      db.prepare(
        "INSERT INTO executions (id, workflow, version, status, paused_at, start_key, workflow_lower, start_key_lower, " +
          "trigger_kind, trigger_name, created, ended, error, run_count, operation_count, session_count, tokens, cost, " +
          "retry_of, branch_of, branch_at, final) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        execution.id,
        execution.workflow,
        execution.version,
        execution.status,
        execution.pausedAt,
        execution.startKey,
        execution.workflow.toLowerCase(),
        execution.startKey.toLowerCase(),
        execution.trigger.kind,
        execution.trigger.name ?? null,
        execution.created,
        execution.ended,
        execution.error,
        execution.runCount,
        execution.operationCount,
        execution.sessionCount,
        execution.tokens,
        execution.cost,
        execution.retryOf,
        execution.branchOf,
        execution.branchAt,
        execution.final ? 1 : 0,
      );
      const insertRun = db.prepare(
        "INSERT INTO runs (id, execution_id, parent_run_id, parent_key, workflow, version, start_key, " +
          "trigger_kind, trigger_name, status, created, ended, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const run of write.runs) {
        insertRun.run(
          run.id,
          run.executionId,
          run.parentRunId,
          run.parentKey,
          run.workflow,
          run.version,
          run.startKey,
          run.trigger?.kind ?? null,
          run.trigger?.name ?? null,
          run.status,
          run.created,
          run.ended,
          run.error,
        );
      }
      const insertTag = db.prepare("INSERT INTO tags (execution_id, key, value) VALUES (?, ?, ?)");
      for (const [key, value] of Object.entries(write.tags)) insertTag.run(executionId, key, value);
      const insertOperation = db.prepare(
        "INSERT INTO operations (run_id, key, execution_id, kind, session, agent, status, attempt, started_at, " +
          "ended_at, error, reused_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const operation of write.operations) {
        insertOperation.run(
          operation.runId,
          operation.key,
          executionId,
          operation.kind,
          operation.session,
          operation.agent,
          operation.status,
          operation.attempt,
          operation.startedAt,
          operation.endedAt,
          operation.error,
          operation.reusedFrom,
        );
      }
      const insertSession = db.prepare(
        "INSERT INTO sessions (conversation_id, execution_id, run_id, session, agent, model_provider, model_id, " +
          "thinking, tools, created, ended, state, input, output, cache_read, cache_write, reasoning, tokens, cost) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const session of write.sessions) {
        insertSession.run(
          session.conversationId,
          executionId,
          session.runId,
          session.session,
          session.agent,
          session.modelProvider,
          session.modelId,
          session.thinking,
          JSON.stringify(session.tools),
          session.created,
          session.ended,
          session.state,
          session.input,
          session.output,
          session.cacheRead,
          session.cacheWrite,
          session.reasoning,
          session.tokens,
          session.cost,
        );
      }
      const insertEvent = db.prepare(
        "INSERT OR REPLACE INTO events (entry_id, execution_id, run_id, at, type, key, status, error) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const event of write.events) {
        insertEvent.run(
          event.entryId,
          executionId,
          event.runId,
          event.at,
          event.type,
          event.key,
          event.status,
          event.error,
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      if (began) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // The transaction may already be gone; the caller reports the original failure.
        }
      }
      throw error;
    }
  }

  executions(query: ExecutionQuery = {}): { rows: ExecutionRow[]; cursor?: string } {
    const conditions: string[] = [];
    const params: Param[] = [];
    if (query.workflow !== undefined) {
      conditions.push("e.workflow = ?");
      params.push(query.workflow);
    }
    if (query.version !== undefined) {
      if (!Number.isInteger(query.version) || query.version < 1) {
        throw new BadFilter(`Invalid version: ${String(query.version)}`);
      }
      conditions.push("e.version = ?");
      params.push(query.version);
    }
    if (query.status !== undefined) {
      if (!STATUSES.includes(query.status)) throw new BadFilter(`Invalid status: ${String(query.status)}`);
      conditions.push("e.status = ?");
      params.push(query.status);
    }
    if (query.paused !== undefined) {
      conditions.push(query.paused ? "e.paused_at IS NOT NULL" : "e.paused_at IS NULL");
    }
    if (query.startKey !== undefined) {
      conditions.push("e.start_key = ?");
      params.push(query.startKey);
    }
    if (query.trigger !== undefined) {
      const trigger = query.trigger;
      if (!TRIGGER_KINDS.includes(trigger.kind)) throw new BadFilter(`Invalid trigger: ${String(trigger.kind)}`);
      conditions.push("e.trigger_kind = ?");
      params.push(trigger.kind);
      if (trigger.name !== undefined) {
        if (typeof trigger.name !== "string" || trigger.name === "") {
          throw new BadFilter(`Invalid trigger name: ${String(trigger.name)}`);
        }
        conditions.push("e.trigger_name = ?");
        params.push(trigger.name);
      }
    }
    if (query.tags !== undefined) {
      for (const [key, value] of Object.entries(query.tags)) {
        const problem = tagProblem(key, value);
        if (problem !== undefined) throw new BadFilter(`Invalid tag "${key}": ${problem}`);
        conditions.push("e.id IN (SELECT execution_id FROM tags WHERE key = ? AND value = ?)");
        params.push(key, value);
      }
    }
    if (query.since !== undefined) {
      conditions.push("e.created >= ?");
      params.push(timeBound(query.since, "since"));
    }
    if (query.until !== undefined) {
      conditions.push("e.created <= ?");
      params.push(timeBound(query.until, "until"));
    }
    const limit = pageLimit(query.limit);
    const after = pageCursor(query.cursor);
    if (after !== undefined) {
      conditions.push("e.id < ?");
      params.push(after);
    }
    const where = conditions.length === 0 ? "" : ` WHERE ${conditions.join(" AND ")}`;
    const sql =
      "SELECT e.*, (SELECT MAX(n.id) FROM executions n WHERE n.retry_of = e.id) AS retried_by, " +
      "(SELECT MAX(n.id) FROM executions n WHERE n.branch_of = e.id) AS branched_by " +
      `FROM executions e${where} ORDER BY e.id DESC LIMIT ?`;
    const rows = this.#db.prepare(sql).all(...params, limit + 1);
    const page = rows.slice(0, limit);
    const executions = page.map((row) => this.#executionRow(row));
    const last = executions.at(-1);
    return {
      rows: executions,
      ...(rows.length > limit && last !== undefined ? { cursor: String(last.id) } : {}),
    };
  }

  sessions(query: SessionQuery = {}): { rows: SessionRow[]; cursor?: string } {
    const conditions: string[] = [];
    const params: Param[] = [];
    if (query.execution !== undefined) {
      if (!Number.isInteger(query.execution) || query.execution < 1) {
        throw new BadFilter(`Invalid execution: ${String(query.execution)}`);
      }
      conditions.push("s.execution_id = ?");
      params.push(query.execution);
    }
    if (query.workflow !== undefined) {
      conditions.push("e.workflow = ?");
      params.push(query.workflow);
    }
    if (query.agent !== undefined) {
      conditions.push("s.agent = ?");
      params.push(query.agent);
    }
    if (query.model !== undefined) {
      const model = query.model;
      if (typeof model.modelId !== "string" || model.modelId === "") {
        throw new BadFilter(`Invalid model: ${String(model.modelId)}`);
      }
      conditions.push("s.model_id = ?");
      params.push(model.modelId);
      if (model.provider !== undefined) {
        conditions.push("s.model_provider = ?");
        params.push(model.provider);
      }
    }
    if (query.since !== undefined) {
      conditions.push("s.created >= ?");
      params.push(timeBound(query.since, "since"));
    }
    if (query.until !== undefined) {
      conditions.push("s.created <= ?");
      params.push(timeBound(query.until, "until"));
    }
    const limit = pageLimit(query.limit);
    const after = pageCursor(query.cursor);
    if (after !== undefined) {
      conditions.push("s.conversation_id < ?");
      params.push(after);
    }
    const where = conditions.length === 0 ? "" : ` WHERE ${conditions.join(" AND ")}`;
    const sql =
      "SELECT s.* FROM sessions s JOIN executions e ON e.id = s.execution_id" +
      `${where} ORDER BY s.conversation_id DESC LIMIT ?`;
    const rows = this.#db.prepare(sql).all(...params, limit + 1);
    const page = rows.slice(0, limit);
    const sessions = page.map((row) => sessionRow(row));
    const last = sessions.at(-1);
    return {
      rows: sessions,
      ...(rows.length > limit && last !== undefined ? { cursor: String(last.conversation) } : {}),
    };
  }

  /**
   * One sidebar page: executions by start time, newest first, each with its matching sessions in start order. A page
   * holds at most 100 executions and each execution lists at most 100 sessions; `more` counts the rest.
   */
  sessionGroups(query: SessionGroupsQuery = {}): { rows: SessionGroupRow[]; cursor?: string } {
    const text = query.text;
    if (text !== undefined && (typeof text !== "string" || text.length > 200)) {
      throw new BadFilter("Invalid text: at most 200 characters");
    }
    const agents = query.agents ?? [];
    if (!Array.isArray(agents)) throw new BadFilter("Invalid agent: it must be a list");
    for (const agent of agents) {
      if (typeof agent !== "string" || agent === "") throw new BadFilter("Invalid agent: it must not be empty");
    }
    if (query.running !== undefined && typeof query.running !== "boolean") {
      throw new BadFilter(`Invalid running: ${String(query.running)}`);
    }
    const limit = groupLimit(query.limit);
    const after = groupCursor(query.cursor);
    const sessionConditions: string[] = [];
    const sessionParams: Param[] = [];
    if (agents.length > 0) {
      sessionConditions.push(`s.agent IN (${agents.map(() => "?").join(", ")})`);
      sessionParams.push(...agents);
    }
    if (query.running === true) sessionConditions.push("s.state = 'running'");
    const sessionWhere = sessionConditions.length === 0 ? "" : ` AND ${sessionConditions.join(" AND ")}`;
    const conditions: string[] = [];
    const params: Param[] = [];
    // With no agent or running filter an execution without sessions is shown too, as the sidebar draws it.
    // A correlated exists stops at the first matching session of each execution; a subquery would collect and sort
    // every matching execution before the page limit applies.
    if (sessionWhere !== "") {
      conditions.push(
        `EXISTS (SELECT 1 FROM sessions s WHERE s.execution_id = e.id${sessionWhere} LIMIT 1)`,
      );
      params.push(...sessionParams);
    }
    if (text !== undefined && text !== "") {
      // Both sides are folded by JavaScript, so case-insensitivity is not limited to ASCII; instr keeps `%` and `_`
      // plain text.
      const wanted = text.toLowerCase();
      conditions.push(
        "(instr(e.workflow_lower, ?) > 0 OR instr(e.start_key_lower, ?) > 0 OR " +
          "EXISTS (SELECT 1 FROM tags t WHERE t.execution_id = e.id AND t.key = 'lead' AND instr(lower(t.value), ?) > 0))",
      );
      params.push(wanted, wanted, wanted);
    }
    if (after !== undefined) {
      conditions.push("(e.created < ? OR (e.created = ? AND e.id < ?))");
      params.push(after.created, after.created, after.id);
    }
    const where = conditions.length === 0 ? "" : ` WHERE ${conditions.join(" AND ")}`;
    const found = this.#db
      .prepare(
        "SELECT e.id, e.workflow, e.version, e.status, e.paused_at, e.start_key, e.created, e.tokens, e.cost, " +
          "(SELECT value FROM tags WHERE execution_id = e.id AND key = 'lead') AS lead, " +
          "(SELECT MAX(n.id) FROM executions n WHERE n.retry_of = e.id) AS retried_by " +
          `FROM executions e${where} ORDER BY e.created DESC, e.id DESC LIMIT ?`,
      )
      .all(...params, limit + 1);
    const page = found.slice(0, limit);
    const sessions = this.#db.prepare(
      "SELECT s.conversation_id, s.run_id, s.session, s.agent, s.state, COUNT(*) OVER () AS matched, " +
        "SUM(CASE WHEN s.state = 'running' THEN 1 ELSE 0 END) OVER () AS running_count " +
        `FROM sessions s WHERE s.execution_id = ?${sessionWhere} ` +
        "ORDER BY (s.created IS NULL), s.created, s.conversation_id LIMIT ?",
    );
    const rows = page.map((row) => {
      const listed = sessions.all(numberAt(row, "id"), ...sessionParams, GROUP_SESSION_LIMIT);
      const first = listed[0];
      const matched = first === undefined ? 0 : numberAt(first, "matched");
      const running = first === undefined ? 0 : numberAt(first, "running_count");
      const items = listed.map((session) => ({
        conversation: numberAt(session, "conversation_id"),
        run: numberAt(session, "run_id"),
        session: textAt(session, "session"),
        agent: optionalTextAt(session, "agent"),
        state: sessionStateAt(textAt(session, "state")),
      }));
      return {
        id: numberAt(row, "id"),
        workflow: textAt(row, "workflow"),
        version: numberAt(row, "version"),
        status: statusAt(textAt(row, "status")) ?? "running",
        pausedAt: optionalNumberAt(row, "paused_at"),
        startKey: textAt(row, "start_key"),
        lead: optionalTextAt(row, "lead"),
        retriedBy: optionalNumberAt(row, "retried_by"),
        created: numberAt(row, "created"),
        tokens: numberAt(row, "tokens"),
        cost: numberAt(row, "cost"),
        sessions: matched,
        running,
        more: matched - items.length,
        items,
      };
    });
    const last = page.at(-1);
    return {
      rows,
      ...(found.length > limit && last !== undefined
        ? { cursor: `${numberAt(last, "created")}:${numberAt(last, "id")}` }
        : {}),
    };
  }

  /** The agent names that have sessions, sorted; a name the app no longer defines stays while its sessions do. */
  agents(): string[] {
    const rows = this.#db
      .prepare("SELECT DISTINCT agent FROM sessions WHERE agent IS NOT NULL ORDER BY agent")
      .all();
    return rows.map((row) => textAt(row, "agent"));
  }

  summary(query: SummaryQuery = {}): SummaryRow[] {
    const { where, params } = createdWithin(query);
    const rows = this.#db
      .prepare(
        "SELECT workflow, status, AVG(ended - created) AS average, COUNT(*) AS n, COALESCE(SUM(tokens), 0) AS tokens, " +
          `COALESCE(SUM(cost), 0) AS cost FROM executions${where} GROUP BY workflow, status ORDER BY workflow`,
      )
      .all(...params);
    const byWorkflow = new Map<string, SummaryRow>();
    for (const row of rows) {
      const workflow = textAt(row, "workflow");
      let entry = byWorkflow.get(workflow);
      if (entry === undefined) {
        entry = { workflow, counts: emptyStatusCounts(), tokens: 0, cost: 0, averageMs: null };
        byWorkflow.set(workflow, entry);
      }
      const status = statusAt(textAt(row, "status"));
      if (status !== undefined) entry.counts[status] = numberAt(row, "n");
      if (status === "completed") entry.averageMs = optionalNumberAt(row, "average");
      entry.tokens += numberAt(row, "tokens");
      entry.cost += numberAt(row, "cost");
    }
    return [...byWorkflow.values()];
  }

  /**
   * Sessions begun in the time, by agent, model and thinking level. A session begins with its first own step: one that a
   * branch reused did no work here, and its time is that of the run it came from.
   */
  agentSummary(query: SummaryQuery = {}): AgentSummaryRow[] {
    const { where, params } = createdWithin(query);
    const groupOf = "s.agent, s.model_provider, s.model_id, s.thinking";
    const ownStep = "o.kind IN ('agent', 'subagent') AND o.reused_from IS NULL";
    // The + keeps SQLite from looking steps up by session name, which thousands of runs share: that took minutes, not milliseconds.
    const begun = "SELECT x.run_id, x.session, x.agent, x.model_provider, x.model_id, x.thinking, x.tokens, x.cost, " +
      `MIN(o.started_at) AS created FROM sessions x JOIN operations o ON o.run_id = x.run_id AND +o.session = x.session ` +
      `WHERE ${ownStep} GROUP BY x.conversation_id`;
    const chosen = `(SELECT * FROM (${begun})${where}) s`;
    const byGroup = new Map<string, AgentSummaryRow>();
    const keyOf = (row: Row): string => JSON.stringify([row["agent"], row["model_provider"], row["model_id"], row["thinking"]]);
    const sessions = this.#db.prepare(
      `SELECT ${groupOf}, COUNT(*) AS n, SUM(s.tokens) AS tokens, SUM(s.cost) AS cost FROM ${chosen} GROUP BY ${groupOf} ORDER BY ${groupOf}`,
    ).all(...params);
    for (const row of sessions) {
      const provider = optionalTextAt(row, "model_provider");
      byGroup.set(keyOf(row), {
        agent: optionalTextAt(row, "agent"),
        model: provider === null ? null : `${provider}/${textAt(row, "model_id")}`,
        thinking: optionalTextAt(row, "thinking"),
        sessions: numberAt(row, "n"),
        steps: emptyStatusCounts(),
        tokens: numberAt(row, "tokens"),
        cost: numberAt(row, "cost"),
        averageStepMs: null,
      });
    }
    const steps = this.#db.prepare(
      `SELECT ${groupOf}, o.status, COUNT(*) AS n, AVG(o.ended_at - o.started_at) AS average FROM ${chosen} ` +
        "JOIN operations o ON o.run_id = s.run_id AND +o.session = s.session " +
        `WHERE ${ownStep} GROUP BY ${groupOf}, o.status`,
    ).all(...params);
    for (const row of steps) {
      const entry = byGroup.get(keyOf(row));
      const status = statusAt(textAt(row, "status"));
      if (entry === undefined || status === undefined) continue;
      entry.steps[status] = numberAt(row, "n");
      if (status === "completed") entry.averageStepMs = optionalNumberAt(row, "average");
    }
    return [...byGroup.values()];
  }

  #executionRow(row: Row): ExecutionRow {
    const id = numberAt(row, "id");
    const created = numberAt(row, "created");
    const ended = optionalNumberAt(row, "ended");
    const triggerName = optionalTextAt(row, "trigger_name");
    const trigger: Trigger = triggerName === null
      ? { kind: triggerKindAt(textAt(row, "trigger_kind")) }
      : { kind: triggerKindAt(textAt(row, "trigger_kind")), name: triggerName };
    const tags: Record<string, string> = {};
    const tagRows = this.#db.prepare("SELECT key, value FROM tags WHERE execution_id = ? ORDER BY key").all(id);
    for (const tag of tagRows) tags[textAt(tag, "key")] = textAt(tag, "value");
    return {
      id,
      workflow: textAt(row, "workflow"),
      version: numberAt(row, "version"),
      status: statusAt(textAt(row, "status")) ?? "running",
      pausedAt: optionalNumberAt(row, "paused_at"),
      startKey: textAt(row, "start_key"),
      trigger,
      tags,
      created,
      ended,
      duration: ended === null ? null : ended - created,
      error: optionalTextAt(row, "error"),
      runs: numberAt(row, "run_count"),
      operations: numberAt(row, "operation_count"),
      sessions: numberAt(row, "session_count"),
      tokens: numberAt(row, "tokens"),
      cost: numberAt(row, "cost"),
      retryOf: optionalNumberAt(row, "retry_of"),
      retriedBy: optionalNumberAt(row, "retried_by"),
      branchOf: optionalNumberAt(row, "branch_of"),
      branchAt: optionalTextAt(row, "branch_at"),
      branchedBy: optionalNumberAt(row, "branched_by"),
    };
  }
}

function createdWithin(query: SummaryQuery): { where: string; params: Param[] } {
  const conditions: string[] = [];
  const params: Param[] = [];
  if (query.since !== undefined) {
    conditions.push("created >= ?");
    params.push(timeBound(query.since, "since"));
  }
  if (query.until !== undefined) {
    conditions.push("created <= ?");
    params.push(timeBound(query.until, "until"));
  }
  return { where: conditions.length === 0 ? "" : ` WHERE ${conditions.join(" AND ")}`, params };
}

/** The counts of one workflow or of the whole index, with every status present. */
export function emptyStatusCounts(): StatusCounts {
  return { running: 0, waiting: 0, idle: 0, completed: 0, failed: 0, cancelled: 0 };
}

function openFile(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  // WAL keeps a reader from waiting for the writer of one pass.
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 1000");
  return db;
}

export function deleteIndexFiles(path: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
}

function metaValue(db: DatabaseSync, key: string): string | undefined {
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row === undefined ? undefined : textAt(row, "value");
  } catch {
    // A file that is not this schema has no meta table; it is rebuilt like one with another version.
    return undefined;
  }
}

function sessionRow(row: Row): SessionRow {
  const provider = optionalTextAt(row, "model_provider");
  const modelId = optionalTextAt(row, "model_id");
  return {
    conversation: numberAt(row, "conversation_id"),
    execution: numberAt(row, "execution_id"),
    run: numberAt(row, "run_id"),
    session: textAt(row, "session"),
    agent: optionalTextAt(row, "agent"),
    model: modelId === null ? null : { provider: provider ?? "", modelId },
    thinking: optionalTextAt(row, "thinking"),
    tools: parseNames(textAt(row, "tools")),
    created: optionalNumberAt(row, "created"),
    ended: optionalNumberAt(row, "ended"),
    running: textAt(row, "state") === "running",
    tokens: numberAt(row, "tokens"),
    cost: numberAt(row, "cost"),
  };
}

function parseNames(text: string): string[] {
  try {
    const parsed = JSON.parse(text) as unknown; // the index wrote a JSON array of tool names
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((name): name is string => typeof name === "string");
  } catch {
    return [];
  }
}

function timeBound(value: number, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new BadFilter(`Invalid ${name}: ${String(value)}`);
  return value;
}

function pageLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (!Number.isInteger(value) || value < 1 || value > 500) {
    throw new BadFilter(`Invalid limit: ${String(value)} (at most 500)`);
  }
  return value;
}

function pageCursor(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new BadFilter(`Invalid cursor: ${value}`);
  return Number(value);
}

/** The sidebar's page limit: 50 by default, at most 100. */
function groupLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_GROUP_LIMIT;
  if (!Number.isInteger(value) || value < 1 || value > GROUP_LIMIT_MAX) {
    throw new BadFilter(`Invalid limit: ${String(value)} (at most ${GROUP_LIMIT_MAX})`);
  }
  return value;
}

/** The sidebar's cursor is the last row's start time and id, so new executions do not shift the next page. */
function groupCursor(value: string | undefined): { created: number; id: number } | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d+):(\d+)$/.exec(value);
  if (match === null) throw new BadFilter(`Invalid cursor: ${value}`);
  const created = Number(match[1]);
  const id = Number(match[2]);
  if (!Number.isSafeInteger(created) || !Number.isSafeInteger(id)) throw new BadFilter(`Invalid cursor: ${value}`);
  return { created, id };
}

function sessionStateAt(text: string): SessionState {
  if (text === "running" || text === "failed" || text === "cancelled") return text;
  return "done";
}

function statusAt(text: string): ShownStatus | undefined {
  for (const status of STATUSES) if (status === text) return status;
  return undefined;
}

function triggerKindAt(text: string): TriggerKind {
  for (const kind of TRIGGER_KINDS) if (kind === text) return kind;
  return "manual";
}

function numberAt(row: Row, key: string): number {
  const value = row[key];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return 0;
}

function optionalNumberAt(row: Row, key: string): number | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return null;
}

function textAt(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
}

function optionalTextAt(row: Row, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : String(value);
}

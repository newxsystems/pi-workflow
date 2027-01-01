// openHost(): one SQLite storage, one process lock, the workflow registry, the run operations and the schedules.
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Models } from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  Harness,
  type ConversationId,
  type ConversationWatch,
  type Cursor,
  type EntryQuery,
  type EntryRecord,
  type Page,
  type Report,
  type TaskId,
} from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { AgentStep } from "../engine/agent-step.ts";
import { AnswerExtension, InvalidFinishTask } from "../engine/answer.ts";
import {
  defineAgent,
  hostToolsExtension,
  installAgentHost,
  removeAgentHost,
  type AgentDefinition,
} from "../engine/agents.ts";
import type { Workflow } from "../engine/context.ts";
import {
  isEnvironmentReference,
  type EnvironmentDefinition,
  type EnvironmentView,
  type WorkspaceInfo,
  type WorkspaceRemoval,
} from "../engine/environments.ts";
import { FinishExtensions } from "../engine/finish-tools.ts";
import { OpenSteps } from "../engine/open-steps.ts";
import { ReminderExtension } from "../engine/reminder-tools.ts";
import { sessionEnd } from "../engine/continue-session.ts";
import { miniAppStore, type MiniApps } from "../engine/mini-app.ts";
import { createRuns, type Runs, type RunId } from "../engine/runs.ts";
import type { SnapshotOptions, SnapshotStore } from "../engine/snapshots.ts";
import { DatabaseId } from "../index/database-id.ts";
import { createIndexer, type Indexer } from "../index/indexer.ts";
import type { Search } from "../index/search.ts";
import { IndexUnavailable } from "../index/search.ts";
import { SessionDoc, type SessionDocState } from "../engine/session-doc.ts";
import { AgentClock } from "../engine/agent-clock.ts";
import { PauseGateExtension } from "../engine/pause-gate.ts";
import type { Settings } from "../engine/setting-changes.ts";
import { firstValueOf, modelOf, type ModelOption, type Setting, valueOf } from "../engine/settings.ts";
import { HostLimits } from "../engine/slots.ts";
import { subagentExtensions } from "../engine/subagent-tool.ts";
import { Timer, WaitForEvent } from "../engine/waits.ts";
import {
  installSchedulePort,
  reconcileSchedules,
  removeSchedulePort,
  ScheduleTick,
  type ScheduleDefinition,
} from "../triggers/schedule.ts";
import { createSchedules, type Schedules } from "../triggers/schedule-pause.ts";
import { downtime, HostAlive } from "./alive.ts";
import { createEnvironmentTools } from "./local-environment.ts";
import { openCodemode, codemodeProblem, type CodemodeOptions, type CodemodeRuntime } from "./codemode.ts";
import { openSettings, type OpenSettings } from "./settings.ts";
import { checkSnapshots, createSnapshots } from "./snapshots.ts";
import { createSnapshotRetention, type SnapshotAdmin } from "./snapshot-retention.ts";
import { ProcessLock } from "./lock.ts";
import type { McpServerState } from "./mcp/manager.ts";
import { oldImagesPruner } from "./old-images.ts";
import { buildMcpRuntime, type McpOptions, type McpRuntime } from "./mcp/runtime.ts";

/** How long a conversation is quiet before its containers stop: quick replies find the browser as it was. */
const REST_AFTER_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** A failure of host code that is not a Durable task: the HTTP server, a webhook, or a schedule's poll. */
export type HostFailure =
  | { kind: "http" }
  | { kind: "webhook"; path: string }
  | { kind: "schedule"; name: string };

/** What a host reports: Durable's own reports, plus the failures of the code the host runs around it. */
export type HostReport =
  | Report
  | { readonly kind: "http_error"; readonly error: unknown }
  | { readonly kind: "webhook_error"; readonly path: string; readonly error: unknown }
  | { readonly kind: "schedule_error"; readonly name: string; readonly error: unknown }
  | { readonly kind: "index_error"; readonly error: unknown }
  | { readonly kind: "settings_error"; readonly error: unknown }
  | { readonly kind: "environment_error"; readonly error: unknown }
  | { readonly kind: "mcp_error"; readonly server: string; readonly error: unknown }
  | { readonly kind: "snapshot_error"; readonly error: unknown };

export type HostOptions = {
  database: string;
  workflows: Workflow[];
  agents?: readonly AgentDefinition[];
  environments?: Readonly<Record<string, EnvironmentDefinition>>;
  /**
   * How each workspace name is snapshotted, for directory checkpoints: one entry per workspace, keyed by the
   * `workspace` field of the environment references that name it. Without it a directory checkpoint is refused.
   */
  snapshots?: Readonly<Record<string, SnapshotOptions>>;
  /** How long the snapshot data of an ended execution is kept, in days: 1 to 3650, 30 by default. */
  snapshotRetention?: { readonly days?: number };
  mcp?: McpOptions;
  /**
   * Code mode: the model writes scripts that call the step's other tools. Turns on the token-saving presentation too:
   * MCP tools are then enabled but not offered, and a script reaches them through `tools.<name>` or `searchTools()`.
   */
  codemode?: CodemodeOptions;
  schedules?: readonly ScheduleDefinition[];
  models: Models;
  /** Every setting used anywhere in the app; without the list a setting has no value. */
  settings?: readonly Setting[];
  defaultModel: ModelOption;
  limits: { agents: number | Setting<number> };
  onReport?: (report: HostReport) => void;
};

export type Host = {
  runs: Runs;
  /** The schedules of this host, to list, pause and resume them. */
  schedules: Schedules;
  /** The settings of this host, to list and change them. */
  settings: Settings;
  /** The index copy; only searches read it. */
  search: Search;
  /** Every workflow registered in this host, for the API's workflow list and its name lookup. */
  workflows: readonly Workflow[];
  /** One session document, by its conversation; the HTTP API refuses transcripts of anything else. */
  session(conversationId: ConversationId): Promise<Readonly<SessionDocState> | undefined>;
  /** The session's live conversation view; the UI's event stream ends with `context`. */
  watchSession(conversationId: ConversationId, context: Context): Promise<ConversationWatch | undefined>;
  /** Entries of one session conversation, in the order the caller asks (the UI's earlier pages). */
  sessionEntries(
    conversationId: ConversationId,
    query: Omit<EntryQuery, "conversationId">,
    limit: number,
    context: Context,
  ): Promise<Page<EntryRecord, Cursor>>;
  /** The pages that agents wrote for people, for the connection that shows them. */
  miniApps: MiniApps;
  /** Every container and volume of one database, for `workspaces` and `GET /workspaces`. */
  workspaces(): Promise<WorkspaceInfo[]>;
  /** Removes every workspace of an execution, refused while that execution lives. */
  removeWorkspaces(executionId: number): Promise<WorkspaceRemoval>;
  /** Every configured MCP server with its place, state and last error, without secrets. */
  mcpServers(): McpServerState[];
  /** Snapshot retention: pins, drops, the list and a prune. */
  snapshots: SnapshotAdmin;
  /** Hands a host failure to `onReport`; the caller answers without details. */
  report(error: unknown, where: HostFailure): void;
  close(): Promise<void>;
};

/** Opens one host. A second host on the same database is refused until this one closes. */
export async function openHost(options: HostOptions): Promise<Host> {
  checkOptions(options);
  const lock = await ProcessLock.acquire(options.database);
  const snapshotHost = options.snapshots === undefined
    ? undefined
    : createSnapshots({ database: options.database, snapshots: options.snapshots });
  const snapshots: SnapshotStore | undefined = snapshotHost?.store;
  const retentionDays = options.snapshotRetention?.days ?? 30;
  const now = Date.now;
  const alive = new HostAlive(options.database, now);
  // A fresh id names this open of the database; no durable input holds it beyond the host limits document.
  const hostId = randomUUID();
  let storage: SqliteStorage | undefined;
  let harness: Harness | undefined;
  let indexer: Indexer | undefined;
  let settings: OpenSettings | undefined;
  let schedulesInstalled = false;
  let agentsInstalled = false;
  let mcpRuntime: McpRuntime | undefined;
  let codemode: CodemodeRuntime | undefined;
  let environmentsOpened = false;
  let databaseId = "";
  const environments = new Map<string, EnvironmentDefinition>();
  const report = (error: unknown, where: HostFailure): void => {
    if (options.onReport === undefined) return;
    if (where.kind === "http") options.onReport({ kind: "http_error", error });
    else if (where.kind === "webhook") options.onReport({ kind: "webhook_error", path: where.path, error });
    else options.onReport({ kind: "schedule_error", name: where.name, error });
  };
  try {
    const sqlite = await openNodeSqliteDatabase(options.database);
    storage = await SqliteStorage.open(sqlite);
    for (const [kind, definition] of Object.entries(options.environments ?? {})) {
      if (kind !== definition.kind) {
        throw new Error(`Environment "${kind}" declares kind "${definition.kind}"`);
      }
      environments.set(kind, definition);
    }
    const environmentTools = createEnvironmentTools(environments);
    const agents = new Map<string, AgentDefinition>();
    const defaultAgent = defineAgent({
      name: "default",
      model: options.defaultModel,
      thinking: "off",
      instructions: "",
      tools: [],
      environmentTools: [],
      mcp: {},
      maxTurns: 50,
    });
    agents.set(defaultAgent.name, defaultAgent);
    for (const agent of options.agents ?? []) {
      if (agents.has(agent.name)) throw new Error(`Two agents are named "${agent.name}"`);
      agents.set(agent.name, agent);
    }
    const hostTools = hostToolsExtension([...agents.values()]);
    const subagents = subagentExtensions(agents);
    const registry = createRegistry();
    const tasks = [
      AgentStep,
      AgentClock,
      InvalidFinishTask,
      WaitForEvent,
      Timer,
      ScheduleTick,
      ...options.workflows.map((workflow) => workflow.task),
    ];
    registry.install(defineExtension({ name: "pi-workflows", tasks }));
    // The fixed give_up extension every step selects; the same name keeps give_up for a step opened before M5b.
    registry.install(AnswerExtension);
    const finishes = new FinishExtensions(registry);
    registry.install(hostTools);
    registry.install(environmentTools);
    // Selected only by a reminders agent's conversation; installed so that selection can name it.
    registry.install(ReminderExtension);
    registry.install(PauseGateExtension);
    for (const extension of subagents.values()) registry.install(extension);
    harness = await Harness.open(
      storage,
      {
        models: options.models,
        registry,
        now,
        settings: {
          // A provider outage of about twenty minutes is retried rather than failing the step.
          retry: { enabled: true, maxRetries: 25, baseDelayMs: 2_000, maxAgentDelayMs: 60_000 },
        },
        env: async (target, context) => {
          const session = await target.read.snapshot(SessionDoc, target.conversationId, context);
          if (session === undefined) return undefined;
          const reference = session.environment;
          if (reference === null || !isEnvironmentReference(reference)) return undefined;
          const definition = environments.get(reference.kind);
          return definition?.create(reference, {
            databaseId,
            executionId: session.executionId,
            conversationId: target.conversationId,
          });
        },
        onReport: (report: Report) => options.onReport?.(report),
      },
      BACKGROUND_CONTEXT,
    );
    const openedSettings = await openSettings(
      harness,
      {
        settings: options.settings ?? [],
        agents: options.agents ?? [],
        schedules: options.schedules ?? [],
        defaultModel: options.defaultModel,
        limits: options.limits,
        models: options.models,
      },
      now,
      (error) => options.onReport?.({ kind: "settings_error", error }),
      async (query) => {
        if (indexer === undefined) throw new IndexUnavailable();
        return indexer.search.summary(query);
      },
    );
    settings = openedSettings;
    await harness.commit(async (tx) => {
      const database = await tx.doc(DatabaseId);
      if (database.id === "") database.id = randomUUID();
      databaseId = database.id;
      const limits = await tx.doc(HostLimits);
      limits.agents = valueOf(options.limits.agents);
      limits.hostId = hostId;
      limits.databaseId = database.id;
      const openedAt = now();
      limits.downMs = (limits.downMs ?? 0) + downtime(alive.last(), limits.openedAt, openedAt);
      limits.openedAt = openedAt;
    }, BACKGROUND_CONTEXT);
    alive.start();
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: modelOf(options.defaultModel) } });
    // Runs no longer live in the root; each start makes its own ownerless conversation with this model.
    await root.configure({ model: modelOf(options.defaultModel) }, BACKGROUND_CONTEXT);
    const runs = createRuns({
      storage,
      harness,
      now,
      defaultModel: options.defaultModel,
      models: options.models,
      workflows: options.workflows,
      environments,
      ...(snapshots === undefined ? {} : { snapshots }),
      ...(snapshotHost === undefined ? {} : { snapshotLock: snapshotHost.lock }),
    });
    // The index is a copy: it starts in the background and no run, trigger, delivery or route outside search
    // ever waits for it or fails with it.
    const index = createIndexer({
      database: options.database,
      rootConversationId: root.id,
      storage,
      harness,
      runs,
      workflows: options.workflows,
      report: (error) => options.onReport?.({ kind: "index_error", error }),
    });
    indexer = index;
    index.start();
    const openHarness = harness;
    const openStorage = storage;
    const executionRests = async (executionId: number): Promise<boolean> =>
      (await runs.get(executionId as RunId))?.idle === true; // execution IDs are top-level run task IDs
    let closed = false;
    const restTimers = new Map<number, NodeJS.Timeout>();
    /** Ends what runs in the environments of an execution that still rests. */
    const restExecution = async (executionId: number): Promise<void> => {
      if (!await executionRests(executionId)) return;
      mcpRuntime?.executionEnded(executionId);
      for (const definition of environments.values()) await definition.rest?.(executionId);
    };
    const environmentView: EnvironmentView = {
      databaseId,
      executionEndedAt: async (executionId) => {
        const record = await openHarness.getTask(executionId as TaskId, BACKGROUND_CONTEXT); // execution IDs are top-level run task IDs
        return record?.endedAt;
      },
      executionLive: async (executionId) => {
        const record = await openHarness.getTask(executionId as TaskId, BACKGROUND_CONTEXT); // execution IDs are top-level run task IDs
        if (record === undefined) return false;
        return record.state.status !== "terminal";
      },
      executionRests,
      report: (error) => options.onReport?.({ kind: "environment_error", error }),
    };
    for (const definition of environments.values()) {
      if (definition.open === undefined) continue;
      environmentsOpened = true;
      await definition.open(environmentView).catch((error: unknown) => {
        options.onReport?.({ kind: "environment_error", error });
      });
    }
    if (options.mcp !== undefined) {
      mcpRuntime = await buildMcpRuntime({
        options: options.mcp,
        agents: [...agents.values()],
        hostToolNames: (hostTools.tools ?? []).map((tool) => tool.name),
        environments,
        databaseId,
        deferred: options.codemode !== undefined,
        report: (server, error) => options.onReport?.({ kind: "mcp_error", server, error }),
      });
      registry.install(mcpRuntime.extension);
    }
    if (options.codemode !== undefined) {
      codemode = await openCodemode(options.codemode);
      registry.install(codemode.extension);
    }
    // Retention works on the durable records and the snapshot store: it is started before runs resume.
    const retention = snapshotHost === undefined
      ? undefined
      : createSnapshotRetention({
          database: options.database,
          retentionDays,
          storage: storage,
          harness: openHarness,
          workflows: options.workflows,
          data: snapshotHost.data,
          lock: snapshotHost.lock,
          now,
          report: (error) => options.onReport?.({ kind: "snapshot_error", error }),
        });
    const schedules = options.schedules ?? [];
    const definitions = new Map<string, ScheduleDefinition>();
    for (const schedule of schedules) definitions.set(schedule.name, schedule);
    const scheduleControl = createSchedules({ harness: openHarness, definitions, now });
    const miniApps = miniAppStore(openHarness, openStorage, agents);
    const pruneMiniApps = (): void => void miniApps.prune().catch((error: unknown) => {
      if (!closed) report(error, { kind: "http" });
    });
    installAgentHost(hostId, {
      definitions: agents,
      defaultModel: options.defaultModel,
      hostTools,
      environmentTools,
      subagents,
      environments,
      sessionEnd: (conversationId) => sessionEnd({ storage: openStorage, harness: openHarness, environments }, conversationId),
      runs,
      settings: openedSettings,
      schedules: scheduleControl,
      search: index.search,
      workflows: options.workflows,
      miniApps,
      finishes,
      ...(snapshots === undefined ? {} : { snapshots }),
      ...(mcpRuntime === undefined ? {} : { mcp: mcpRuntime.agentMcp }),
      ...(codemode === undefined ? {} : { codemode: { extension: codemode.extension, tools: codemode.tools } }),
      snapshotCaptured: (executionId, captured) => retention?.captured(executionId, captured),
      executionEnded: (executionId) => {
        mcpRuntime?.executionEnded(executionId);
        retention?.executionEnded(executionId);
        for (const definition of environments.values()) {
          void Promise.resolve(definition.released?.(executionId)).catch((error: unknown) => {
            options.onReport?.({ kind: "environment_error", error });
          });
        }
      },
      executionRests: (executionId) => {
        clearTimeout(restTimers.get(executionId));
        const timer = setTimeout(() => {
          restTimers.delete(executionId);
          void restExecution(executionId).catch((error: unknown) => options.onReport?.({ kind: "environment_error", error }));
        }, REST_AFTER_MS);
        timer.unref();
        restTimers.set(executionId, timer);
      },
      agentOf: async (conversationId, context) => {
        const conversation = await openHarness.conversation(conversationId, context);
        if (conversation === undefined) throw new Error(`Session conversation ${conversationId} is gone`);
        return conversation.agent(context);
      },
    });
    agentsInstalled = true;
    installSchedulePort(hostId, {
      definitions,
      startProblem: runs.startProblem,
      find: runs.find,
      startIn: runs.startIn,
      get: runs.get,
    });
    schedulesInstalled = true;
    await restoreFinishExtensions(harness, finishes);
    await reconcileSchedules({
      storage,
      harness,
      conversationId: root.id,
      schedules,
      now,
      report: (error, name) => report(error, { kind: "schedule", name }),
    });
    // The index is built in the background; opening does not wait for it before runs resume.
    retention?.start();
    harness.resume();
    pruneMiniApps();
    const miniAppPruner = setInterval(pruneMiniApps, DAY_MS);
    miniAppPruner.unref();
    const oldImages = oldImagesPruner(sqlite, openHarness, now, (error) => {
      if (!closed) report(error, { kind: "http" });
    });
    oldImages.start();
    return {
      runs,
      schedules: scheduleControl,
      settings: openedSettings,
      search: index.search,
      workflows: options.workflows,
      miniApps,
      async session(conversationId) {
        return openHarness.snapshot(SessionDoc, conversationId, BACKGROUND_CONTEXT);
      },
      async watchSession(conversationId, context) {
        const conversation = await openHarness.conversation(conversationId, context);
        return conversation?.watch(context);
      },
      async sessionEntries(conversationId, query, limit, context) {
        const conversation = await openHarness.conversation(conversationId, context);
        if (conversation === undefined) return { items: [] };
        return conversation.entries(query, limit, undefined, context);
      },
      async workspaces() {
        const found: WorkspaceInfo[] = [];
        for (const definition of environments.values()) {
          if (definition.listWorkspaces === undefined) continue;
          found.push(...await definition.listWorkspaces());
        }
        return found.sort(
          (left, right) => left.executionId - right.executionId || left.workspace.localeCompare(right.workspace),
        );
      },
      async removeWorkspaces(executionId) {
        if (!Number.isInteger(executionId) || executionId <= 0) return { result: "not_found" };
        const run = await runs.get(executionId as RunId); // a workspace execution is a top-level run task ID
        if (run !== undefined && (run.status === "running" || run.status === "waiting")) {
          return { result: "refused", message: `execution ${executionId} is ${run.status}` };
        }
        let removed = false;
        for (const definition of environments.values()) {
          if (definition.removeWorkspace === undefined) continue;
          const answer = await definition.removeWorkspace(executionId);
          if (answer.result === "refused") return answer;
          if (answer.result === "removed") removed = true;
        }
        return removed ? { result: "removed" } : { result: "not_found" };
      },
      mcpServers() {
        return mcpRuntime?.info ?? [];
      },
      snapshots: retention?.admin ?? NO_SNAPSHOTS,
      report,
      async close() {
        if (closed) return;
        closed = true;
        clearInterval(miniAppPruner);
        for (const timer of restTimers.values()) clearTimeout(timer);
        await oldImages.close();
        try {
          // The daily prune timer stops and a pending catalog copy is written, then the index stops writing.
          await retention?.close();
          await index.close();
        } finally {
          try {
            await openHarness.close(BACKGROUND_CONTEXT);
          } finally {
            try {
              await mcpRuntime?.close();
            } finally {
              await codemode?.close().catch(() => {});
              for (const definition of environments.values()) {
                await Promise.resolve(definition.close?.()).catch((error: unknown) => {
                  options.onReport?.({ kind: "environment_error", error });
                });
              }
              removeSchedulePort(hostId);
              if (agentsInstalled) removeAgentHost(hostId);
              openedSettings.close();
              alive.stop();
              await lock.release();
            }
          }
        }
      },
    };
  } catch (error) {
    if (mcpRuntime !== undefined) await mcpRuntime.close().catch(() => {});
    if (codemode !== undefined) await codemode.close().catch(() => {});
    if (environmentsOpened) {
      for (const definition of environments.values()) await Promise.resolve(definition.close?.()).catch(() => {});
    }
    if (indexer !== undefined) await indexer.close().catch(() => {});
    if (schedulesInstalled) removeSchedulePort(hostId);
    if (agentsInstalled) removeAgentHost(hostId);
    if (harness !== undefined) await harness.close(BACKGROUND_CONTEXT).catch(() => {});
    else if (storage !== undefined) await storage.close(BACKGROUND_CONTEXT).catch(() => {});
    settings?.close();
    alive.stop();
    await lock.release();
    throw error;
  }
}

/** Registers the finish extension of every live open step, and drops entries whose step ended without its own code. */
async function restoreFinishExtensions(harness: Harness, finishes: FinishExtensions): Promise<void> {
  const doc = await harness.snapshot(OpenSteps, BACKGROUND_CONTEXT);
  if (doc === undefined) return;
  const stale: string[] = [];
  const live: { id: number; schema: JsonValue }[] = [];
  for (const [key, step] of Object.entries(doc.steps)) {
    const id = Number(key);
    const record = Number.isInteger(id) && id > 0 ? await harness.getTask(id as TaskId, BACKGROUND_CONTEXT) : undefined; // a stored key is a task ID
    if (
      !Number.isInteger(id) ||
      id <= 0 ||
      !isSchemaValue(step.schema) ||
      record === undefined ||
      record.kind !== AgentStep.definition.name ||
      record.state.status === "terminal" ||
      record.state.status === "completing"
    ) {
      stale.push(key);
      continue;
    }
    live.push({ id, schema: step.schema });
  }
  if (stale.length > 0) {
    await harness.commit(async (tx) => {
      const open = await tx.doc(OpenSteps);
      for (const key of stale) delete open.steps[key];
    }, BACKGROUND_CONTEXT);
  }
  for (const step of live) finishes.adopt(step.id as TaskId, step.schema); // a stored key is a task ID
}

function isSchemaValue(value: JsonValue): boolean {
  return typeof value === "boolean" || (typeof value === "object" && value !== null && !Array.isArray(value));
}

function checkOptions(options: HostOptions): void {
  if (typeof options.database !== "string" || options.database === "") {
    throw new Error("openHost() needs a database path");
  }
  const codemode = options.codemode === undefined ? undefined : codemodeProblem(options.codemode);
  if (codemode !== undefined) throw new Error(codemode);
  const seen = new Set<string>();
  for (const workflow of options.workflows) {
    const key = `${workflow.name}@${workflow.version}`;
    if (seen.has(key)) throw new Error(`Two workflows are named ${key}`);
    seen.add(key);
  }
  const agents = firstValueOf(options.limits.agents);
  if (!Number.isInteger(agents) || agents < 1) {
    throw new Error(`openHost() needs limits.agents to be an integer of 1 or more, not ${String(agents)}`);
  }
  checkSnapshots(options.snapshots);
  const days = options.snapshotRetention?.days;
  if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 3650)) {
    throw new Error(`openHost() needs snapshotRetention.days to be an integer from 1 to 3650, not ${String(days)}`);
  }
}

/** The retention admin of a host without snapshot settings: nothing to pin, list or drop. */
const NO_SNAPSHOTS: SnapshotAdmin = {
  async pin() {
    return { result: "not_found" };
  },
  async unpin() {
    return { result: "not_found" };
  },
  async drop() {
    return { result: "not_found" };
  },
  async list() {
    return { retentionDays: 30, generatedAt: Date.now(), executions: [] };
  },
  async prune(options) {
    return { dryRun: options?.dryRun === true, removed: [], kept: [], bytes: 0 };
  },
};

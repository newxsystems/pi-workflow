// Starting, reading, listing, cancelling and delivering events to workflow runs.
import type { JsonValue } from "@earendil-works/chord/json";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message, Models } from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import {
  configure,
  defineDocFamily,
  type ConversationHandle,
  type ConversationId,
  type Cursor,
  type EntryId,
  type EntryRecord,
  type Harness,
  type ModelRef,
  type Storage,
  type TaskId,
  type TaskOutcome,
  type TaskRecord,
  type TaskState,
  type Tx,
  UsageDoc,
  type UsageState,
} from "@earendil-works/pi-durable";
import type { AgentInput } from "./agent-step.ts";
import { boundValue } from "./bounds.ts";
import { branchSeed, type BranchSeed } from "./branch.ts";
import type { Workflow } from "./context.ts";
import type { EnvironmentDefinition } from "./environments.ts";
import { appendEvents, EventEntry, type WorkflowEvent } from "./events.ts";
import { ExecutionPause, pauseInfo, type PauseInfo } from "./pause.ts";
import { pausedBy, pauseExecution, resumeExecution, type PauseOptions, type PauseResult } from "./pause-runs.ts";
import { RunReminders, type ReminderRecord } from "./reminders.ts";
import { takeReply, type Reply, type ReplyHost, type ReplyResult } from "./replies.ts";
import { initialRunDoc, RunDoc, type RunDocState, type Trigger } from "./run-doc.ts";
import { schemaProblem } from "./schema.ts";
import { SentMessage } from "./sent-messages.ts";
import { modelOf, type ModelOption } from "./settings.ts";
import { SessionDoc } from "./session-doc.ts";
import {
  emptySnapshotRecord,
  isRestoreKey,
  SnapshotRecord,
  type SnapshotLock,
  type SnapshotRecordState,
  type SnapshotStore,
} from "./snapshots.ts";
import type { OpKind, RunTaskInput } from "./state.ts";
import { RunSubagents } from "./subagents.ts";
import { mergeTags, tagsProblem } from "./tags.ts";
import type { ToolFilterRecord } from "./tool-filter.ts";
import { emptyInbox, EventInbox, EventSignal, type WaitTaskInput } from "./waits.ts";

export type RunStatus = "running" | "waiting" | "completed" | "failed" | "cancelled";

/** What people and agents are shown: `idle` is a waiting run that only the next message of a person wakes up (ME3). */
export type ShownStatus = RunStatus | "idle";

export function shownStatus(run: { status: RunStatus; idle: boolean }): ShownStatus {
  return run.idle ? "idle" : run.status;
}

/** A run is one Durable task. */
export type RunId = TaskId;

/** The status a run task record reports, as the API shows it. */
export function runStatusOf(record: TaskRecord<JsonValue, JsonValue, unknown>): RunStatus {
  return statusFromState(record.state);
}

export type RunInfo = {
  id: RunId;
  workflow: string;
  version: number;
  startKey: string;
  status: RunStatus;
  /** Set while the execution is paused; a paused run that has not ended keeps its status. */
  paused: PauseInfo | null;
  /** All it waits for is the next message of a person. Its status is `waiting`. */
  idle: boolean;
  input: JsonValue;
  result?: JsonValue;
  error?: string;
  startedAt?: number;
  endedAt?: number;
};

export type StartOptions = {
  tags?: Record<string, string>;
  trigger?: Trigger;
};

export type StartResult = { id: RunId; started: boolean };

export type DeliverOptions = {
  /** Who answered; recorded in the event log. */
  by?: string;
};

export type DeliverStatus = "delivered" | "duplicate" | "invalid" | "too_large" | "closed" | "not_found";

/** A delivery either succeeded (or was refused by the task) or failed with a reason the sender can read. */
export type DeliverResult =
  | { result: "delivered" | "duplicate" | "closed" | "not_found" }
  | { result: "invalid" | "too_large"; message: string };

export type ListQuery = {
  status?: RunStatus;
  workflow?: string;
  limit?: number;
  cursor?: string;
};

export type ListResult = { runs: RunInfo[]; cursor?: string };

export type RetryOptions = { by?: string };

/** A retry either starts (or finds) the run of its start key, or is refused with a reason. */
export type RetryResult =
  | { result: "started"; id: RunId; started: boolean }
  | { result: "refused"; message: string }
  | { result: "not_found" };

export type BranchOptions = {
  /** The operation key the branch starts from; it and everything after it runs live. */
  from: string;
  by?: string;
};

/** A branch either starts (or finds) the run of its start key, or is refused with a reason. */
export type BranchResult =
  | { result: "started"; id: RunId; started: boolean }
  | { result: "refused"; message: string }
  | { result: "not_found" };

export type PageQuery = { limit?: number; cursor?: string };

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

/** One operation of a run, from the run document and the task record that carries its result. */
export type ExecutionOperation = {
  kind: OpKind | "step" | "checkpoint" | "restore" | "subagent";
  key: string;
  /** The key of the agent step that called this subagent; null for everything else. */
  parent: string | null;
  taskId: number | null;
  session: string | null;
  agent: string | null;
  status: OperationStatus;
  attempt: number | null;
  startedAt: number | null;
  endedAt: number | null;
  error: string | null;
  /** A completed inline step's stored value; operations keep their results in their tasks and sessions. */
  value: JsonValue | null;
  /** The source run of a reused operation; its task, cost and session stay with that run. */
  reusedFrom: number | null;
  /** An agent step's tool filter, when it named one. */
  filter: ToolFilterRecord | null;
};

export type ExecutionRun = {
  id: RunId;
  executionId: number;
  parentRunId: number | null;
  parentKey: string | null;
  workflow: string;
  version: number;
  startKey: string;
  trigger: Trigger | null;
  tags: Record<string, string>;
  createdAt: number;
  endedAt: number | null;
  status: RunStatus;
  /** All it waits for is the next message of a person. Its status is `waiting`. */
  idle: boolean;
  /** Set while the execution is paused and this run has not ended. */
  paused: PauseInfo | null;
  error: string | null;
  /** The execution that retried this top-level run, or null; children always carry null. */
  retriedBy: RunId | null;
  /** The run's reminders, in due order; a branch starts with none. */
  reminders: ReminderRecord[];
  /** Snapshot retention of this run: its pin, and when and why its data was removed; children carry a blank one. */
  snapshots: SnapshotRecordState;
  operations: ExecutionOperation[];
  children: ExecutionRun[];
};

export type Execution = { id: RunId; runs: ExecutionRun[] };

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
  conversationId: ConversationId;
  executionId: number;
  runId: number;
  session: string;
  agent: string | null;
  model: ModelRef | null;
  thinking: string | null;
  tools: string[];
  environment: JsonValue;
  tags: Record<string, string>;
  /** The session this one began as a copy of, or null. */
  continues: ConversationId | null;
  usage: SessionUsage;
};

export type SessionGroup = { runId: number; sessions: SessionInfo[] };
export type SessionsResult = { groups: SessionGroup[] };

/** The estimated active context of one session and, when the model's catalog names one, its window. */
export type SessionContext = {
  used: number;
  limit: number | null;
};
export type EventPage = { events: WorkflowEvent[]; cursor?: string };
export type TranscriptPage = { entries: EntryRecord[]; cursor?: string };

export type Runs = {
  start(workflow: Workflow, key: string, input: JsonValue, options?: StartOptions): Promise<StartResult>;
  /**
   * Starts a run inside the caller's transaction, so a schedule's runs can share one commit with its next sleep.
   * Only documents are read after the first write, so a commit may start several runs.
   */
  startIn(tx: Tx, workflow: Workflow, key: string, input: JsonValue, options?: StartOptions): Promise<StartResult>;
  /** The run a start key belongs to, from the start index; undefined when the key was never started. */
  find(workflow: Workflow, startKey: string): Promise<RunId | undefined>;
  /** Why this start would be refused, or undefined when it is ready. Writes nothing and reads no table. */
  startProblem(workflow: Workflow, key: string, input: JsonValue, options?: StartOptions): string | undefined;
  cancel(id: RunId, options?: { by?: string }): Promise<RunStatus | undefined>;
  /** Holds a top-level run with its children and sessions where they are, until resume() or cancel(). */
  pause(id: RunId, options?: PauseOptions): Promise<PauseResult>;
  /** Lets a paused run go on from where it stopped. */
  resume(id: RunId, options?: PauseOptions): Promise<PauseResult>;
  /** Starts a new top-level run of the same workflow and input for a failed or cancelled run. */
  retry(id: RunId, options?: RetryOptions): Promise<RetryResult>;
  /** Starts a new top-level run of an ended run, reusing what completed before `from` and running from it on. */
  branch(id: RunId, options: BranchOptions): Promise<BranchResult>;
  deliver(id: RunId, stepKey: string, value: JsonValue, options?: DeliverOptions): Promise<DeliverResult>;
  /** Hands a person's reply to the session whose message it answers, or starts a run for it. */
  reply(reply: Reply, options?: { trigger?: Trigger }): Promise<ReplyResult>;
  get(id: RunId): Promise<RunInfo | undefined>;
  list(query?: ListQuery): Promise<ListResult>;
  execution(id: RunId): Promise<Execution | undefined>;
  sessions(id: RunId): Promise<SessionsResult | undefined>;
  /** What the model of one session sees now, forks and compaction included; undefined when it is no session. */
  messages(conversationId: ConversationId): Promise<readonly Message[] | undefined>;
  /** The estimated active context of one session, for the viewer footer. */
  sessionContext(conversationId: ConversationId): Promise<SessionContext | undefined>;
  events(id: RunId, query?: PageQuery): Promise<EventPage | undefined>;
  transcript(conversationId: ConversationId, query?: PageQuery): Promise<TranscriptPage>;
};

/** One document per start key: the run a repeated start must find instead of starting another. */
const StartIndex = defineDocFamily<{ runId: number }, { runId: number }>({
  kind: "wf.start-index",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => false,
});

export type RunsOptions = {
  storage: Storage;
  harness: Harness;
  now: () => number;
  defaultModel: ModelOption;
  models: Models;
  workflows: readonly Workflow[];
  /** The host's environment kinds: a branch needs them to know which kind can restore a workspace. */
  environments: ReadonlyMap<string, EnvironmentDefinition>;
  /** The host's snapshot store, when it was given `snapshots`. */
  snapshots?: SnapshotStore;
  /** The snapshot store's lock: a branch start must not interleave with a capture, restore or removal. */
  snapshotLock?: SnapshotLock;
};

/** Builds the run operations of one open host. */
export function createRuns(options: RunsOptions): Runs {
  const { storage, harness, now, defaultModel, models } = options;
  const registered = new Set(options.workflows);

  const startIndexKey = (workflow: Workflow, startKey: string): string =>
    `${workflow.name}@${workflow.version}:${startKey}`;

  type PreparedStart = { input: JsonValue; tags: Record<string, string>; trigger: Trigger };
  type StartCheck = { ok: true; value: PreparedStart } | { ok: false; message: string };

  /** Every refusal a start can have before anything is stored, so callers can refuse one start and keep the others. */
  const prepareStart = (
    workflow: Workflow,
    key: string,
    input: JsonValue,
    startOptions: StartOptions | undefined,
  ): StartCheck => {
    if (typeof key !== "string" || key === "") {
      return { ok: false, message: "A start key must be a non-empty string" };
    }
    if (
      typeof workflow !== "object" ||
      workflow === null ||
      typeof workflow.name !== "string" ||
      typeof workflow.version !== "number"
    ) {
      return { ok: false, message: "A start needs a workflow definition" };
    }
    if (!registered.has(workflow)) {
      return {
        ok: false,
        message: `Workflow "${workflow.name}@${workflow.version}" is not registered in this host`,
      };
    }
    const tags = mergeTags(workflow.tags, startOptions?.tags ?? {});
    const tagIssue = tagsProblem(tags);
    if (tagIssue !== undefined) return { ok: false, message: tagIssue };
    let trigger: Trigger;
    try {
      trigger = startTrigger(startOptions?.trigger);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    const bounded = boundValue(input, "Workflow input");
    if ("message" in bounded) return { ok: false, message: bounded.message };
    const problem = workflow.checkInput(bounded.value);
    if (problem !== undefined) {
      return {
        ok: false,
        message: `Input of workflow "${workflow.name}" does not match its schema: ${problem}`,
      };
    }
    return { ok: true, value: { input: bounded.value, tags, trigger } };
  };

  const startIn = async (
    tx: Tx,
    workflow: Workflow,
    key: string,
    input: JsonValue,
    startOptions: StartOptions | undefined,
    branch?: BranchSeed,
  ): Promise<StartResult> => {
    // The index is a document, so reading it after another start's writes is allowed; a repeated start returns
    // the stored run even when the repeated input would not validate.
    const index = await tx.doc(StartIndex, startIndexKey(workflow, key), { runId: 0 });
    // A start index document stores the numeric task ID; 0 means no run was started under this key.
    if (index.runId !== 0) return { id: index.runId as TaskId, started: false };
    const check = prepareStart(workflow, key, input, startOptions);
    if (!check.ok) throw new Error(check.message);
    const { input: bounded, tags, trigger } = check.value;
    // One ownerless conversation per execution: the run, its children and its sessions live in it (D9).
    const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
    await configure(tx, conversation.id, { model: modelOf(defaultModel) });
    const createdAt = now();
    const id = await tx.createTask(
      workflow.task,
      {
        workflow: workflow.name,
        version: workflow.version,
        startKey: key,
        input: bounded,
      },
      { ownership: { kind: "conversation" }, conversationId: conversation.id, background: true },
    );
    // Each execution a branch restores from names the branch in its retention record, so a removal sees the claim.
    for (const restore of Object.values(branch?.restores ?? {})) {
      const record = await tx.doc(SnapshotRecord, String(restore.sourceRun), emptySnapshotRecord());
      record.pendingRestores[String(id)] = true;
    }
    // A branch continues each reused session in a fork of its conversation, owned by the new run; the source
    // conversation is only read. The fork sits in the start commit, so a crash leaves either all of it or none.
    const sessions: Record<string, ConversationId> = {};
    for (const fork of branch?.forks ?? []) {
      const forked = await tx.forkConversation(fork.conversationId, fork.at, {
        ownership: { kind: "task", taskId: id },
      });
      // The session document starts from its initial value in a fork, as a new session's document does.
      const session = await tx.doc(SessionDoc, forked.id);
      session.executionId = id;
      session.runId = id;
      session.session = fork.session;
      session.agent = fork.agent;
      session.tags = { ...fork.tags };
      // The session keeps the workspace it worked in, so the branch's live step finds the one the restore refills.
      session.environment = fork.environment;
      sessions[fork.session] = forked.id;
    }
    await tx.doc(
      RunDoc,
      conversation.id,
      String(id),
      initialRunDoc({
        id,
        executionId: id,
        parentRunId: null,
        parentKey: null,
        workflow: workflow.name,
        version: workflow.version,
        startKey: key,
        trigger,
        creationTags: tags,
        tags,
        tagCalls: 0,
        createdAt,
        ...(branch === undefined
          ? {}
          : {
              reused: {
                ops: branch.ops,
                steps: branch.steps,
                order: branch.order,
                opsCount: branch.opsCount,
                sessions,
                restores: branch.restores,
              },
            }),
      }),
    );
    // The start index and the run are one commit: a commit that rolls back starts nothing, and a repeated
    // commit finds the index and starts nothing twice.
    index.runId = id;
    const events: WorkflowEvent[] = [{ at: createdAt, runId: id, type: "run.started" }];
    for (const [tagKey, tagValue] of Object.entries(tags)) {
      events.push({ at: createdAt, runId: id, type: "tag.set", key: tagKey, value: tagValue });
    }
    await appendEvents(tx, conversation.id, events);
    return { id, started: true };
  };

  /** Starts a branch: the check of its seed and the commit that starts it, one step against a removal. */
  const startBranchNow = async (id: RunId, branchOptions: BranchOptions): Promise<BranchResult> => {
    const from = branchOptions.from;
    if (typeof from !== "string" || from === "") {
      throw new Error("A branch needs the operation key it starts from");
    }
    const by = branchOptions.by;
    if (by !== undefined && (typeof by !== "string" || by === "")) {
      throw new Error("A branch's by must be a non-empty string");
    }
    const record = await harness.getTask(id, BACKGROUND_CONTEXT);
    if (record === undefined || !isRunTask(record)) return { result: "not_found" };
    if (record.owner !== undefined) {
      return { result: "refused", message: `Run ${id} is a child run; branch the execution's top-level run` };
    }
    const status = statusOf(record);
    if (status !== "completed" && status !== "failed" && status !== "cancelled") {
      return {
        result: "refused",
        message: `Run ${id} is ${status}; only a completed, failed or cancelled run can be branched`,
      };
    }
    const input = parseInput(record.input);
    if (input === undefined) return { result: "refused", message: `Run ${id} has no readable input` };
    const workflow = options.workflows.find(
      (candidate) => candidate.name === input.workflow && candidate.version === input.version,
    );
    if (workflow === undefined) {
      return {
        result: "refused",
        message: `Workflow "${input.workflow}@${input.version}" is not registered in this host`,
      };
    }
    const startKey = `branch:${id}:${from}`;
    // A second branch from the same point finds the run the first one started.
    const existing = await harness.snapshot(StartIndex, startIndexKey(workflow, startKey), BACKGROUND_CONTEXT);
    if (existing !== undefined && existing.runId !== 0) {
      // A start index document stores the numeric task ID.
      return { result: "started", id: existing.runId as TaskId, started: false };
    }
    const oldDoc = await harness.snapshot(RunDoc, record.conversationId, String(id), BACKGROUND_CONTEXT);
    if (oldDoc === undefined) return { result: "refused", message: `Run ${id} has no run document` };
    const seeded = await branchSeed({
      storage,
      harness,
      id,
      conversationId: record.conversationId,
      doc: oldDoc,
      from,
      environments: options.environments,
      snapshots: options.snapshots,
    });
    if ("problem" in seeded) return { result: "refused", message: seeded.problem };
    const trigger: Trigger = {
      kind: "branch",
      ...(by === undefined ? {} : { name: by }),
      ref: String(id),
      at: from,
    };
    const check = prepareStart(workflow, startKey, input.input, { tags: oldDoc.creationTags, trigger });
    if (!check.ok) return { result: "refused", message: check.message };
    const started = await harness.commit(
      (tx) => startIn(tx, workflow, startKey, input.input, { tags: oldDoc.creationTags, trigger }, seeded.seed),
      BACKGROUND_CONTEXT,
    );
    return { result: "started", id: started.id, started: started.started };
  };

  /** Delivers a value to a wait of this run, or keeps it for a wait that is still to come. */
  const deliverIn = async (
    tx: Tx,
    run: AnyTaskRecord,
    stepKey: string,
    value: JsonValue,
    by: string | null,
  ): Promise<DeliverResult> => {
    if (run.state.status === "terminal" || run.state.status === "completing") return { result: "closed" };
    const runDoc = await tx.doc(RunDoc, run.conversationId, String(run.id), runDocSeed(run));
    const op = runDoc.ops[stepKey];
    if (op !== undefined && op.kind !== "wait") return { result: "not_found" };
    // The delivered flag answers a repeated delivery even after the wait task has ended.
    const inbox = await tx.doc(EventInbox, `${run.id}:${stepKey}`, emptyInbox());
    if (inbox.delivered) return { result: "duplicate" };
    if (op !== undefined) {
      const wait = await tx.task(op.taskId);
      if (wait === undefined) return { result: "closed" };
      if (wait.state.status === "terminal") return { result: "closed" };
      const input = wait.input as WaitTaskInput; // this task was created by createWaitTask
      const schema = input.schema;
      const isSchema = typeof schema === "boolean" || (typeof schema === "object" && schema !== null);
      if (!isSchema) return { result: "invalid", message: "The wait schema is not a JSON Schema" };
      const problem = schemaProblem(schema, value);
      if (problem !== undefined) return { result: "invalid", message: problem };
      const delivered = await tx.signal(op.taskId, EventSignal, "event", { value });
      if (delivered === "delivered" || delivered === "duplicate") {
        inbox.delivered = true;
        inbox.empty = true;
        inbox.value = null;
        inbox.by = by;
        if (delivered === "delivered") {
          await appendEvents(tx, run.conversationId, [
            { at: now(), runId: run.id, type: "event.delivered", key: stepKey, by },
          ]);
        }
        return { result: delivered };
      }
      if (delivered === "invalid") return { result: "invalid", message: "The wait task refused the value" };
      return { result: delivered };
    }
    if (!inbox.empty) return { result: "duplicate" };
    inbox.empty = false;
    inbox.value = value;
    inbox.delivered = true;
    inbox.by = by;
    await appendEvents(tx, run.conversationId, [
      { at: now(), runId: run.id, type: "event.delivered", key: stepKey, by },
    ]);
    return { result: "delivered" };
  };

  /** The newest continuation of a session: where a reply to one of its messages goes. */
  const newestOf = async (from: ConversationId | null): Promise<ConversationHandle | undefined> => {
    if (from === null) return undefined;
    let newest = from;
    for (;;) {
      const next = (await harness.snapshot(SessionDoc, newest, BACKGROUND_CONTEXT))?.next?.session ?? null;
      if (next === null) break;
      newest = next;
    }
    const conversation = await harness.conversation(newest, BACKGROUND_CONTEXT);
    if (conversation === undefined) throw new Error(`Session ${newest} is gone`);
    return conversation;
  };

  const pauseOf = async (executionId: RunId): Promise<PauseInfo | null> =>
    pauseInfo(await harness.snapshot(ExecutionPause, String(executionId), BACKGROUND_CONTEXT));

  /** Whether the next message of a person is all that this run waits for. */
  const isIdle = async (record: AnyTaskRecord, doc: Readonly<RunDocState> | undefined): Promise<boolean> => {
    if (statusOf(record) !== "waiting" || doc === undefined) return false;
    const awaited = new Set<string>();
    for (const session of Object.values(doc.sessions)) {
      const key = (await harness.snapshot(SessionDoc, session, BACKGROUND_CONTEXT))?.listens?.key ?? null;
      if (key !== null) awaited.add(key);
    }
    if (awaited.size === 0) return false;
    if (Object.values(doc.steps).some(({ status }) => status !== "done" && status !== "failed")) return false;
    // Outcomes that the run has taken are in `order`, so few tasks are left to look at.
    const taken = new Set(doc.order);
    let waits = false;
    for (const [key, op] of Object.entries(doc.ops)) {
      if (taken.has(key)) continue;
      const task = await harness.getTask(op.taskId, BACKGROUND_CONTEXT);
      if (task === undefined || task.state.status === "terminal") continue;
      if (!awaited.has(key)) return false;
      waits = true;
    }
    return waits;
  };

  /** Run records do not say that they are paused or idle; an ended run never is. */
  const withState = async (record: AnyTaskRecord): Promise<RunInfo> => {
    const info = runInfo(record);
    if (hasEnded(info.status)) return info;
    const doc = await harness.snapshot(RunDoc, record.conversationId, String(record.id), BACKGROUND_CONTEXT);
    return { ...info, paused: await pauseOf(info.id), idle: await isIdle(record, doc) };
  };

  return {
    async start(workflow, key, input, startOptions) {
      return harness.commit((tx) => startIn(tx, workflow, key, input, startOptions), BACKGROUND_CONTEXT);
    },

    startIn,

    async find(workflow, startKey) {
      const index = await harness.snapshot(StartIndex, startIndexKey(workflow, startKey), BACKGROUND_CONTEXT);
      if (index === undefined || index.runId === 0) return undefined;
      // A start index document stores the numeric task ID.
      return index.runId as TaskId;
    },

    startProblem(workflow, key, input, startOptions) {
      const check = prepareStart(workflow, key, input, startOptions);
      return check.ok ? undefined : check.message;
    },

    async cancel(id, cancelOptions) {
      const by = cancelOptions?.by;
      if (by !== undefined && (typeof by !== "string" || by === "")) {
        throw new Error("A cancel's by must be a non-empty string");
      }
      const record = await harness.getTask(id, BACKGROUND_CONTEXT);
      if (record === undefined || !isRunRecord(record)) return undefined;
      // Durable's abort carries no text, so the run's own end finds the name in its document.
      if (by !== undefined && !hasEnded(statusOf(record))) {
        await harness.commit(async (tx) => {
          (await tx.doc(RunDoc, record.conversationId, String(id), runDocSeed(record))).cancelledBy = by;
        }, BACKGROUND_CONTEXT);
      }
      await harness.abortTask(id, BACKGROUND_CONTEXT);
      await harness.waitForTask(id, BACKGROUND_CONTEXT);
      const after = await harness.getTask(id, BACKGROUND_CONTEXT);
      return after === undefined ? undefined : statusOf(after);
    },

    async pause(id, pauseOptions) {
      return pauseExecution({ harness, now, problem: pauseProblem(id, "paused") }, id, pausedBy(pauseOptions));
    },

    async resume(id, pauseOptions) {
      return resumeExecution({ harness, now, problem: pauseProblem(id, "resumed") }, id, pausedBy(pauseOptions));
    },

    async retry(id, retryOptions) {
      const by = retryOptions?.by;
      if (by !== undefined && (typeof by !== "string" || by === "")) {
        throw new Error("A retry's by must be a non-empty string");
      }
      const record = await harness.getTask(id, BACKGROUND_CONTEXT);
      if (record === undefined || !isRunTask(record)) return { result: "not_found" };
      if (record.owner !== undefined) {
        return { result: "refused", message: `Run ${id} is a child run; retry the execution's top-level run` };
      }
      const status = statusOf(record);
      if (status !== "failed" && status !== "cancelled") {
        return {
          result: "refused",
          message: `Run ${id} is ${status}; only a failed or cancelled run can be retried`,
        };
      }
      const input = parseInput(record.input);
      if (input === undefined) return { result: "refused", message: `Run ${id} has no readable input` };
      const workflow = options.workflows.find(
        (candidate) => candidate.name === input.workflow && candidate.version === input.version,
      );
      if (workflow === undefined) {
        return {
          result: "refused",
          message: `Workflow "${input.workflow}@${input.version}" is not registered in this host`,
        };
      }
      const startKey = `retry:${id}`;
      // A second retry of the same run finds the run the first one started.
      const existing = await harness.snapshot(StartIndex, startIndexKey(workflow, startKey), BACKGROUND_CONTEXT);
      if (existing !== undefined && existing.runId !== 0) {
        // A start index document stores the numeric task ID.
        return { result: "started", id: existing.runId as TaskId, started: false };
      }
      const oldDoc = await harness.snapshot(RunDoc, record.conversationId, String(id), BACKGROUND_CONTEXT);
      const tags = oldDoc?.tags ?? {};
      const trigger: Trigger = {
        kind: "retry",
        ...(by === undefined ? {} : { name: by }),
        ref: String(id),
      };
      const check = prepareStart(workflow, startKey, input.input, { tags, trigger });
      if (!check.ok) return { result: "refused", message: check.message };
      const started = await harness.commit(
        (tx) => startIn(tx, workflow, startKey, input.input, { tags, trigger }),
        BACKGROUND_CONTEXT,
      );
      return { result: "started", id: started.id, started: started.started };
    },

    async branch(id, branchOptions) {
      const startBranch = (): Promise<BranchResult> => startBranchNow(id, branchOptions);
      return options.snapshotLock === undefined ? startBranch() : options.snapshotLock(startBranch);
    },

    async reply(reply, replyOptions) {
      const host: ReplyHost = {
        now,
        async start(tx, written, session, text) {
          const { workflow, input } = written.start(session, text);
          const { id } = await startIn(tx, workflow, written.key, input, { ...replyOptions, tags: written.tags ?? {} });
          return id;
        },
        async deliver(tx, run, key, answer) {
          const record = await tx.task(run);
          if (record === undefined || !isRunTask(record)) return false;
          return (await deliverIn(tx, record, key, answer, answer.by)).result === "delivered";
        },
        serves(run) {
          const input = parseInput(run.input);
          return options.workflows.some(({ name, version }) => name === input?.workflow && version === input.version);
        },
      };
      const sent = await harness.snapshot(SentMessage, reply.to, BACKGROUND_CONTEXT);
      for (;;) {
        const newest = await newestOf(sent?.conversationId ?? null);
        const result = await harness.commit((tx) => takeReply(tx, host, reply, sent, newest), BACKGROUND_CONTEXT);
        // Undefined: a copy of that session was made meanwhile, and the reply goes there.
        if (result !== undefined) return result;
      }
    },

    async deliver(id, stepKey, value, deliverOptions) {
      if (typeof stepKey !== "string") return { result: "not_found" };
      const by = deliverOptions?.by ?? null;
      if (by !== null && typeof by !== "string") throw new Error("A delivery's by must be a string");
      const bounded = boundValue(value, "Event value");
      if ("message" in bounded) {
        return {
          result: bounded.problem.kind === "too_large" ? "too_large" : "invalid",
          message: bounded.message,
        };
      }
      return harness.commit(async (tx) => {
        const run = await tx.task(id);
        if (run === undefined || !isRunRecord(run)) return { result: "not_found" };
        return deliverIn(tx, run, stepKey, bounded.value, by);
      }, BACKGROUND_CONTEXT);
    },

    async get(id) {
      const record = await harness.getTask(id, BACKGROUND_CONTEXT);
      if (record === undefined || !isRunRecord(record)) return undefined;
      return withState(record);
    },

    async list(query = {}) {
      const limit = query.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1) throw new Error(`Invalid list limit: ${String(query.limit)}`);
      const after = query.cursor === undefined ? undefined : Number(query.cursor);
      if (after !== undefined && !Number.isFinite(after)) throw new Error(`Invalid list cursor: ${query.cursor}`);
      const kinds = listKinds(options.workflows, query.workflow);
      if (kinds.length === 0) return { runs: [] };
      const perKind: AnyTaskRecord[][] = [];
      for (const kind of kinds) {
        perKind.push(await scanKind(storage, kind, limit + 1, after, query.status));
      }
      const all = perKind.flat().sort((left, right) => right.id - left.id);
      const runs = all.slice(0, limit);
      const last = runs.at(-1);
      return {
        runs: await Promise.all(runs.map(withState)),
        ...(all.length > limit && last !== undefined ? { cursor: String(last.id) } : {}),
      };
    },

    async execution(id) {
      const top = await harness.getTask(id, BACKGROUND_CONTEXT);
      if (top === undefined || !isRunRecord(top)) return undefined;
      const conversationId = top.conversationId;
      const tasks = await tasksOfConversation(storage, conversationId);
      const runTasks = [...tasks.values()].filter(isRunTask);
      const nodes = new Map<number, ExecutionRun>();
      const docs = new Map<number, Readonly<RunDocState>>();
      for (const record of runTasks) {
        const doc = await harness.snapshot(RunDoc, conversationId, String(record.id), BACKGROUND_CONTEXT)
          ?? runDocSeed(record);
        docs.set(record.id, doc);
      }
      // A branch's reused operations point at terminal tasks of the run they came from; read them for their times.
      const opTasks = new Map(tasks);
      for (const doc of docs.values()) {
        for (const op of Object.values(doc.ops)) {
          if (op.reusedFrom === undefined || opTasks.has(op.taskId)) continue;
          const reused = await harness.getTask(op.taskId, BACKGROUND_CONTEXT);
          if (reused !== undefined) opTasks.set(op.taskId, reused);
        }
      }
      // The retention record is per execution, which is this top-level run.
      const retention = await harness.snapshot(SnapshotRecord, String(id), BACKGROUND_CONTEXT) ?? emptySnapshotRecord();
      const paused = await pauseOf(id);
      for (const record of runTasks) {
        const doc = docs.get(record.id);
        if (doc === undefined) continue;
        const reminders = await harness.snapshot(RunReminders, conversationId, String(record.id), BACKGROUND_CONTEXT);
        const snapshots = doc.parentRunId === null ? retention : emptySnapshotRecord();
        let retriedBy: RunId | null = null;
        if (doc.parentRunId === null) {
          const retryIndex = await harness.snapshot(
            StartIndex,
            `${doc.workflow}@${doc.version}:retry:${record.id}`,
            BACKGROUND_CONTEXT,
          );
          if (retryIndex !== undefined && retryIndex.runId !== 0) {
            // A start index document stores the numeric task ID.
            retriedBy = retryIndex.runId as RunId;
          }
        }
        const subagents: AnyTaskRecord[] = [];
        const listed = await harness.snapshot(RunSubagents, conversationId, String(record.id), BACKGROUND_CONTEXT);
        for (const step of listed?.steps ?? []) {
          const subagent = await harness.getTask(step, BACKGROUND_CONTEXT);
          if (subagent !== undefined) subagents.push(subagent);
        }
        nodes.set(
          record.id,
          executionRun(record, doc, opTasks, subagents, reminders?.reminders ?? {}, snapshots, retriedBy, paused, await isIdle(record, doc)),
        );
      }
      const roots: ExecutionRun[] = [];
      for (const node of nodes.values()) {
        const parent = node.parentRunId === null ? undefined : nodes.get(node.parentRunId);
        if (parent === undefined) roots.push(node);
        else parent.children.push(node);
      }
      roots.sort((left, right) => left.id - right.id);
      for (const node of nodes.values()) node.children.sort((left, right) => left.id - right.id);
      return { id, runs: roots };
    },

    async sessions(id) {
      const top = await harness.getTask(id, BACKGROUND_CONTEXT);
      if (top === undefined || !isRunRecord(top)) return undefined;
      const ownerConversationId = top.conversationId;
      const sessions: SessionInfo[] = [];
      let cursor: Cursor | undefined;
      do {
        const page = await storage.scanConversations(
          { ownerConversationId, order: "ascending" },
          1_000,
          cursor,
          BACKGROUND_CONTEXT,
        );
        for (const record of page.items) {
          const doc = await harness.snapshot(SessionDoc, record.id, BACKGROUND_CONTEXT);
          if (doc === undefined) continue;
          const usage = await harness.snapshot(UsageDoc, record.id, BACKGROUND_CONTEXT);
          sessions.push({
            conversationId: record.id,
            executionId: doc.executionId,
            runId: doc.runId,
            session: doc.session,
            agent: doc.agent,
            model: doc.model === null ? null : { ...doc.model },
            thinking: doc.thinking,
            tools: [...doc.tools],
            environment: structuredClone(doc.environment),
            tags: { ...doc.tags },
            continues: doc.continues ?? null,
            usage: sumUsage(usage),
          });
        }
        cursor = page.next;
      } while (cursor !== undefined);
      const grouped = new Map<number, SessionInfo[]>();
      for (const session of sessions) {
        const group = grouped.get(session.runId);
        if (group === undefined) grouped.set(session.runId, [session]);
        else group.push(session);
      }
      const groups = [...grouped.entries()]
        .sort((left, right) => left[0] - right[0])
        .map(([runId, runSessions]) => ({ runId, sessions: runSessions }));
      return { groups };
    },

    async messages(conversationId) {
      if (await harness.snapshot(SessionDoc, conversationId, BACKGROUND_CONTEXT) === undefined) return undefined;
      const conversation = await harness.conversation(conversationId, BACKGROUND_CONTEXT);
      return (await conversation?.context(BACKGROUND_CONTEXT))?.messages;
    },

    async sessionContext(conversationId) {
      const session = await harness.snapshot(SessionDoc, conversationId, BACKGROUND_CONTEXT);
      if (session === undefined) return undefined;
      const conversation = await harness.conversation(conversationId, BACKGROUND_CONTEXT);
      if (conversation === undefined) return undefined;
      const view = await conversation.context(BACKGROUND_CONTEXT);
      const model = session.model ?? modelOf(defaultModel);
      return {
        used: estimateContextTokens(view.messages).tokens,
        limit: models.getModel(model.provider, model.modelId)?.contextWindow ?? null,
      };
    },

    async events(id, query = {}) {
      const top = await harness.getTask(id, BACKGROUND_CONTEXT);
      if (top === undefined || !isRunRecord(top)) return undefined;
      const limit = pageLimit(query.limit, 100, "events");
      const after = pageCursor(query.cursor);
      const conversationId = top.conversationId;
      const found: { event: WorkflowEvent; id: EntryId }[] = [];
      let cursor: Cursor | undefined;
      let exhausted = false;
      while (found.length <= limit && !exhausted) {
        const page = await storage.scanEntries(
          {
            conversationId,
            order: "ascending",
            ...(after === undefined ? {} : { minEntryId: entryAfter(after) }),
          },
          1_000,
          cursor,
          BACKGROUND_CONTEXT,
        );
        for (const record of page.items) {
          if (!EventEntry.is(record)) continue;
          found.push({ event: record.data, id: record.id });
          if (found.length > limit) break;
        }
        cursor = page.next;
        exhausted = cursor === undefined;
      }
      const events = found.slice(0, limit);
      const last = events.at(-1);
      return {
        events: events.map((foundEvent) => foundEvent.event),
        ...(found.length > limit && last !== undefined ? { cursor: String(last.id) } : {}),
      };
    },

    async transcript(conversationId, query = {}) {
      const limit = pageLimit(query.limit, 100, "transcript");
      const after = pageCursor(query.cursor);
      const page = await storage.scanEntries(
        {
          conversationId,
          order: "ascending",
          ...(after === undefined ? {} : { minEntryId: entryAfter(after) }),
        },
        limit,
        undefined,
        BACKGROUND_CONTEXT,
      );
      const last = page.items.at(-1);
      return {
        entries: [...page.items],
        ...(page.next !== undefined && last !== undefined ? { cursor: String(last.id) } : {}),
      };
    },
  };
}

type AnyTaskRecord = TaskRecord<JsonValue, JsonValue, unknown>;

/** A run task, top-level or child: its kind and input identify it; its owner says which. */
function isRunTask(record: AnyTaskRecord): boolean {
  return record.kind.startsWith("wf.run.") && parseInput(record.input) !== undefined;
}

function isRunRecord(record: AnyTaskRecord): boolean {
  return record.owner === undefined && record.background === true && isRunTask(record);
}

function parseInput(value: JsonValue): RunTaskInput | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const workflow = value.workflow;
  const version = value.version;
  const startKey = value.startKey;
  const input = value.input;
  const executionId = value.executionId;
  const runId = value.runId;
  const key = value.key;
  if (typeof workflow !== "string") return undefined;
  if (typeof version !== "number") return undefined;
  if (typeof startKey !== "string") return undefined;
  if (input === undefined) return undefined;
  if (executionId !== undefined && typeof executionId !== "number") return undefined;
  if (runId !== undefined && typeof runId !== "number") return undefined;
  if (key !== undefined && typeof key !== "string") return undefined;
  return {
    workflow,
    version,
    startKey,
    input,
    ...(typeof executionId === "number" ? { executionId } : {}),
    ...(typeof runId === "number" ? { runId } : {}),
    ...(typeof key === "string" ? { key } : {}),
  };
}

/** The run document a task record must already have; used as the seed if a reader finds it missing. */
function runDocSeed(record: AnyTaskRecord): RunDocState {
  const input = parseInput(record.input);
  if (input === undefined) throw new Error(`Run task ${String(record.id)} has an invalid input`);
  return initialRunDoc({
    id: record.id,
    executionId: input.executionId ?? record.id,
    parentRunId: input.runId ?? null,
    parentKey: input.key ?? null,
    workflow: input.workflow,
    version: input.version,
    startKey: input.startKey,
    trigger: null,
    creationTags: {},
    tags: {},
    tagCalls: 0,
    createdAt: record.startedAt ?? 0,
  });
}

function startTrigger(trigger: Trigger | undefined): Trigger {
  if (trigger === undefined) return { kind: "manual" };
  if (
    trigger.kind !== "manual" &&
    trigger.kind !== "webhook" &&
    trigger.kind !== "schedule" &&
    trigger.kind !== "retry" &&
    trigger.kind !== "branch"
  ) {
    throw new Error(`Invalid trigger kind: ${String(trigger.kind)}`);
  }
  if (trigger.name !== undefined && typeof trigger.name !== "string") {
    throw new Error("A trigger name must be a string");
  }
  if (trigger.ref !== undefined && typeof trigger.ref !== "string") {
    throw new Error("A trigger ref must be a string");
  }
  if (trigger.at !== undefined && typeof trigger.at !== "string") {
    throw new Error("A trigger at must be a string");
  }
  return trigger;
}

function hasEnded(status: RunStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

/** Why a pause or resume of this run is refused: only a live top-level run can be paused, with all below it. */
function pauseProblem(id: RunId, verb: "paused" | "resumed") {
  return (record: AnyTaskRecord | undefined): Exclude<PauseResult, { changed: boolean }> | undefined => {
    if (record === undefined || !isRunTask(record)) return { result: "not_found" };
    if (record.owner !== undefined) {
      const top = parseInput(record.input)?.executionId;
      return { result: "refused", message: `Run ${id} is a child run; only its top-level run ${String(top)} can be ${verb}` };
    }
    const status = statusOf(record);
    if (hasEnded(status) || record.state.status === "completing" || record.abortRequested) {
      return { result: "refused", message: `Run ${id} has ended or is ending (${status}); it cannot be ${verb}` };
    }
    return undefined;
  };
}

function statusOf(record: AnyTaskRecord): RunStatus {
  return statusFromState(record.state);
}

function statusFromState(state: TaskState<JsonValue, unknown>): RunStatus {
  if (state.status === "terminal") {
    if (state.outcome.status === "completed") return "completed";
    if (state.outcome.status === "aborted") return "cancelled";
    return "failed";
  }
  if (state.status === "waiting" || state.status === "sleeping") return "waiting";
  return "running";
}

function runInfo(record: AnyTaskRecord): RunInfo {
  const input = parseInput(record.input);
  if (input === undefined) throw new Error(`Run task ${record.id} has an invalid input`);
  const status = statusOf(record);
  const state = record.state;
  const outcome =
    state.status === "terminal" ? (state.outcome as TaskOutcome<JsonValue>) : undefined; // run results are JSON
  return {
    id: record.id,
    workflow: input.workflow,
    version: input.version,
    startKey: input.startKey,
    status,
    paused: null,
    idle: false,
    input: structuredClone(input.input),
    ...(status === "completed" && outcome?.status === "completed"
      ? { result: structuredClone(outcome.result) }
      : {}),
    ...(status === "failed" && outcome !== undefined && outcome.status !== "completed" && outcome.status !== "aborted"
      ? { error: outcome.status === "orphaned" ? outcome.reason : outcome.error.message }
      : {}),
    ...(status === "cancelled" && outcome?.status === "aborted" && outcome.reason !== undefined
      ? { error: outcome.reason }
      : {}),
    ...(record.startedAt === undefined ? {} : { startedAt: record.startedAt }),
    ...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
  };
}

function listKinds(workflows: readonly Workflow[], name: string | undefined): string[] {
  const kinds = new Set<string>();
  for (const workflow of workflows) {
    if (name !== undefined && workflow.name !== name) continue;
    kinds.add(workflow.task.definition.name);
  }
  return [...kinds];
}

async function scanKind(
  storage: Storage,
  kind: string,
  need: number,
  after: number | undefined,
  status: RunStatus | undefined,
): Promise<AnyTaskRecord[]> {
  const found: AnyTaskRecord[] = [];
  let cursor: Cursor | undefined;
  while (found.length < need) {
    const page = await storage.scanTasks({ kind, order: "descending" }, 1_000, cursor, BACKGROUND_CONTEXT);
    for (const record of page.items) {
      if (after !== undefined && record.id >= after) continue;
      if (!isRunRecord(record)) continue;
      if (status !== undefined && statusOf(record) !== status) continue;
      found.push(record);
      if (found.length >= need) break;
    }
    cursor = page.next;
    if (cursor === undefined) break;
  }
  return found;
}

async function tasksOfConversation(
  storage: Storage,
  conversationId: ConversationId,
): Promise<Map<number, AnyTaskRecord>> {
  const tasks = new Map<number, AnyTaskRecord>();
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanTasks({ conversationId, order: "ascending" }, 1_000, cursor, BACKGROUND_CONTEXT);
    for (const record of page.items) tasks.set(record.id, record);
    cursor = page.next;
  } while (cursor !== undefined);
  return tasks;
}

function executionRun(
  record: AnyTaskRecord,
  doc: Readonly<RunDocState>,
  tasks: Map<number, AnyTaskRecord>,
  subagents: readonly AnyTaskRecord[],
  reminders: Readonly<Record<string, ReminderRecord>>,
  snapshots: SnapshotRecordState,
  retriedBy: RunId | null,
  paused: PauseInfo | null,
  idle: boolean,
): ExecutionRun {
  const status = statusOf(record);
  return {
    id: record.id,
    executionId: doc.executionId,
    parentRunId: doc.parentRunId,
    parentKey: doc.parentKey,
    workflow: doc.workflow,
    version: doc.version,
    startKey: doc.startKey,
    trigger: doc.trigger,
    tags: { ...doc.tags },
    createdAt: doc.createdAt,
    endedAt: record.endedAt ?? doc.endedAt,
    status,
    idle,
    paused: hasEnded(status) ? null : paused,
    error: runError(record) ?? doc.error,
    retriedBy,
    reminders: Object.values(reminders)
      .map((reminder) => ({ ...reminder }))
      .sort((left, right) => left.dueAt - right.dueAt || left.id.localeCompare(right.id)),
    snapshots: { ...snapshots },
    operations: operationsOf(doc, tasks, subagents),
    children: [],
  };
}

function runError(record: AnyTaskRecord): string | null {
  const state = record.state;
  if (state.status !== "terminal") return null;
  const outcome = state.outcome;
  if (outcome.status === "completed") return null;
  if (outcome.status === "aborted") return outcome.reason ?? null;
  if (outcome.status === "orphaned") return outcome.reason;
  return outcome.error.message;
}

/** The run's operations in the order they ended, each agent step followed by its subagents. */
function operationsOf(
  doc: Readonly<RunDocState>,
  tasks: Map<number, AnyTaskRecord>,
  subagents: readonly AnyTaskRecord[],
): ExecutionOperation[] {
  const operations: ExecutionOperation[] = [];
  const seen = new Set<string>();
  const push = (key: string): void => {
    if (seen.has(key)) return;
    seen.add(key);
    const op = doc.ops[key];
    if (op !== undefined) {
      const record = tasks.get(op.taskId);
      const reused = op.reusedFrom !== undefined;
      operations.push({
        kind: op.kind,
        key,
        parent: null,
        taskId: op.taskId,
        session: op.session ?? null,
        agent: op.agent ?? null,
        status: reused ? "reused" : record === undefined ? "faulted" : operationStatus(record),
        attempt: null,
        startedAt: record?.startedAt ?? null,
        endedAt: record?.endedAt ?? null,
        error: record === undefined ? `Operation "${key}" lost its Durable task` : operationError(record),
        value: null,
        reusedFrom: op.reusedFrom ?? null,
        filter: op.filter ?? null,
      });
      for (const step of subagents) {
        if ((step.input as AgentInput).parent?.key === key) operations.push(subagentOperation(step)); // only agent steps are listed
      }
      return;
    }
    const state = doc.steps[key];
    if (state === undefined) return;
    operations.push(stepOperation(key, state));
  };
  for (const key of doc.order) push(key);
  for (const [key] of Object.entries(doc.ops).sort((left, right) => left[1].taskId - right[1].taskId)) push(key);
  for (const key of Object.keys(doc.steps).sort()) push(key);
  return operations;
}

/** One subagent of a run, from its own step: the run document does not know it. */
function subagentOperation(record: AnyTaskRecord): ExecutionOperation {
  const input = record.input as AgentInput; // only agent steps are listed as subagents
  return {
    kind: "subagent",
    key: input.key,
    parent: input.parent?.key ?? null,
    taskId: record.id,
    session: input.session,
    agent: input.agent,
    status: operationStatus(record),
    attempt: null,
    startedAt: record.startedAt ?? null,
    endedAt: record.endedAt ?? null,
    error: operationError(record),
    value: null,
    reusedFrom: null,
    filter: null,
  };
}

function operationStatus(record: AnyTaskRecord): OperationStatus {
  const state = record.state;
  if (state.status === "terminal") return state.outcome.status;
  if (state.status === "completing") return "running";
  return state.status;
}

function operationError(record: AnyTaskRecord): string | null {
  const state = record.state;
  if (state.status !== "terminal") return null;
  const outcome = state.outcome;
  if (outcome.status === "completed") return null;
  if (outcome.status === "aborted") return outcome.reason ?? null;
  if (outcome.status === "orphaned") return outcome.reason;
  return outcome.error.message;
}

function stepOperation(key: string, state: RunDocState["steps"][string]): ExecutionOperation {
  const kind = isRestoreKey(key)
    ? "restore"
    : state.status === "done" && state.checkpoint === true
      ? "checkpoint"
      : "step";
  const reusedFrom = state.status === "done" ? (state.reusedFrom ?? null) : null;
  if (state.status === "done") {
    return {
      kind,
      key,
      parent: null,
      taskId: null,
      session: null,
      agent: null,
      status: reusedFrom === null ? "completed" : "reused",
      attempt: state.attempt,
      startedAt: null,
      endedAt: state.finishedAt,
      error: null,
      value: state.value,
      reusedFrom,
      filter: null,
    };
  }
  if (state.status === "failed") {
    return {
      kind,
      key,
      parent: null,
      taskId: null,
      session: null,
      agent: null,
      status: "failed",
      attempt: state.attempt,
      startedAt: null,
      endedAt: state.finishedAt,
      error: state.message,
      value: null,
      reusedFrom: null,
      filter: null,
    };
  }
  if (state.status === "retrying") {
    return {
      kind,
      key,
      parent: null,
      taskId: null,
      session: null,
      agent: null,
      status: "waiting",
      attempt: state.nextAttempt,
      startedAt: null,
      endedAt: null,
      error: state.lastError,
      value: null,
      reusedFrom: null,
      filter: null,
    };
  }
  return {
    kind,
    key,
    parent: null,
    taskId: null,
    session: null,
    agent: null,
    status: "running",
    attempt: state.attempt,
    startedAt: null,
    endedAt: null,
    error: null,
    value: null,
    reusedFrom: null,
    filter: null,
  };
}

type UsageCounters = {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  totalTokens?: number;
  cost?: { total?: number };
};

function sumUsage(state: Readonly<UsageState> | undefined): SessionUsage {
  const total: SessionUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 0,
    cost: 0,
  };
  if (state === undefined) return total;
  for (const usage of Object.values(state.models)) addUsage(total, usage);
  for (const usage of Object.values(state.tools)) addUsage(total, usage);
  return total;
}

function addUsage(total: SessionUsage, usage: UsageCounters): void {
  total.input += usage.input ?? 0;
  total.output += usage.output ?? 0;
  total.cacheRead += usage.cacheRead ?? 0;
  total.cacheWrite += usage.cacheWrite ?? 0;
  total.reasoning += usage.reasoning ?? 0;
  total.totalTokens += usage.totalTokens ?? 0;
  total.cost += usage.cost?.total ?? 0;
}

function pageLimit(value: number | undefined, fallback: number, what: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1) throw new Error(`Invalid ${what} limit: ${String(value)}`);
  return value;
}

function pageCursor(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const after = Number(value);
  if (!Number.isInteger(after) || after < 0) throw new Error(`Invalid page cursor: ${value}`);
  return after;
}

/** The first entry after a cursor, since scans take an inclusive oldest entry ID. */
function entryAfter(after: number): EntryId {
  return (after + 1) as EntryId; // entry IDs are positive integers
}

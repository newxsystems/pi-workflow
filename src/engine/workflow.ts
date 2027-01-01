// defineWorkflow: the Durable run task that executes plain async workflow code from the top on every wake.
import { readFile } from "node:fs/promises";
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineTask,
  type ConversationId,
  type NextTaskState,
  type RunningTask,
  type TaskId,
  type TaskOutcome,
  type TaskRuntime,
  type Tx,
} from "@earendil-works/pi-durable";
import { compile, type Schema, type Static, unknown } from "@earendil-works/pi-schema";
import { AgentStep, DEFAULT_AGENT_TIMEOUT_MS, type AgentInput } from "./agent-step.ts";
import { agentHost, type AgentHost } from "./agents.ts";
import {
  boundValue,
  checkDescription,
  errorText,
  jsonBytes,
  jsonProblemText,
  MAX_OPERATIONS,
  toJsonValue,
} from "./bounds.ts";
import type {
  AgentOptions,
  EventResult,
  SendOptions,
  StepInfo,
  StepOptions,
  WaitOptions,
  Workflow,
  WorkflowContext,
} from "./context.ts";
import { StepFailed } from "./context.ts";
import { continueProblem, forkSession, type SessionEnd } from "./continue-session.ts";
import { isEnvironmentReference, type EnvironmentReference, type WorkspaceHandle } from "./environments.ts";
import { appendEvents, clipError, opEndedEvent, type WorkflowEvent } from "./events.ts";
import { nextOutcome } from "./order.ts";
import { ExecutionPause, executionPause, untilResumed } from "./pause.ts";
import {
  cancelPendingReminders,
  emptyReminders,
  isReminderKey,
  ReminderAnswer,
  reminderPrompt,
  reminderTurnKey,
  reminderWaitKey,
  RunReminders,
  type RemindersState,
} from "./reminders.ts";
import { initialRunDoc, RunDoc, type RunDocState, type RunRestore } from "./run-doc.ts";
import { REMINDER_TOOLS } from "./reminder-tools.ts";
import { assertSchema, formatValidationErrors } from "./schema.ts";
import { NextMessage, PersonAnswer, type Question } from "./questions.ts";
import { recordSent, type Messenger, type Outgoing } from "./sent-messages.ts";
import { listen } from "./replies.ts";
import { withCopies } from "./answer-files.ts";
import { miniAppKey } from "./mini-app.ts";
import { createSession, SessionDoc, type SessionFacts } from "./session-doc.ts";
import {
  filterEntryProblem,
  narrowMcpTools,
  narrowNames,
  type AgentToolFilter,
  type ToolFilterRecord,
} from "./tool-filter.ts";
import {
  DISCARD_SNAPSHOTS_KEY,
  isSnapshotReference,
  restoreKey,
  workspaceOf,
  type SnapshotReference,
} from "./snapshots.ts";
import { MAX_TAGS, mergeTags, tagProblem, tagsProblem } from "./tags.ts";
import type {
  OpKind,
  OpRecord,
  OutcomeInfo,
  RunTaskInput,
  StepState,
  WorkflowState,
} from "./state.ts";
import { HostLimits } from "./slots.ts";
import { StepRunner } from "./steps.ts";
import { SUBAGENT_TOOL } from "./subagents.ts";
import { createWaitTask, Timer } from "./waits.ts";
import { openWorkspace } from "./workspace.ts";

/** The largest note data value the event log accepts. */
const MAX_NOTE_BYTES = 64 * 1024;

/** A task creation requested by the current execution, done in the commit that parks the run. */
type CreateEntry = {
  kind: OpKind;
  /** Reads what `make` needs and a commit may not read any more. */
  prepare?: () => Promise<void>;
  make: (tx: Tx) => Promise<TaskId>;
  session?: string;
  agent?: string;
  /** The environment an agent step attaches to a not yet created session, for the quiet-workspace check. */
  environment?: JsonValue;
  /** An agent step's tool filter, stored with its operation record. */
  filter?: ToolFilterRecord;
};

/** A promise the delivery pump resolves when the operation's outcome is its turn. */
type Waiter = {
  promise: Promise<JsonValue>;
  resolve: (value: JsonValue) => void;
  reject: (error: Error) => void;
};

type End = { kind: "done"; result: JsonValue } | { kind: "failed"; error: unknown };
type TerminalStatus = "completed" | "failed" | "cancelled";

/** The run.ended entry and, for a child run, the parent operation's op.ended entry; every terminal commit uses this. */
function terminalEvents(
  task: { readonly id: TaskId; readonly input: RunTaskInput },
  at: number,
  status: TerminalStatus,
  error: string | null,
): WorkflowEvent[] {
  const events: WorkflowEvent[] = [
    {
      at,
      runId: task.id,
      type: "run.ended",
      status,
      error: error === null ? null : clipError(error),
    },
  ];
  if (task.input.key !== undefined && task.input.runId !== undefined) {
    const opStatus = status === "completed" ? "completed" : status === "failed" ? "failed" : "aborted";
    events.push(opEndedEvent(at, task.input.runId, task.input.key, opStatus, status === "failed" ? error : null));
  }
  return events;
}

/** The events every failed run's terminal commit carries: pending reminders cancelled, then run.ended. */
async function failedEvents(
  tx: Tx,
  task: { readonly id: TaskId; readonly input: RunTaskInput },
  conversationId: ConversationId,
  at: number,
  message: string,
): Promise<WorkflowEvent[]> {
  const reminders = await tx.doc(RunReminders, conversationId, String(task.id), emptyReminders());
  return [...cancelPendingReminders(reminders, task.id, at), ...terminalEvents(task, at, "failed", message)];
}

/** Tells the host a top-level run ended, so its containers, networks and MCP workspaces are cleaned up. */
function notifyExecutionEnded(
  task: { readonly id: TaskId; readonly input: RunTaskInput },
  runHost: AgentHost | undefined,
): void {
  if (task.input.runId !== undefined) return;
  try {
    runHost?.executionEnded?.(task.input.executionId ?? task.id);
  } catch {
    // Cleanup is background work; the next open retries it.
  }
}


/** Defines a workflow from a name, a version, an input schema and plain async code. */
export function defineWorkflow<S extends Schema, R extends JsonValue>(definition: {
  name: string;
  /** One line for agents that may start this workflow. */
  description?: string;
  /** Keeps the management tools of agents from starting its runs or making them go on. */
  peopleOnly?: boolean;
  version: number;
  input: S;
  tags?: Record<string, string>;
  run(ctx: WorkflowContext, input: Static<S>): Promise<R>;
}): Workflow<Static<S>, R> {
  if (definition.name === "") throw new Error("A workflow needs a name");
  if (definition.name.includes("@")) throw new Error(`Workflow name "${definition.name}" must not contain "@"`);
  if (!Number.isInteger(definition.version) || definition.version < 1) {
    throw new Error(`Workflow "${definition.name}" needs a positive integer version`);
  }
  checkDescription(`Workflow "${definition.name}"`, definition.description);
  const validator = compile(definition.input);
  const checkInput = (value: unknown): string | undefined => {
    if (validator.check(value)) return undefined;
    return formatValidationErrors(validator.errors(value));
  };
  const taskName = `wf.run.${definition.name}@${definition.version}`;
  const task = defineTask<RunTaskInput, WorkflowState, JsonValue>({
    name: taskName,
    version: 1,
    initial: () => ({ phase: "run", progress: 0 }),
    phases: {
      run: (task, runtime, context) =>
        // The task input is JSON; defineWorkflow narrows it to Static<S> for the user callback.
        // The task input is JSON; the schema narrows it for the user callback.
        execute(task, runtime, context, definition.run as (ctx: WorkflowContext, input: JsonValue) => Promise<R>),
      finish: (task, runtime, context) => finish(task, runtime, context),
    },
    abort: async (task, runtime, context) => {
      // Resolve the host before the terminal commit; a task runtime may refuse reads after it.
      const limits = await runtime.snapshot(HostLimits, context).catch(() => undefined);
      const runHost = limits === undefined ? undefined : agentHost(limits.hostId);
      const seed = initialRunDoc({
        id: task.id,
        executionId: task.input.executionId ?? task.id,
        parentRunId: task.input.runId ?? null,
        parentKey: task.input.key ?? null,
        workflow: task.input.workflow,
        version: task.input.version,
        startKey: task.input.startKey,
        trigger: null,
        creationTags: {},
        tags: {},
        tagCalls: 0,
        createdAt: runtime.now(),
      });
      await runtime.commit(async (tx) => {
        const doc = await tx.doc(RunDoc, runtime.conversationId, String(task.id), seed);
        if (doc.status !== "cancelled") doc.status = "cancelled";
        const endedAt = runtime.now();
        if (doc.endedAt !== endedAt) doc.endedAt = endedAt;
        if (doc.error !== null) doc.error = null;
        // A cancelled run leaves no pending reminder behind, and its live turns are aborted by the cancel cascade.
        const reminders = await tx.doc(RunReminders, runtime.conversationId, String(task.id), emptyReminders());
        const events: WorkflowEvent[] = [
          { at: endedAt, runId: task.id, type: "run.cancel-requested", by: doc.cancelledBy ?? null },
          ...cancelPendingReminders(reminders, task.id, endedAt),
          ...terminalEvents(task, endedAt, "cancelled", null),
        ];
        await appendEvents(tx, runtime.conversationId, events);
        return { status: "terminal", outcome: { status: "aborted" } };
      }, context);
      if (task.input.runId === undefined) {
        try {
          runHost?.executionEnded?.(task.input.executionId ?? task.id);
        } catch {
          // Cleanup is background work; the next open retries it.
        }
      }
    },
  });
  return {
    name: definition.name,
    ...(definition.description === undefined ? {} : { description: definition.description }),
    ...(definition.peopleOnly === true ? { peopleOnly: true as const } : {}),
    version: definition.version,
    input: definition.input,
    tags: { ...definition.tags },
    checkInput,
    run: definition.run,
    task,
  };
}

async function execute<I extends JsonValue, R extends JsonValue>(
  task: RunningTask<RunTaskInput, Extract<WorkflowState, { phase: "run" }>, JsonValue>,
  runtime: TaskRuntime<RunTaskInput, WorkflowState, JsonValue, object>,
  context: Context,
  run: (ctx: WorkflowContext, input: I) => Promise<R>,
): Promise<void> {
  const checkpoint = task.state.checkpoint;
  let progress = checkpoint.progress;
  const executionId = task.input.executionId ?? task.id;
  const limits = await runtime.snapshot(HostLimits, context).catch(() => undefined);
  const runHost = limits === undefined ? undefined : agentHost(limits.hostId);
  const databaseId = limits?.databaseId ?? "";
  const reminderSchemaJson = toJsonValue(ReminderAnswer);
  if ("problem" in reminderSchemaJson) {
    throw new Error(`The reminder answer schema is ${jsonProblemText(reminderSchemaJson.problem)}`);
  }
  const reminderSchema = reminderSchemaJson.value;
  // Only a top-level run ends an execution; a child ending is not its execution's end.
  const notifyEnded = (): void => {
    if (task.input.runId !== undefined) return;
    try {
      runHost?.executionEnded?.(executionId);
    } catch {
      // Cleanup is background work; a failure is reported by the environment and retried at the next open.
    }
  };
  const stored = await runtime.snapshot(RunDoc, runtime.conversationId, String(task.id), context);
  if (stored === undefined) throw new Error(`Run document ${String(task.id)} is missing`);
  const trigger = stored.trigger === null ? null : Object.freeze({ ...stored.trigger });
  const seed: RunDocState = { ...stored };
  const ops: Record<string, OpRecord> = { ...stored.ops };
  const order: string[] = [...stored.order];
  const orderSet = new Set(order);
  const sessions = { ...stored.sessions };
  // Run documents written before MB2 have no restores; only a branch has any.
  const restores = stored.restores ?? {};
  const steps: Record<string, StepState> = cloneSteps(stored.steps);
  const tags: Record<string, string> = { ...stored.creationTags };
  const notes: Record<string, true> = { ...stored.notes };
  let opsCount = stored.opsCount;
  let tagCall = 0;
  let storedTagCalls = stored.tagCalls;

  const dirtyOps = new Set<string>();
  const dirtySessions = new Set<string>();
  const dirtySteps = new Set<string>();
  const dirtyTags = new Set<string>();
  const dirtyNotes = new Set<string>();
  let writtenOrder = order.length;

  type SequencedEvent = { seq: number; event: WorkflowEvent };
  let eventSeq = 0;
  const nextEventSeq = (): number => {
    eventSeq++;
    return eventSeq;
  };
  const pendingTagEvents: SequencedEvent[] = [];
  const pendingNoteEvents: SequencedEvent[] = [];
  const createEventInfo = new Map<string, { seq: number; at: number }>();
  const stepEventInfo = new Map<string, { state: StepState; seq: number; at: number }>();
  // One extra event per step, written in the commit that stores the step's done state: a snapshot or a restore.
  const stepExtras = new Map<string, WorkflowEvent>();

  type RunWrite = {
    status: RunDocState["status"];
    endedAt: number | null;
    error: string | null;
    count?: number;
  };
  type StepWrite = { key: string; state: StepState; seq: number | null; at: number | null };
  type WrittenChanges = {
    opKeys: string[];
    sessionNames: string[];
    stepWrites: StepWrite[];
    tagWrites: { key: string; value: string }[];
    tagEvents: SequencedEvent[];
    noteKeys: string[];
    noteEvents: SequencedEvent[];
    orderTo: number;
    tagCalls: number;
  };

  /** Writes only the facts that changed since the last successful commit, and reports what to mark after it. */
  /** The messages this invocation posts, by their step: whose they are, and which question they ask. */
  const posts = new Map<string, { conversationId: ConversationId | null; question?: Question }>();

  const writeRunChanges = async (tx: Tx, write: RunWrite): Promise<WrittenChanges> => {
    const doc = await tx.doc(RunDoc, runtime.conversationId, String(task.id), seed);
    const opKeys = [...dirtyOps];
    const sessionNames = [...dirtySessions];
    const stepWrites: StepWrite[] = [];
    for (const key of dirtySteps) {
      const state = steps[key];
      if (state === undefined) continue;
      const info = stepEventInfo.get(key);
      const use = info !== undefined && info.state === state;
      stepWrites.push({ key, state, seq: use ? info.seq : null, at: use ? info.at : null });
    }
    for (const key of opKeys) {
      const op = ops[key];
      if (op !== undefined) doc.ops[key] = op;
    }
    for (const name of sessionNames) {
      const conversationId = sessions[name];
      if (conversationId !== undefined) doc.sessions[name] = conversationId;
    }
    for (const { key, state } of stepWrites) {
      doc.steps[key] = state;
      const post = posts.get(key);
      if (post === undefined || state.status !== "done") continue;
      await recordSent(tx, state.value as string[], task.id, post.conversationId, post.question); // such a step stores the keys
    }
    const tagWrites: { key: string; value: string }[] = [];
    for (const key of dirtyTags) {
      const value = tags[key];
      if (value === undefined) continue;
      tagWrites.push({ key, value });
      if (doc.tags[key] !== value) doc.tags[key] = value;
    }
    const tagEvents = [...pendingTagEvents];
    const tagCalls = tagCall;
    if (tagCalls > doc.tagCalls) doc.tagCalls = tagCalls;
    const noteKeys = [...dirtyNotes];
    const noteEventKeys: string[] = [];
    for (const key of noteKeys) {
      if (doc.notes[key] === true) continue;
      doc.notes[key] = true;
      noteEventKeys.push(key);
    }
    const noteEvents = pendingNoteEvents.filter(
      (entry) => entry.event.type === "note" && noteEventKeys.includes(entry.event.key),
    );
    const orderTo = order.length;
    for (const key of order.slice(writtenOrder, orderTo)) doc.order.push(key);
    if (doc.status !== write.status) doc.status = write.status;
    if (doc.endedAt !== write.endedAt) doc.endedAt = write.endedAt;
    if (doc.error !== write.error) doc.error = write.error;
    const count = write.count ?? opsCount;
    if (doc.opsCount !== count) doc.opsCount = count;
    return {
      opKeys,
      sessionNames,
      stepWrites,
      tagWrites,
      tagEvents,
      noteKeys,
      noteEvents,
      orderTo,
      tagCalls,
    };
  };

  /** Marks changes as written only after the commit that carried them was stored. */
  const markWritten = (written: WrittenChanges): void => {
    for (const key of written.opKeys) dirtyOps.delete(key);
    for (const name of written.sessionNames) dirtySessions.delete(name);
    for (const { key, state } of written.stepWrites) {
      // A newer state replaced this one while the commit was in flight; it stays dirty for the next commit.
      if (steps[key] === state) dirtySteps.delete(key);
    }
    for (const { key, value } of written.tagWrites) {
      // A newer value replaced this one while the commit was in flight; it stays dirty for the next commit.
      if (tags[key] === value) dirtyTags.delete(key);
    }
    for (const entry of written.tagEvents) {
      const index = pendingTagEvents.indexOf(entry);
      if (index !== -1) pendingTagEvents.splice(index, 1);
    }
    for (const key of written.noteKeys) dirtyNotes.delete(key);
    for (const entry of written.noteEvents) {
      const index = pendingNoteEvents.indexOf(entry);
      if (index !== -1) pendingNoteEvents.splice(index, 1);
    }
    storedTagCalls = Math.max(storedTagCalls, written.tagCalls);
    writtenOrder = Math.max(writtenOrder, written.orderTo);
  };

  const runningCheckpoint = (): WorkflowState => ({ phase: "run", progress: progress + 1 });
  const committed = (): void => {
    progress++;
  };

  const outcomes = new Map<string, OutcomeInfo>();
  const statuses = new Map<TaskId, { terminal: boolean }>();
  const live = new Set<TaskId>();
  for (const [key, op] of Object.entries(ops)) {
    const record = await runtime.getTask(op.taskId, context);
    if (record === undefined) {
      // Durable never deletes tasks, so this is corruption; end the operation instead of waiting forever.
      statuses.set(op.taskId, { terminal: true });
      outcomes.set(key, {
        key,
        endedAt: 0,
        taskId: op.taskId,
        outcome: { status: "failed", error: { message: `Operation "${key}" lost its Durable task` } },
      });
      continue;
    }
    const terminal = record.state.status === "terminal";
    statuses.set(op.taskId, { terminal });
    if (terminal) {
      outcomes.set(key, {
        key,
        endedAt: record.endedAt ?? 0,
        taskId: op.taskId,
        outcome: record.state.outcome as TaskOutcome<JsonValue>, // a task record read without its result type
      });
    } else if (op.reusedFrom !== undefined) {
      // A branch only reuses finished operations; a live task here would be a stale pointer, not work to wait for.
      outcomes.set(key, {
        key,
        endedAt: 0,
        taskId: op.taskId,
        outcome: { status: "failed", error: { message: `Reused operation "${key}" points at a task that did not finish` } },
      });
    } else {
      live.add(op.taskId);
    }
  }
  for (const [key, state] of Object.entries(steps)) {
    const outcome = stepOutcome(key, state);
    if (outcome !== undefined) outcomes.set(key, outcome);
  }

  /** The events that the facts in one commit make true, in program order. */
  const eventsForWritten = (written: WrittenChanges): SequencedEvent[] => {
    const events: SequencedEvent[] = [...written.tagEvents, ...written.noteEvents];
    for (const key of written.opKeys) {
      const op = ops[key];
      if (op === undefined) continue;
      const info = createEventInfo.get(key);
      if (info === undefined) continue;
      events.push({
        seq: info.seq,
        event: {
          at: info.at,
          runId: task.id,
          type: "op.created",
          key,
          kind: op.kind,
          session: op.session ?? null,
          agent: op.agent ?? null,
        },
      });
    }
    for (const { key, state, seq, at } of written.stepWrites) {
      if (seq === null || at === null) continue;
      if (state.status === "retrying") {
        events.push({
          seq,
          event: {
            at,
            runId: task.id,
            type: "step.attempt-failed",
            key,
            attempt: state.attempt,
            error: clipError(state.lastError),
          },
        });
      } else if (state.status === "failed") {
        events.push({
          seq,
          event: {
            at,
            runId: task.id,
            type: "step.attempt-failed",
            key,
            attempt: state.attempt,
            error: clipError(state.message),
          },
        });
        events.push({
          seq,
          event: {
            at,
            runId: task.id,
            type: "step.ended",
            key,
            status: "failed",
            error: clipError(state.message),
          },
        });
      } else if (state.status === "done") {
        const extra = stepExtras.get(key);
        if (extra !== undefined) events.push({ seq, event: extra });
        events.push({
          seq,
          event: {
            at,
            runId: task.id,
            type: "step.ended",
            key,
            status: "completed",
            error: null,
          },
        });
      }
    }
    return events.sort((left, right) => left.seq - right.seq);
  };

  const appendInOrder = async (tx: Tx, events: readonly SequencedEvent[]): Promise<void> => {
    const ordered = [...events].sort((left, right) => left.seq - right.seq);
    await appendEvents(tx, runtime.conversationId, ordered.map((entry) => entry.event));
  };

  const waiters = new Map<string, Waiter>();
  const creates = new Map<string, CreateEntry>();
  const refusedEvents: { key: string; reason: string }[] = [];
  const childEvents: SequencedEvent[] = [];
  const used = new Set<string>();
  const delivered = new Set<string>();
  let fatal: string | undefined;
  let stepCommitError: unknown;
  let activity = 0;
  const touch = (): void => {
    activity++;
  };

  const fail = (message: string): never => {
    // These are workflow-programming errors, not host failures: the run fails even if the workflow catches the throw.
    fatal = message;
    throw new Error(message);
  };

  const claim = (key: string, kind: OpKind | "step" | "checkpoint" | "note"): void => {
    if (typeof key !== "string" || key === "") fail("An operation key must be a non-empty string");
    if (key.startsWith("wf:")) {
      fail(`Operation key "${key}" starts with "wf:", which pi-workflows reserves for its own operations`);
    }
    if (used.has(key)) fail(`Operation key "${key}" is used twice in one workflow execution`);
    used.add(key);
    const op = ops[key];
    const step = steps[key];
    const noted = notes[key] === true;
    if (kind === "note") {
      if (op !== undefined) fail(`Operation key "${key}" is already used by a ${op.kind} operation`);
      if (step !== undefined) fail(`Operation key "${key}" is already used by a ${inlineKind(step)}`);
      // The note key is in the run document, so a replay finds it already written.
      if (noted) return;
      if (opsCount >= MAX_OPERATIONS) {
        fail(`Workflow run has more than ${MAX_OPERATIONS} operations; move part of it into a child workflow`);
      }
      opsCount++;
      return;
    }
    if (noted) fail(`Operation key "${key}" is already used by a note`);
    const inline = kind === "step" || kind === "checkpoint";
    if (step !== undefined) {
      const existing = inlineKind(step);
      if (!inline || existing !== kind) {
        fail(`Operation key "${key}" is already used by a ${existing}; it is asked for as ${kind}`);
      }
    }
    if (op !== undefined) {
      if (inline || op.kind !== kind) {
        fail(`Operation key "${key}" is already used by a ${op.kind}; it is asked for as ${kind}`);
      }
    }
    if (op === undefined && step === undefined) {
      if (opsCount >= MAX_OPERATIONS) {
        fail(`Workflow run has more than ${MAX_OPERATIONS} operations; move part of it into a child workflow`);
      }
      opsCount++;
    }
  };

  const waiter = (key: string): Waiter => {
    const created = deferred();
    waiters.set(key, created);
    return created;
  };

  const ensureCreate = (key: string, entry: CreateEntry, countOperation = false): void => {
    if (creates.has(key)) return;
    if (countOperation) {
      // Internal retry timers are operations too; bound the checkpoint before scheduling another.
      if (opsCount >= MAX_OPERATIONS) {
        fail(`Workflow run has more than ${MAX_OPERATIONS} operations; move part of it into a child workflow`);
      }
      opsCount++;
    }
    creates.set(key, entry);
    if (!(entry.kind === "timer" && key.startsWith("$retry:"))) {
      createEventInfo.set(key, { seq: nextEventSeq(), at: runtime.now() });
    }
  };

  const timer = (key: string, until: number, counted: boolean): "ready" | "pending" => {
    const op = ops[key];
    if (op !== undefined) {
      if (statuses.get(op.taskId)?.terminal === true) return "ready";
      live.add(op.taskId);
      return "pending";
    }
    ensureCreate(
      key,
      {
        kind: "timer",
        make: (tx) =>
          tx.createTask(
            Timer,
            { until, executionId, runId: task.id, key },
            { ownership: { kind: "task", taskId: task.id } },
          ),
      },
      !counted,
    );
    return "pending";
  };

  let commitTail: Promise<void> = Promise.resolve();
  const serialize = <T>(run: () => Promise<T>): Promise<T> => {
    const next = commitTail.then(run, run);
    commitTail = next.then(() => undefined, () => undefined);
    return next;
  };

  /** Operations counted by claim but not yet created; a deferred create must not count twice on a replay. */
  const storedOpsCount = (): number => {
    let pending = 0;
    for (const [key, entry] of creates) {
      if (entry.kind !== "timer" && ops[key] === undefined) pending++;
    }
    return opsCount - pending;
  };

  const commitStep = (key: string): Promise<void> => {
    const state = steps[key];
    if (state !== undefined && (state.status === "done" || state.status === "failed") && !orderSet.has(key)) {
      // The outcome and its delivery position are stored in the same commit; the workflow gets it after.
      order.push(key);
      orderSet.add(key);
    }
    return serialize(async () => {
      let written: WrittenChanges | undefined;
      await runtime.commit(async (tx) => {
        written = await writeRunChanges(tx, {
          status: "running",
          endedAt: null,
          error: null,
          count: storedOpsCount(),
        });
        await appendInOrder(tx, eventsForWritten(written));
        return { status: "running", checkpoint: runningCheckpoint() };
      }, context);
      if (written !== undefined) {
        for (const stepWrite of written.stepWrites) stepExtras.delete(stepWrite.key);
        markWritten(written);
        committed();
      }
    });
  };

  /** Host code's handle on a workspace of this execution; a directory checkpoint and a restore open it the same way. */
  const openStepWorkspace = (reference: EnvironmentReference, signal: AbortSignal): Promise<WorkspaceHandle> => {
    if (runHost === undefined) throw new Error("The host that owns this run is not open");
    return openWorkspace(
      runHost.environments,
      reference,
      { databaseId, executionId, conversationId: runtime.conversationId },
      signal,
    );
  };

  const stepRunner = new StepRunner({
    signal: runtime.signal,
    steps,
    outcomes,
    now: () => runtime.now(),
    timer,
    commitStep,
    touch,
    workspace: openStepWorkspace,
    commitFailed: (error) => {
      stepCommitError = error;
      touch();
    },
    stepChanged: (key) => {
      dirtySteps.add(key);
      const state = steps[key];
      if (state === undefined) return;
      if (state.status === "retrying" || state.status === "done" || state.status === "failed") {
        stepEventInfo.set(key, {
          state,
          seq: nextEventSeq(),
          at: state.status === "retrying" ? runtime.now() : state.finishedAt,
        });
      } else {
        stepEventInfo.delete(key);
      }
    },
  });

  /** Inline commits other than steps; the run must not park while one is in flight. */
  const inlineCommits = new Set<Promise<void>>();
  const inlineRace = (): Promise<unknown> | undefined =>
    inlineCommits.size === 0 ? undefined : Promise.race(inlineCommits);
  /** Waits for host code the workflow left running and for the commits an inline operation is making. */
  const stopAll = async (): Promise<void> => {
    await stepRunner.stop();
    await Promise.allSettled([...inlineCommits]);
  };

  /** The terminal commit: the run document, its pending records and run.ended are stored together. */
  const commitTerminal = async (
    status: "completed" | "failed",
    outcome: TaskOutcome<JsonValue>,
    error: string | null,
  ): Promise<void> => {
    let written: WrittenChanges | undefined;
    await serialize(() =>
      runtime.commit(async (tx) => {
        const at = runtime.now();
        written = await writeRunChanges(tx, { status, endedAt: at, error });
        const events = eventsForWritten(written);
        const tail =
          status === "failed"
            ? await failedEvents(tx, task, runtime.conversationId, at, error ?? "unknown error")
            : terminalEvents(task, at, status, error);
        for (const event of tail) {
          events.push({ seq: nextEventSeq(), event });
        }
        await appendInOrder(tx, events);
        return { status: "terminal", outcome };
      }, context),
    );
    if (written !== undefined) markWritten(written);
    notifyEnded();
  };

  /** The workspace a session works in, from its document; a session without an environment has none. */
  const sessionWorkspace = async (session: string): Promise<string | undefined> => {
    const conversationId = sessions[session];
    if (conversationId === undefined) return undefined;
    const doc = await runtime.snapshot(SessionDoc, conversationId, context);
    return doc === undefined || doc.environment === null ? undefined : workspaceOf(doc.environment);
  };

  /** One run's live agent steps on this workspace, its child runs at any depth included (rule 3: the whole execution). */
  const runAgentOn = async (runId: number, workspace: string, seen: Set<number>): Promise<string | undefined> => {
    if (seen.has(runId)) return undefined;
    seen.add(runId);
    const doc = await runtime.snapshot(RunDoc, runtime.conversationId, String(runId), context);
    if (doc === undefined) return undefined;
    for (const [key, op] of Object.entries(doc.ops)) {
      if (op.kind === "agent" && op.session !== undefined) {
        const record = await runtime.getTask(op.taskId, context);
        if (record === undefined || record.state.status === "terminal") continue;
        const conversationId = doc.sessions[op.session];
        if (conversationId === undefined) continue;
        const session = await runtime.snapshot(SessionDoc, conversationId, context);
        const name = session === undefined || session.environment === null ? undefined : workspaceOf(session.environment);
        if (name === workspace) return `"${key}" of run ${runId}`;
      }
      if (op.kind === "child") {
        const found = await runAgentOn(op.taskId, workspace, seen);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };

  /** A live agent operation with a session on this workspace, reminder turns included: a checkpoint waits for it. */
  const liveAgentOn = async (workspace: string): Promise<string | undefined> => {
    // This run first: its own live steps, and steps asked for in this commit, which have no task or session document yet.
    for (const [key, op] of Object.entries(ops)) {
      if (op.reusedFrom !== undefined || statuses.get(op.taskId)?.terminal !== false) continue;
      if (op.kind === "agent" && op.session !== undefined && (await sessionWorkspace(op.session)) === workspace) {
        return `"${key}"`;
      }
    }
    for (const [key, entry] of creates) {
      if (entry.kind !== "agent" || entry.session === undefined) continue;
      const name = sessions[entry.session] === undefined
        ? workspaceOf(entry.environment ?? null)
        : await sessionWorkspace(entry.session);
      if (name === workspace) return `"${key}"`;
    }
    // Then the whole execution: this run's children, and each run above it with all its children, siblings included.
    const seen = new Set<number>();
    for (const op of Object.values(ops)) {
      if (op.kind !== "child" || statuses.get(op.taskId)?.terminal !== false) continue;
      const found = await runAgentOn(op.taskId, workspace, seen);
      if (found !== undefined) return found;
    }
    let parent: number | null = stored.parentRunId;
    while (parent !== null && !seen.has(parent)) {
      const found = await runAgentOn(parent, workspace, seen);
      if (found !== undefined) return found;
      const parentDoc = await runtime.snapshot(RunDoc, runtime.conversationId, String(parent), context);
      parent = parentDoc?.parentRunId ?? null;
    }
    return undefined;
  };

  /** The newest directory checkpoint of this workspace in this run, for an incremental capture bundle. */
  const previousCheckpoint = (workspace: string, key: string): string | undefined => {
    let found: { at: number; commit: string } | undefined;
    for (const [stepKey, state] of Object.entries(steps)) {
      if (stepKey === key || state.status !== "done" || state.checkpoint !== true) continue;
      // Only this execution's own checkpoints can be a base; a branch's first one is a full bundle.
      if (state.reusedFrom !== undefined) continue;
      if (!isSnapshotReference(state.value) || state.value.workspace !== workspace) continue;
      if (state.value.method !== "git") continue;
      if (found === undefined || state.finishedAt > found.at) found = { at: state.finishedAt, commit: state.value.commit };
    }
    return found?.commit;
  };

  /** The host work of a directory checkpoint: the step's reference and the workspace it snapshotted. */
  const captureWorkspace = async (
    key: string,
    environment: EnvironmentReference,
    signal: AbortSignal,
  ): Promise<{ value: JsonValue; workspace: string }> => {
    if (runHost === undefined) throw new Error(`Checkpoint "${key}" needs the host that owns this run, which is not open`);
    const store = runHost.snapshots;
    if (store === undefined) {
      throw new Error(`Checkpoint "${key}" cannot snapshot a workspace: openHost() was given no snapshots`);
    }
    const definition = runHost.environments.get(environment.kind);
    if (definition === undefined) {
      throw new Error(`Checkpoint "${key}" names environment kind "${environment.kind}", which this host does not provide`);
    }
    if (definition.freshWorkspace !== true) {
      throw new Error(
        `Checkpoint "${key}" cannot snapshot a ${environment.kind} environment: only a kind whose every execution ` +
          "gets its own, empty workspace can be snapshotted",
      );
    }
    const workspace = workspaceOf(environment);
    if (workspace === undefined) {
      throw new Error(`Checkpoint "${key}" needs an environment reference with a workspace name`);
    }
    const config = store.configOf(workspace);
    if (config === undefined) {
      throw new Error(
        `Checkpoint "${key}" cannot snapshot workspace "${workspace}": openHost() has no snapshots entry for it`,
      );
    }
    const busy = await liveAgentOn(workspace);
    if (busy !== undefined) {
      throw new Error(
        `Checkpoint "${key}" cannot snapshot workspace "${workspace}": agent operation ${busy} is live on it`,
      );
    }
    // The engine dispatches by method: each store captures and restores in the way its method stores data.
    const shared = {
      workspace,
      executionId,
      key,
      handle: await openStepWorkspace(environment, signal),
      signal,
    };
    let reference: SnapshotReference;
    if (config.method === "git") {
      const git = store.git;
      if (git === undefined) {
        throw new Error(`Checkpoint "${key}" cannot snapshot workspace "${workspace}": this host has no git snapshot store`);
      }
      reference = await git.create({ ...shared, config, previous: previousCheckpoint(workspace, key) });
    } else {
      const chunks = store.chunks;
      if (chunks === undefined) {
        throw new Error(
          `Checkpoint "${key}" cannot snapshot workspace "${workspace}": this host has no chunks snapshot store`,
        );
      }
      reference = await chunks.create({ ...shared, config });
    }
    stepExtras.set(key, {
      at: runtime.now(),
      runId: task.id,
      type: "snapshot.created",
      workspace,
      key,
      method: reference.method,
      bytes: reference.bytes,
    });
    const value = toJsonValue(reference);
    if ("problem" in value) {
      throw new Error(`The snapshot of workspace "${workspace}" is ${jsonProblemText(value.problem)}`);
    }
    return { value: value.value, workspace };
  };

  /** One directory checkpoint: the host work, then its done or failed state and events in one commit. */
  const captureOne = async (key: string, environment: EnvironmentReference): Promise<void> => {
    steps[key] = { status: "running", attempt: 1, checkpoint: true };
    dirtySteps.add(key);
    touch();
    await commitStep(key);
    if (runtime.signal.aborted) throw abortReason(runtime.signal);
    let value: JsonValue | undefined;
    let workspace: string | undefined;
    let problem: string | undefined;
    try {
      const capture = await captureWorkspace(key, environment, runtime.signal);
      value = capture.value;
      workspace = capture.workspace;
    } catch (error) {
      if (runtime.signal.aborted) throw abortReason(runtime.signal);
      problem = errorText(error);
    }
    if (problem === undefined) {
      const state: StepState = {
        status: "done",
        attempt: 1,
        value: value === undefined ? null : value,
        finishedAt: runtime.now(),
        checkpoint: true,
      };
      steps[key] = state;
      stepEventInfo.set(key, { state, seq: nextEventSeq(), at: state.finishedAt });
    } else {
      const state: StepState = {
        status: "failed",
        attempt: 1,
        message: problem,
        finishedAt: runtime.now(),
        checkpoint: true,
      };
      steps[key] = state;
      stepEventInfo.set(key, { state, seq: nextEventSeq(), at: state.finishedAt });
    }
    dirtySteps.add(key);
    await commitStep(key);
    if (runtime.signal.aborted) throw abortReason(runtime.signal);
    const outcome = stepOutcome(key, steps[key] ?? { status: "running", attempt: 1 });
    if (outcome !== undefined) outcomes.set(key, outcome);
    if (problem === undefined && workspace !== undefined && value !== undefined && isSnapshotReference(value)) {
      // The checkpoint is stored now, so the host's index can take it without reading this document again.
      const state = steps[key];
      try {
        runHost?.snapshotCaptured?.(executionId, {
          workspace,
          key,
          method: value.method,
          bytes: value.bytes,
          created: state?.status === "done" ? state.finishedAt : runtime.now(),
        });
      } catch {
        // The catalog copy is never a decision; a failure to refresh it must not fail the run.
      }
    }
    touch();
  };

  /** Marks the run so its snapshot data goes when it completes; the host reads the mark from the run document. */
  const commitDiscard = async (): Promise<void> => {
    const state: StepState = { status: "done", attempt: 1, value: null, finishedAt: runtime.now() };
    steps[DISCARD_SNAPSHOTS_KEY] = state;
    dirtySteps.add(DISCARD_SNAPSHOTS_KEY);
    stepEventInfo.set(DISCARD_SNAPSHOTS_KEY, { state, seq: nextEventSeq(), at: state.finishedAt });
    await commitStep(DISCARD_SNAPSHOTS_KEY);
    const outcome = stepOutcome(DISCARD_SNAPSHOTS_KEY, state);
    if (outcome !== undefined) outcomes.set(DISCARD_SNAPSHOTS_KEY, outcome);
    touch();
  };

  /** One workspace of the branch, restored through the store; the branch's live steps run only after this. */
  const restoreWorkspace = async (workspace: string, entry: RunRestore): Promise<void> => {
    if (runHost === undefined) {
      throw new Error(`Workspace "${workspace}" cannot be restored: the host that owns this run is not open`);
    }
    const store = runHost.snapshots;
    if (store === undefined) {
      throw new Error(`Workspace "${workspace}" cannot be restored: openHost() was given no snapshots`);
    }
    const config = store.configOf(workspace);
    if (config === undefined) {
      throw new Error(`Workspace "${workspace}" cannot be restored: openHost() has no snapshots entry for it`);
    }
    const definition = runHost.environments.get(entry.environment.kind);
    if (definition?.freshWorkspace !== true) {
      throw new Error(
        `Workspace "${workspace}" cannot be restored: environment kind "${entry.environment.kind}" does not give ` +
          "every execution its own, empty workspace",
      );
    }
    const shared = {
      workspace,
      sourceRun: entry.sourceRun,
      key: entry.key,
      handle: await openStepWorkspace(entry.environment, runtime.signal),
      signal: runtime.signal,
    };
    if (config.method === "git") {
      const git = store.git;
      if (git === undefined) {
        throw new Error(`Workspace "${workspace}" cannot be restored: this host has no git snapshot store`);
      }
      if (entry.reference.method !== "git") {
        throw new Error(
          `Workspace "${workspace}" now uses the git method, but its checkpoint was captured with ` +
            `the ${entry.reference.method} method`,
        );
      }
      await git.restore({ ...shared, config, reference: entry.reference });
      return;
    }
    const chunks = store.chunks;
    if (chunks === undefined) {
      throw new Error(`Workspace "${workspace}" cannot be restored: this host has no chunks snapshot store`);
    }
    if (entry.reference.method !== "chunks") {
      throw new Error(
        `Workspace "${workspace}" now uses the chunks method, but its checkpoint was captured with ` +
          `the ${entry.reference.method} method`,
      );
    }
    await chunks.restore({ ...shared, config, reference: entry.reference });
  };

  /** One restore step under its reserved key: at least once across a crash, and its failure ends the branch. */
  const restoreOne = async (workspace: string, entry: RunRestore): Promise<string | undefined> => {
    const key = restoreKey(workspace);
    const stored_ = steps[key];
    if (stored_?.status === "done") return undefined;
    if (stored_?.status === "failed") return stored_.message;
    if (stored_ === undefined) {
      if (opsCount >= MAX_OPERATIONS) {
        return `Workflow run has more than ${MAX_OPERATIONS} operations; move part of it into a child workflow`;
      }
      opsCount++;
    }
    steps[key] = { status: "running", attempt: 1 };
    dirtySteps.add(key);
    await commitStep(key);
    if (runtime.signal.aborted) throw abortReason(runtime.signal);
    let problem: string | undefined;
    try {
      await restoreWorkspace(workspace, entry);
    } catch (error) {
      if (runtime.signal.aborted) throw abortReason(runtime.signal);
      problem = errorText(error);
    }
    if (problem === undefined) {
      const value = toJsonValue(entry.reference);
      if ("problem" in value) problem = `The snapshot of workspace "${workspace}" is ${jsonProblemText(value.problem)}`;
      else {
        const state: StepState = { status: "done", attempt: 1, value: value.value, finishedAt: runtime.now() };
        steps[key] = state;
        stepEventInfo.set(key, { state, seq: nextEventSeq(), at: state.finishedAt });
        stepExtras.set(key, {
          at: state.finishedAt,
          runId: task.id,
          type: "workspace.restored",
          workspace,
          from: entry.key,
          sourceRun: entry.sourceRun,
          method: entry.reference.method,
        });
      }
    }
    if (problem !== undefined) {
      const state: StepState = { status: "failed", attempt: 1, message: problem, finishedAt: runtime.now() };
      steps[key] = state;
      stepEventInfo.set(key, { state, seq: nextEventSeq(), at: state.finishedAt });
    }
    dirtySteps.add(key);
    await commitStep(key);
    return problem;
  };

  const isPaused = async (): Promise<boolean> =>
    (await runtime.snapshot(ExecutionPause, String(executionId), context))?.paused === true;

  /** Creates the Durable task of a requested operation and stores it as the run's operation. */
  const createOperation = async (tx: Tx, key: string, entry: CreateEntry): Promise<TaskId> => {
    const id = await entry.make(tx);
    ops[key] = {
      kind: entry.kind,
      taskId: id,
      ...(entry.session === undefined ? {} : { session: entry.session }),
      ...(entry.agent === undefined ? {} : { agent: entry.agent }),
      ...(entry.filter === undefined ? {} : { filter: entry.filter }),
    };
    dirtyOps.add(key);
    return id;
  };

  /**
   * Parks a paused run until the resume, after storing what changed. No workflow code runs meanwhile; the next
   * execution finds every result that arrived. Work already created goes on or holds itself. Sleeps, waits and retry
   * delays the workflow already asked for are created here, so their time runs from when they were asked for; agents
   * and children start after the resume.
   */
  const parkPaused = async (): Promise<void> => {
    await stopAll();
    let written: WrittenChanges | undefined;
    await serialize(() =>
      runtime.commit(async (tx) => {
        const pause = await executionPause(tx, executionId);
        for (const [key, entry] of creates) {
          const keepsTime = entry.kind === "sleep" || entry.kind === "wait" || entry.kind === "timer";
          if (keepsTime && ops[key] === undefined) await createOperation(tx, key, entry);
        }
        written = await writeRunChanges(tx, {
          status: pause.paused ? "waiting" : "running",
          endedAt: null,
          error: null,
          count: storedOpsCount(),
        });
        await appendInOrder(tx, eventsForWritten(written));
        // Resumed since the check: execute again at once.
        if (!pause.paused) return { status: "running", checkpoint: runningCheckpoint() };
        return untilResumed(pause, task.id, runningCheckpoint());
      }, context),
    );
    if (written !== undefined) markWritten(written);
    reportRefusedEvents();
  };

  if (await isPaused()) return parkPaused();
  // MB2 rule 8: a branch restores its workspaces before its first live operation, so no workflow code has run yet.
  for (const [workspace, entry] of Object.entries(restores)) {
    const problem = await restoreOne(workspace, entry);
    if (problem === undefined && await isPaused()) return parkPaused();
    if (problem === undefined) continue;
    await commitTerminal("failed", { status: "failed", error: { message: problem } }, problem);
    return;
  }

  /** A step that stores a page for a message; data from the page is then a reply to `mini-app/<id>`. */
  const storeMiniApp = async (key: string, app: NonNullable<SendOptions["miniApp"]>, session: string | undefined): Promise<Outgoing["miniApp"]> => {
    const conversationId = session === undefined ? null : sessions[session];
    if (conversationId === undefined) return fail(`Message "${key}" names session "${session}", which this run does not have`);
    posts.set(`${key}:app`, { conversationId });
    const [stored = ""] = await contextOperations.step(`${key}:app`, async ({ workspace }) => {
      if (runHost === undefined) throw new Error("The host that owns this run is not open");
      const html = await withCopies(await workspace(app.from), [app.path], async ([copy]) => (copy === undefined ? "" : readFile(copy.path, "utf8")));
      return [miniAppKey(await runHost.miniApps.save({ html, title: app.title, conversationId, tags: { ...tags } }))];
    }, { attempts: 3, timeoutMs: 120_000 });
    return { id: stored.slice(miniAppKey("").length), title: app.title };
  };

  /** A step that posts a message; writeRunChanges() records what was posted in the commit that stores the step. */
  const post = async (
    key: string,
    via: Messenger,
    message: Outgoing | NonNullable<SendOptions["files"]>,
    session: string | undefined,
    question: Question | undefined,
    options: StepOptions,
  ): Promise<void> => {
    const conversationId = session === undefined ? null : sessions[session];
    if (conversationId === undefined) return fail(`Message "${key}" names session "${session}", which this run does not have`);
    posts.set(key, { conversationId, ...(question === undefined ? {} : { question }) });
    await contextOperations.step(key, async ({ signal, workspace }) => {
      if ("text" in message) return [...await via.post(message, tags, signal)];
      if (via.postFiles === undefined) throw new Error("This connection cannot post files");
      return withCopies(await workspace(message.from), message.paths, async (files) => [...await via.postFiles?.(files, tags, signal) ?? []]);
    }, {
      attempts: 3,
      timeoutMs: "text" in message ? 120_000 : 10 * 60_000,
      ...options,
    });
  };

  /** The waits of `ctx.nextMessage`. */
  const personWaits = new Set<string>();

  /** `before` runs in the commit that creates the wait, ahead of it. */
  const wait = <A extends Schema = Schema<JsonValue>>(
    key: string,
    options: WaitOptions<A> | undefined,
    before?: (tx: Tx) => Promise<void>,
  ): Promise<EventResult<Static<A>>> => {
    claim(key, "wait");
    const pending = waiter(key);
    if (ops[key] === undefined) {
      const schemaJson = toJsonValue(options?.schema ?? unknown());
      if ("problem" in schemaJson) {
        throw new Error(`The schema of wait "${key}" is ${jsonProblemText(schemaJson.problem)}`);
      }
      assertSchema(schemaJson.value, `The schema of wait "${key}"`);
      const timeoutMs = options?.timeoutMs;
      if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 0)) {
        throw new Error(`Wait "${key}" has an invalid timeoutMs value: ${String(timeoutMs)}`);
      }
      const deadline = timeoutMs === undefined ? null : runtime.now() + timeoutMs;
      ensureCreate(key, {
        kind: "wait",
        make: async (tx) => {
          await before?.(tx);
          return createWaitTask(
            tx,
            {
              executionId,
              runId: task.id,
              key,
              inboxKey: `${task.id}:${key}`,
              schema: schemaJson.value,
              deadline,
              owner: { kind: "task", taskId: task.id },
            },
            (reason) => refusedEvents.push({ key, reason }),
          );
        },
      });
    }
    return pending.promise as Promise<EventResult<Static<A>>>; // the wait task stores an EventResult
  };

  const contextOperations: WorkflowContext = {
    runId: task.id,
    trigger,
    signal: runtime.signal,
    step: <T extends JsonValue>(key: string, fn: (info: StepInfo) => Promise<T> | T, options?: StepOptions) => {
      claim(key, "step");
      const pending = waiter(key);
      stepRunner.start(key, fn, options);
      return pending.promise as Promise<T>; // the step stores a JSON value
    },
    send: async (key, options) => {
      const { via, text, session, files, miniApp, ...stepOptions } = options;
      const stored = miniApp === undefined ? undefined : await storeMiniApp(key, miniApp, session);
      await post(key, via, { text, ...(stored === undefined ? {} : { miniApp: stored }) }, session, undefined, stepOptions);
      if (files !== undefined && files.paths.length > 0) await post(`${key}:files`, via, files, session, undefined, stepOptions);
    },
    ask: async (key, options) => {
      const { via, question, session, timeoutMs } = options;
      const choices = [...options.choices ?? []];
      await post(`${key}:question`, via, { text: question, choices }, session, { kind: "wait", key, choices }, {});
      return contextOperations.waitFor(key, { schema: PersonAnswer, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
    },
    nextMessage: (key, { session, timeoutMs }) => {
      const conversationId = sessions[session];
      if (conversationId === undefined) return fail(`Wait "${key}" names session "${session}", which this run does not have`);
      personWaits.add(key);
      return wait(key, { schema: NextMessage, ...(timeoutMs === undefined ? {} : { timeoutMs }) }, (tx) =>
        listen(tx, conversationId, key, `${task.id}:${key}`));
    },
    checkpoint: (key, options) => {
      claim(key, "checkpoint");
      const pending = waiter(key);
      const environment = options?.environment;
      if (environment !== undefined) {
        // A directory checkpoint is host work committed here, so a crash repeats it and its host can see it at once.
        if (!isEnvironmentReference(environment)) {
          fail(`Checkpoint "${key}" needs an environment reference, not ${JSON.stringify(environment)}`);
        }
        const stored_ = steps[key];
        if (stored_ === undefined || (stored_.status !== "done" && stored_.status !== "failed")) {
          const started = captureOne(key, environment).then(() => undefined, () => undefined);
          inlineCommits.add(started);
          void started.finally(() => inlineCommits.delete(started));
        }
      } else if (steps[key]?.status === "failed") {
        // The key held a directory checkpoint that failed; asked for as a plain one now, it fails the same way (I3).
        const outcome = stepOutcome(key, steps[key]);
        if (outcome !== undefined) outcomes.set(key, outcome);
        touch();
      } else if (steps[key]?.status !== "done") {
        const state: StepState = {
          status: "done",
          attempt: 1,
          value: null,
          finishedAt: runtime.now(),
          checkpoint: true,
        };
        steps[key] = state;
        dirtySteps.add(key);
        touch();
        // The done state and its delivery position are one commit; until it is stored the run cannot park.
        const commit = commitStep(key).then(
          () => {
            const outcome = stepOutcome(key, state);
            if (outcome !== undefined) outcomes.set(key, outcome);
            touch();
          },
          (error: unknown) => {
            stepCommitError = error;
            touch();
          },
        );
        inlineCommits.add(commit);
        void commit.finally(() => inlineCommits.delete(commit));
      }
      const resolved = pending.promise.then(() => undefined);
      resolved.catch(() => {});
      return resolved;
    },
    discardSnapshots: () => {
      if (task.input.runId !== undefined) {
        return Promise.reject(new Error("Only a top-level run can discard its snapshots"));
      }
      // An inline operation under its reserved key: a second call in the same run, also after a replay, does nothing.
      const stored_ = steps[DISCARD_SNAPSHOTS_KEY];
      if (stored_?.status === "done") return Promise.resolve();
      if (opsCount >= MAX_OPERATIONS) {
        return Promise.reject(
          new Error(`Workflow run has more than ${MAX_OPERATIONS} operations; move part of it into a child workflow`),
        );
      }
      opsCount++;
      const commit = commitDiscard().then(
        () => undefined,
        (error: unknown) => {
          stepCommitError = error;
          touch();
          throw error;
        },
      );
      commit.catch(() => {});
      inlineCommits.add(commit);
      void commit.finally(() => inlineCommits.delete(commit));
      return commit;
    },
    agent: <A extends Schema>(key: string, options: AgentOptions<A>) => {
      claim(key, "agent");
      const pending = waiter(key);
      if (ops[key] === undefined) {
        const session = options.session ?? key;
        const sessionTags = options.tags ?? {};
        const tagIssue = tagsProblem(sessionTags);
        if (tagIssue !== undefined) fail(`Tags of session "${session}": ${tagIssue}`);
        const timeoutMs = options.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS;
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
          throw new Error(`Agent step "${key}" has an invalid timeoutMs value: ${String(options.timeoutMs)}`);
        }
        const schemaJson = toJsonValue(options.schema);
        if ("problem" in schemaJson) {
          throw new Error(`The schema of agent step "${key}" is ${jsonProblemText(schemaJson.problem)}`);
        }
        assertSchema(schemaJson.value, `The schema of agent step "${key}"`);
        const { continues } = options;
        if (continues !== undefined && (!Number.isSafeInteger(continues) || continues < 1)) {
          throw new Error(`Agent step "${key}" has an invalid continues value: ${String(continues)}`);
        }
        const agent = options.agent ?? null;
        const filter = checkAgentFilter(key, options.tools, options.mcp);
        const record = filterRecord(filter, agent ?? "default", runHost);
        let origin: SessionEnd | { problem: string } | undefined;
        ensureCreate(key, {
          ...(continues === undefined ? {} : {
            prepare: async () => {
              const source = continues as ConversationId; // sessionEnd answers with a problem when it is none
              origin = await runHost?.sessionEnd(source) ?? { problem: "The host that owns this run is not open" };
            },
          }),
          kind: "agent",
          session,
          agent: agent ?? "default",
          environment: options.environment ?? null,
          ...(record === undefined ? {} : { filter: record }),
          make: (tx) =>
            createAgentTask(tx, {
              executionId,
              listens: options.listens === true,
              ...(options.files === undefined ? {} : { files: options.files }),
              ...(options.miniApp === undefined ? {} : { miniApp: options.miniApp }),
              runId: task.id,
              key,
              session,
              agent,
              environment: options.environment ?? null,
              timeoutMs,
              prompt: options.prompt,
              schema: schemaJson.value,
              ...(filter === undefined ? {} : { filter }),
              tags: sessionTags,
              sessions,
              sessionCreated: (name) => dirtySessions.add(name),
              ...(origin === undefined ? {} : { origin }),
            }),
        });
      }
      return pending.promise as Promise<Static<A>>; // the agent stores a JSON value matching its schema
    },
    child: <CI, CR extends JsonValue>(key: string, workflow: Workflow<CI, CR>, input: CI) => {
      claim(key, "child");
      const pending = waiter(key);
      if (ops[key] === undefined) {
        const checked = boundValue(input, `Input of child "${key}"`);
        if ("message" in checked) throw new Error(checked.message);
        const problem = workflow.checkInput(checked.value);
        if (problem !== undefined) {
          throw new Error(`Input of child "${key}" does not match workflow "${workflow.name}": ${problem}`);
        }
        const registered = runtime.registry.task(workflow.task.definition.name);
        if (registered === undefined || registered.definition !== workflow.task.definition) {
          throw new Error(`Child workflow "${workflow.name}@${workflow.version}" is not registered in this host`);
        }
        // The child starts with its parent's tags at this moment, as start tags on top of its own definition.
        const childTags = mergeTags(workflow.tags, tags);
        const childTagIssue = tagsProblem(childTags);
        if (childTagIssue !== undefined) fail(`Tags of child "${key}": ${childTagIssue}`);
        ensureCreate(key, {
          kind: "child",
          make: async (tx) => {
            const startKey = `${task.input.startKey}/${key}`;
            const createdAt = runtime.now();
            const id = await tx.createTask(
              workflow.task,
              {
                workflow: workflow.name,
                version: workflow.version,
                startKey,
                input: checked.value,
                executionId,
                runId: task.id,
                key,
              },
              { ownership: { kind: "task", taskId: task.id } },
            );
            await tx.doc(
              RunDoc,
              runtime.conversationId,
              String(id),
              initialRunDoc({
                id,
                executionId,
                parentRunId: task.id,
                parentKey: key,
                workflow: workflow.name,
                version: workflow.version,
                startKey,
                trigger: null,
                creationTags: childTags,
                tags: childTags,
                tagCalls: 0,
                createdAt,
              }),
            );
            childEvents.push({
              seq: nextEventSeq(),
              event: { at: createdAt, runId: id, type: "run.started" },
            });
            for (const [tagKey, tagValue] of Object.entries(childTags)) {
              childEvents.push({
                seq: nextEventSeq(),
                event: { at: createdAt, runId: id, type: "tag.set", key: tagKey, value: tagValue },
              });
            }
            return id;
          },
        });
      }
      return pending.promise as Promise<CR>; // the child stores its workflow result
    },
    waitFor: (key, options) => wait(key, options),
    sleep: (key, ms) => {
      claim(key, "sleep");
      const pending = waiter(key);
      if (ops[key] === undefined) {
        if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) {
          throw new Error(`Sleep "${key}" has an invalid duration: ${String(ms)}`);
        }
        const until = runtime.now() + ms;
        ensureCreate(key, {
          kind: "sleep",
          make: (tx) =>
            tx.createTask(
              Timer,
              { until, executionId, runId: task.id, key },
              { ownership: { kind: "task", taskId: task.id } },
            ),
        });
      }
      const result = pending.promise.then(() => undefined);
      result.catch(() => {});
      return result;
    },
    tag: (next) => {
      tagCall++;
      const at = runtime.now();
      for (const [key, value] of Object.entries(next)) {
        const problem = tagProblem(key, value);
        if (problem !== undefined) fail(problem);
        if (tags[key] === undefined && Object.keys(tags).length >= MAX_TAGS) {
          fail(`Tag "${key}" would make more than ${MAX_TAGS} tags on this run`);
        }
        if (tags[key] === value) continue;
        tags[key] = value;
        // Calls already reflected in the stored current tags are replayed into memory but never written again.
        if (tagCall > storedTagCalls) {
          dirtyTags.add(key);
          pendingTagEvents.push({
            seq: nextEventSeq(),
            event: { at, runId: task.id, type: "tag.set", key, value },
          });
        }
        touch();
      }
    },
    note: (key, data) => {
      claim(key, "note");
      if (notes[key] === true) return;
      const json = toJsonValue(data);
      if ("problem" in json) {
        throw new Error(`Note "${key}" data is ${jsonProblemText(json.problem)}`);
      }
      const bytes = jsonBytes(json.value);
      if (bytes === undefined) throw new Error(`Note "${key}" data is not JSON`);
      if (bytes > MAX_NOTE_BYTES) {
        throw new Error(`Note "${key}" data is above ${MAX_NOTE_BYTES} bytes (${bytes} bytes)`);
      }
      notes[key] = true;
      dirtyNotes.add(key);
      pendingNoteEvents.push({
        seq: nextEventSeq(),
        event: { at: runtime.now(), runId: task.id, type: "note", key, data: json.value },
      });
      touch();
    },
  };

  /** Two live agent steps in one session are refused with a clear message. */
  async function sessionConflict(tx: Tx): Promise<string | undefined> {
    const next = new Map<string, string>();
    for (const [key, entry] of creates) {
      if (entry.kind !== "agent" || entry.session === undefined) continue;
      const other = next.get(entry.session);
      if (other !== undefined) {
        return `Agent steps "${other}" and "${key}" share session "${entry.session}"; only one may be live`;
      }
      next.set(entry.session, key);
    }
    for (const [key, op] of Object.entries(ops)) {
      // A reminder turn on the session is not a conflicting workflow step: the workflow step waits for it instead.
      if (isReminderKey(key)) continue;
      if (op.kind !== "agent" || op.session === undefined) continue;
      const newKey = next.get(op.session);
      if (newKey === undefined) continue;
      const record = await tx.task(op.taskId);
      if (record !== undefined && record.state.status !== "terminal") {
        return `Agent steps "${key}" and "${newKey}" share session "${op.session}"; only one may be live`;
      }
    }
    return undefined;
  }

  const remindersOf = async (): Promise<RemindersState> =>
    (await runtime.snapshot(RunReminders, runtime.conversationId, String(task.id), context)) ?? emptyReminders();

  /** Sessions with a live agent operation, reminder turns included: a second turn there must wait. */
  const liveAgentSessions = (remindersOnly: boolean): Set<string> => {
    const found = new Set<string>();
    for (const [key, op] of Object.entries(ops)) {
      if (op.kind !== "agent" || op.session === undefined) continue;
      if (remindersOnly && !isReminderKey(key)) continue;
      if (statuses.get(op.taskId)?.terminal === false) found.add(op.session);
    }
    return found;
  };

  /** Aborts the sleeps of reminders that are no longer pending; a cancelled reminder never wakes its run. */
  const abortSpentReminderWaits = async (): Promise<void> => {
    const current = await remindersOf();
    for (const record of Object.values(current.reminders)) {
      if (record.status === "pending") continue;
      const op = ops[reminderWaitKey(record.id)];
      if (op === undefined || statuses.get(op.taskId)?.terminal !== false) continue;
      await runtime.abortOwned(op.taskId, context);
      statuses.set(op.taskId, { terminal: true });
      live.delete(op.taskId);
    }
  };

  let end: End | undefined;
  let running: Promise<R>;
  try {
    // The workflow gets its own copy, so mutating the input cannot change the task record.
    // The task input is JSON; defineWorkflow narrowed it to the workflow schema.
    running = Promise.resolve(run(contextOperations, structuredClone(task.input.input) as I));
  } catch (error) {
    running = Promise.reject(error);
  }
  const body = running.then(
    // The task input is JSON, and defineWorkflow types it with the input schema.
    (result) => {
      end = { kind: "done", result };
      touch();
    },
    (error: unknown) => {
      end = { kind: "failed", error };
      touch();
    },
  );
  void body;

  let lastActivity = -1;
  for (;;) {
    await drain();
    if (runtime.signal.aborted) {
      await stopAll();
      throw abortReason(runtime.signal);
    }
    if (fatal !== undefined) break;
    if (stepCommitError !== undefined) {
      // A step commit failed while the loop was elsewhere; the result it carried is not stored.
      await stopAll();
      throw stepCommitError;
    }
    const ended = end as End | undefined; // assigned from the run promise's callbacks
    if (ended !== undefined) break;
    // Inline steps and checkpoints are host work: let them finish before the next stored result is delivered.
    const racing = stepRunner.race() ?? inlineRace();
    if (racing !== undefined) {
      try {
        await Promise.race([body, racing]);
      } catch (error) {
        // A step can be refused for the run's operation budget; that is a clean fatal failure.
        if (fatal !== undefined) continue;
        await stopAll();
        throw stepCommitError ?? error;
      }
      continue;
    }
    const next = nextOutcome(order, delivered, new Set(waiters.keys()), outcomes);
    if (next !== undefined) {
      // A delivered result lets the workflow start its next step, so a paused run stops before it.
      if (await isPaused()) return parkPaused();
      deliver(next);
      continue;
    }
    if (activity !== lastActivity) {
      lastActivity = activity;
      continue;
    }
    break;
  }

  if (runtime.signal.aborted) {
    await stopAll();
    throw abortReason(runtime.signal);
  }
  const ended = end as End | undefined; // assigned from the run promise's callbacks
  const fatalMessage = fatal;

  if (fatalMessage !== undefined) {
    await stopAll();
    await commitTerminal("failed", { status: "failed", error: { message: fatalMessage } }, fatalMessage);
    return;
  }
  if (ended?.kind === "done") {
    await stopAll();
    const result = toJsonValue(ended.result);
    if ("problem" in result) {
      const message = `Workflow result is ${jsonProblemText(result.problem)}`;
      await commitTerminal("failed", { status: "failed", error: { message } }, message);
      return;
    }
    const owned = await runtime.ownedTasks(context);
    // Pending reminders and live reminder turns keep the run alive even after its workflow returned; the finish
    // phase stores the result, aborts every other leftover task, and waits for the reminders.
    const reminderState = await remindersOf();
    const hasPending = Object.values(reminderState.reminders).some((record) => record.status === "pending");
    const hasLiveReminder = [...live].some((id) => {
      const key = Object.keys(ops).find((candidate) => ops[candidate]?.taskId === id);
      return key !== undefined && isReminderKey(key);
    });
    if (owned.length > 0 || hasPending || hasLiveReminder) {
      // The run has leftover work: store the result, never run the workflow again, and let finish handle it.
      let written: WrittenChanges | undefined;
      await serialize(() =>
        runtime.commit(async (tx) => {
          written = await writeRunChanges(tx, { status: "running", endedAt: null, error: null });
          await appendInOrder(tx, eventsForWritten(written));
          return {
            status: "running",
            checkpoint: { phase: "finish", progress: progress + 1, result: result.value },
          };
        }, context),
      );
      if (written !== undefined) {
        markWritten(written);
        committed();
      }
      return;
    }
    await commitTerminal("completed", { status: "completed", result: result.value }, null);
    return;
  }
  if (ended?.kind === "failed") {
    await stopAll();
    const message = errorText(ended.error);
    await commitTerminal("failed", { status: "failed", error: { message } }, message);
    return;
  }

  // A reminder is a durable sleep of the run: one timer per pending reminder, under its reserved key.
  await abortSpentReminderWaits();
  const reminderState = await remindersOf();
  try {
    for (const record of Object.values(reminderState.reminders)) {
      if (record.status !== "pending") continue;
      // false: not counted elsewhere, so the timer itself takes one place in the operation budget.
      timer(reminderWaitKey(record.id), record.dueAt, false);
    }
  } catch (error) {
    // fail() from the operation budget: commit the failure and its reminder cancellations instead of faulting.
    if (fatal === undefined || runtime.signal.aborted) throw error;
    const message = fatal;
    await stopAll();
    await commitTerminal("failed", { status: "failed", error: { message } }, message);
    return;
  }

  if (creates.size === 0 && live.size === 0) {
    const message =
      "The workflow waits for a promise that is not a workflow operation; call ctx.agent, ctx.step, ctx.checkpoint, " +
      "ctx.child, ctx.waitFor or ctx.sleep";
    await stopAll();
    await commitTerminal("failed", { status: "failed", error: { message } }, message);
    return;
  }

  await stopAll();
  // What a new operation needs to read first: a commit cannot scan after its first write.
  for (const [key, entry] of creates) if (ops[key] === undefined) await entry.prepare?.();
  let parked = false;
  let rests = false;
  let conflictEnded = false;
  let written: WrittenChanges | undefined;
  try {
    await serialize(() =>
      runtime.commit(async (tx) => {
        const conflict = await sessionConflict(tx);
        if (conflict !== undefined) {
          const at = runtime.now();
          written = await writeRunChanges(tx, { status: "failed", endedAt: at, error: conflict });
          const events = eventsForWritten(written);
          for (const event of await failedEvents(tx, task, runtime.conversationId, at, conflict)) {
            events.push({ seq: nextEventSeq(), event });
          }
          await appendInOrder(tx, events);
          conflictEnded = true;
          return { status: "terminal", outcome: { status: "failed", error: { message: conflict } } };
        }
        const on = new Set<TaskId>(live);
        const now = runtime.now();
        const liveReminderSessions = liveAgentSessions(true);
        // Only live turns block a due reminder. A workflow step requested in this same commit gives way to it below,
        // so a reminder that became due while the previous step ran starts first.
        const busy = liveAgentSessions(false);
        // Fire each due reminder whose sleep ended, as long as no other turn uses its session.
        const reminders = await tx.doc(RunReminders, runtime.conversationId, String(task.id), emptyReminders());
        // A reminder cancelled since the pre-pass still has a live sleep: rerun at once, so the next pass aborts it.
        const staleWait = Object.values(reminders.reminders).some((record) => {
          if (record.status === "pending") return false;
          const wait = ops[reminderWaitKey(record.id)];
          return wait !== undefined && live.has(wait.taskId);
        });
        if (staleWait) return { status: "running", checkpoint: runningCheckpoint() };
        // The pre-pass read before a tool could still be committing: every pending reminder has its sleep here too.
        for (const record of Object.values(reminders.reminders)) {
          if (record.status !== "pending") continue;
          const waitKey = reminderWaitKey(record.id);
          if (ops[waitKey] === undefined && !creates.has(waitKey)) timer(waitKey, record.dueAt, false);
        }
        const firedEvents: SequencedEvent[] = [];
        const dueRecords = Object.values(reminders.reminders).filter(
          (record) => record.status === "pending" && record.dueAt <= now,
        );
        // A reminder already due has the session before a step requested in this commit: its turn starts first.
        const dueSessions = new Set(dueRecords.map((record) => record.session));
        const due = dueRecords.sort((left, right) => left.dueAt - right.dueAt || left.id.localeCompare(right.id));
        for (const record of due) {
          const wait = ops[reminderWaitKey(record.id)];
          if (wait === undefined || statuses.get(wait.taskId)?.terminal !== true) continue;
          if (busy.has(record.session)) continue;
          const conversationId =
            sessions[record.session] ??
            fail(`Reminder ${record.id} names session "${record.session}", which has no conversation`);
          const sessionDoc = await tx.doc(SessionDoc, conversationId);
          const agent = sessionDoc.agent ?? "default";
          const turnKey = reminderTurnKey(record.id);
          // A reminder turn uses the tools of the step that set it, so it never widens the session's set.
          const setting = ops[record.setBy]?.filter;
          const filter =
            setting === undefined
              ? undefined
              : {
                  ...(setting.tools === undefined ? {} : { tools: setting.tools }),
                  ...(setting.mcp === undefined ? {} : { mcp: setting.mcp }),
                };
          ensureCreate(turnKey, {
            kind: "agent",
            session: record.session,
            agent,
            ...(setting === undefined ? {} : { filter: setting }),
            make: (tx) =>
              createAgentTask(tx, {
                executionId,
                runId: task.id,
                key: turnKey,
                session: record.session,
                agent,
                environment: null,
                timeoutMs: DEFAULT_AGENT_TIMEOUT_MS,
                prompt: reminderPrompt(record, now),
                schema: reminderSchema,
                ...(filter === undefined ? {} : { filter }),
                tags: sessionDoc.tags,
                sessions,
                sessionCreated: (name) => dirtySessions.add(name),
              }),
          }, true);
          record.status = "fired";
          record.turn = turnKey;
          busy.add(record.session);
          firedEvents.push({
            seq: nextEventSeq(),
            event: { at: now, runId: task.id, type: "reminder.fired", key: record.id, turn: turnKey },
          });
        }
        for (const [key, entry] of creates) {
          if (ops[key] !== undefined) continue;
          if (
            !isReminderKey(key) &&
            entry.kind === "agent" &&
            entry.session !== undefined &&
            (liveReminderSessions.has(entry.session) || dueSessions.has(entry.session))
          ) {
            // One live turn per session: this workflow step is created after the reminder turn ends.
            for (const [opKey, op] of Object.entries(ops)) {
              if (isReminderKey(opKey) && op.session === entry.session && statuses.get(op.taskId)?.terminal === false) {
                on.add(op.taskId);
              }
            }
            continue;
          }
          on.add(await createOperation(tx, key, entry));
        }
        written = await writeRunChanges(tx, {
          status: "waiting",
          endedAt: null,
          error: null,
          count: storedOpsCount(),
        });
        await appendInOrder(tx, [...childEvents, ...eventsForWritten(written), ...firedEvents]);
        parked = true;
        rests = on.size === 1 && [...personWaits].some((key) => ops[key] !== undefined && on.has(ops[key].taskId));
        return { status: "waiting", checkpoint: runningCheckpoint(), on: [...on], policy: "any" };
      }, context),
    );
  } catch (error) {
    // fail() inside the parking commit: commit the failure and its reminder cancellations instead of faulting.
    if (fatal === undefined || runtime.signal.aborted) throw error;
    const message = fatal;
    await stopAll();
    await commitTerminal("failed", { status: "failed", error: { message } }, message);
    return;
  }
  if (written !== undefined) {
    markWritten(written);
    if (parked) committed();
    // A child that rests says nothing about the rest of its execution.
    if (parked && rests && task.input.runId === undefined) runHost?.executionRests?.(executionId);
    if (conflictEnded) notifyEnded();
  }
  if (parked) reportRefusedEvents();

  function reportRefusedEvents(): void {
    for (const refused of refusedEvents) {
      runtime.report(
        new Error(`Event for wait "${refused.key}" on run ${task.id} was refused: ${refused.reason}`),
      );
    }
  }

  function deliver(outcome: OutcomeInfo): void {
    const pending = waiters.get(outcome.key);
    if (pending === undefined) return;
    delivered.add(outcome.key);
    if (!orderSet.has(outcome.key)) {
      order.push(outcome.key);
      orderSet.add(outcome.key);
    }
    if (outcome.outcome.status === "completed") {
      // The workflow gets its own copy: mutating a result must not change a stored step or Durable's task record.
      pending.resolve(structuredClone(outcome.outcome.result));
    } else {
      pending.reject(new StepFailed(outcome.key, structuredClone(outcome.outcome)));
    }
    activity++;
  }
}

/** Finishes a run whose workflow returned: stores its result, aborts its other work, and waits out its reminders. */
async function finish(
  task: RunningTask<RunTaskInput, Extract<WorkflowState, { phase: "finish" }>, JsonValue>,
  runtime: TaskRuntime<RunTaskInput, WorkflowState, JsonValue, object>,
  context: Context,
): Promise<void> {
  const conversationId = runtime.conversationId;
  const runKey = String(task.id);
  const result = task.state.checkpoint.result;
  const seed = initialRunDoc({
    id: task.id,
    executionId: task.input.executionId ?? task.id,
    parentRunId: task.input.runId ?? null,
    parentKey: task.input.key ?? null,
    workflow: task.input.workflow,
    version: task.input.version,
    startKey: task.input.startKey,
    trigger: null,
    creationTags: {},
    tags: {},
    tagCalls: 0,
    createdAt: runtime.now(),
  });
  const runDoc = await runtime.snapshot(RunDoc, conversationId, runKey, context) ?? seed;
  const reminderTaskIds = new Set<TaskId>();
  for (const [key, op] of Object.entries(runDoc.ops)) {
    if (isReminderKey(key)) reminderTaskIds.add(op.taskId);
  }
  // D12: every other leftover task is cancelled now, not waited for. Reminder waits and turns stay.
  for (const owned of await runtime.ownedTasks(context)) {
    if (!reminderTaskIds.has(owned.id)) await runtime.abortOwned(owned.id, context);
  }
  // The live tasks are read before the record: a turn that ends between the two reads may have set a reminder, and
  // seeing it live first keeps the run from completing over that reminder.
  const liveIds = new Set<TaskId>((await runtime.ownedTasks(context)).map((record) => record.id));
  // A cancelled or already fired reminder's sleep is aborted too, so it cannot wake the run again.
  const reminderState = await runtime.snapshot(RunReminders, conversationId, runKey, context) ?? emptyReminders();
  for (const record of Object.values(reminderState.reminders)) {
    if (record.status === "pending") continue;
    const wait = runDoc.ops[reminderWaitKey(record.id)];
    if (wait === undefined || !liveIds.has(wait.taskId)) continue;
    await runtime.abortOwned(wait.taskId, context);
    liveIds.delete(wait.taskId);
  }
  const pending = Object.values(reminderState.reminders).some((record) => record.status === "pending");
  const liveRemainder = [...liveIds].some((id) => reminderTaskIds.has(id));
  if (!pending && !liveRemainder) {
    await completeRun(task, runtime, context, seed, result);
    return;
  }

  const reminderSchemaJson = toJsonValue(ReminderAnswer);
  if ("problem" in reminderSchemaJson) {
    throw new Error(`The reminder answer schema is ${jsonProblemText(reminderSchemaJson.problem)}`);
  }
  const reminderSchema = reminderSchemaJson.value;
  const runTaskId = task.input.executionId ?? task.id;
  // Resolve the host before the terminal commit; a task runtime may refuse reads after it.
  const limits = task.input.runId === undefined
    ? await runtime.snapshot(HostLimits, context).catch(() => undefined)
    : undefined;
  const runHost = limits === undefined ? undefined : agentHost(limits.hostId);
  let failure: string | undefined;
  await runtime.commit(async (tx) => {
    const currentRun = await tx.doc(RunDoc, conversationId, runKey, seed);
    const reminders = await tx.doc(RunReminders, conversationId, runKey, emptyReminders());
    const now = runtime.now();
    // Every table read comes before the first task creation of this commit.
    const endedWaits = new Map<string, boolean>();
    for (const [key, op] of Object.entries(currentRun.ops)) {
      if (!isReminderKey(key) || !key.endsWith(":wait")) continue;
      const record = await tx.task(op.taskId);
      endedWaits.set(key, record === undefined || record.state.status === "terminal");
    }
    const busy = new Set<string>();
    for (const [key, op] of Object.entries(currentRun.ops)) {
      if (!isReminderKey(key) || op.kind !== "agent" || op.session === undefined) continue;
      if (liveIds.has(op.taskId)) busy.add(op.session);
    }
    const events: WorkflowEvent[] = [];
    const on = new Set<TaskId>();
    for (const id of liveIds) {
      if (reminderTaskIds.has(id)) on.add(id);
    }
    // A reminder cancelled since the pre-pass still has a live sleep: rerun at once, so the next pass aborts it.
    const staleWait = Object.values(reminders.reminders).some((record) => {
      if (record.status === "pending") return false;
      const wait = currentRun.ops[reminderWaitKey(record.id)];
      return wait !== undefined && liveIds.has(wait.taskId);
    });
    if (staleWait) {
      return {
        status: "running",
        checkpoint: { phase: "finish", progress: task.state.checkpoint.progress + 1, result },
      };
    }
    // The one failure of this commit: the run document, its reminder cancellations and run.ended together.
    const failBudget = async (): Promise<NextTaskState<WorkflowState, JsonValue>> => {
      const message = `Workflow run has more than ${MAX_OPERATIONS} operations; move part of it into a child workflow`;
      currentRun.status = "failed";
      currentRun.endedAt = now;
      currentRun.error = message;
      await appendEvents(tx, conversationId, [
        ...events,
        ...(await failedEvents(tx, task, conversationId, now, message)),
      ]);
      failure = message;
      return { status: "terminal", outcome: { status: "failed", error: { message } } };
    };
    const due = Object.values(reminders.reminders)
      .filter((record) => record.status === "pending")
      .sort((left, right) => left.dueAt - right.dueAt || left.id.localeCompare(right.id));
    for (const record of due) {
      const waitKey = reminderWaitKey(record.id);
      let wait = currentRun.ops[waitKey];
      if (wait === undefined) {
        if (currentRun.opsCount >= MAX_OPERATIONS) return failBudget();
        const id = await tx.createTask(
          Timer,
          { until: record.dueAt, executionId: runTaskId, runId: task.id, key: waitKey },
          { ownership: { kind: "task", taskId: task.id } },
        );
        wait = { kind: "timer", taskId: id };
        currentRun.ops[waitKey] = wait;
        currentRun.opsCount++;
        on.add(id);
        events.push({
          at: now,
          runId: task.id,
          type: "op.created",
          key: waitKey,
          kind: "timer",
          session: null,
          agent: null,
        });
      } else if (liveIds.has(wait.taskId)) {
        on.add(wait.taskId);
      }
      if (record.dueAt > now || endedWaits.get(waitKey) !== true) continue;
      if (busy.has(record.session)) continue;
      const sessionConversation = currentRun.sessions[record.session];
      if (sessionConversation === undefined) {
        throw new Error(`Reminder ${record.id} names session "${record.session}", which has no conversation`);
      }
      const sessionDoc = await tx.doc(SessionDoc, sessionConversation);
      const agent = sessionDoc.agent ?? "default";
      if (currentRun.opsCount >= MAX_OPERATIONS) return failBudget();
      const turnKey = reminderTurnKey(record.id);
      // As in the running phase: a reminder turn uses the tools of the step that set it (MT1 rule 8).
      const setting = currentRun.ops[record.setBy]?.filter;
      const filter =
        setting === undefined
          ? undefined
          : {
              ...(setting.tools === undefined ? {} : { tools: setting.tools }),
              ...(setting.mcp === undefined ? {} : { mcp: setting.mcp }),
            };
      const id = await createAgentTask(tx, {
        executionId: runTaskId,
        runId: task.id,
        key: turnKey,
        session: record.session,
        agent,
        environment: null,
        timeoutMs: DEFAULT_AGENT_TIMEOUT_MS,
        prompt: reminderPrompt(record, now),
        schema: reminderSchema,
        ...(filter === undefined ? {} : { filter }),
        tags: sessionDoc.tags,
        sessions: currentRun.sessions,
        sessionCreated: () => {},
      });
      currentRun.ops[turnKey] = {
        kind: "agent",
        taskId: id,
        session: record.session,
        agent,
        ...(setting === undefined ? {} : { filter: setting }),
      };
      currentRun.opsCount++;
      on.add(id);
      record.status = "fired";
      record.turn = turnKey;
      busy.add(record.session);
      events.push({
        at: now,
        runId: task.id,
        type: "op.created",
        key: turnKey,
        kind: "agent",
        session: record.session,
        agent,
      });
      events.push({ at: now, runId: task.id, type: "reminder.fired", key: record.id, turn: turnKey });
    }
    await appendEvents(tx, conversationId, events);
    return {
      status: "waiting",
      checkpoint: { phase: "finish", progress: task.state.checkpoint.progress + 1, result },
      on: [...on],
      policy: "any",
    };
  }, context);
  if (failure !== undefined) notifyExecutionEnded(task, runHost);
}

/** The terminal commit of a returned run: its run document and run.ended, in one commit. */
async function completeRun(
  task: RunningTask<RunTaskInput, Extract<WorkflowState, { phase: "finish" }>, JsonValue>,
  runtime: TaskRuntime<RunTaskInput, WorkflowState, JsonValue, object>,
  context: Context,
  seed: RunDocState,
  result: JsonValue,
): Promise<boolean> {
  const endedAt = runtime.now();
  // Resolve the host before the terminal commit; a task runtime may refuse reads after it.
  const limits = task.input.runId === undefined
    ? await runtime.snapshot(HostLimits, context).catch(() => undefined)
    : undefined;
  const runHost = limits === undefined ? undefined : agentHost(limits.hostId);
  let completed = false;
  await runtime.commit(async (tx) => {
    // The last check: a reminder set by a turn that ended just before this commit must not be left on a completed run.
    const reminders = await tx.doc(RunReminders, runtime.conversationId, String(task.id), emptyReminders());
    if (Object.values(reminders.reminders).some((record) => record.status === "pending")) {
      return {
        status: "running",
        checkpoint: { phase: "finish", progress: task.state.checkpoint.progress + 1, result },
      };
    }
    const doc = await tx.doc(RunDoc, runtime.conversationId, String(task.id), seed);
    doc.status = "completed";
    doc.endedAt = endedAt;
    doc.error = null;
    await appendEvents(tx, runtime.conversationId, terminalEvents(task, endedAt, "completed", null));
    completed = true;
    return { status: "terminal", outcome: { status: "completed", result } };
  }, context);
  if (completed) notifyExecutionEnded(task, runHost);
  return completed;
}

/** The step's filters, each entry checked; a malformed entry refuses the step and names itself. */
function checkAgentFilter(
  key: string,
  tools: readonly string[] | undefined,
  mcp: readonly string[] | undefined,
): AgentToolFilter | undefined {
  const checked: AgentToolFilter = {};
  for (const kind of ["tools", "mcp"] as const) {
    const entries = kind === "tools" ? tools : mcp;
    if (entries === undefined) continue;
    if (!Array.isArray(entries)) throw new Error(`The ${kind} filter of agent step "${key}" must be a list of patterns`);
    for (const entry of entries) {
      const problem = filterEntryProblem(kind, entry);
      if (problem !== undefined) throw new Error(`The ${kind} filter of agent step "${key}": ${problem}`);
    }
    checked[kind] = [...entries];
  }
  return checked.tools === undefined && checked.mcp === undefined ? undefined : checked;
}

/**
 * What the step's filter matched, for its operation record. Matching is against the tools the agent's definition
 * gives it, so the record does not depend on whether a session has an environment yet.
 */
function filterRecord(
  filter: AgentToolFilter | undefined,
  agent: string,
  host: AgentHost | undefined,
): ToolFilterRecord | undefined {
  if (filter === undefined) return undefined;
  const record: ToolFilterRecord = {
    ...(filter.tools === undefined ? {} : { tools: [...filter.tools] }),
    ...(filter.mcp === undefined ? {} : { mcp: [...filter.mcp] }),
    unmatched: [],
  };
  const definition = host?.definitions.get(agent);
  if (definition === undefined) return record;
  const unmatched: string[] = [];
  if (filter.tools !== undefined) {
    const names = [
      ...definition.tools.map((tool) => tool.name),
      "finish",
      "give_up",
      ...(definition.reminders ? REMINDER_TOOLS.map((tool) => tool.name) : []),
      ...(definition.subagents === undefined ? [] : [SUBAGENT_TOOL]),
      ...definition.environmentTools,
    ];
    unmatched.push(...narrowNames(names, filter.tools).unmatched);
  }
  if (filter.mcp !== undefined) {
    unmatched.push(...narrowMcpTools(host?.mcp?.entriesFor(definition) ?? [], filter.mcp).unmatched);
  }
  record.unmatched = unmatched;
  return record;
}

function createAgentTask(
  tx: Tx,
  options: {
    executionId: number;
    runId: TaskId;
    key: string;
    session: string;
    agent: string | null;
    environment: JsonValue;
    timeoutMs: number;
    prompt: string;
    schema: JsonValue;
    filter?: AgentToolFilter;
    tags: Record<string, string>;
    sessions: Record<string, ConversationId>;
    sessionCreated: (name: string) => void;
    /** Whether the run waits for a person's next message after this step; a reminder's turn leaves that as it is. */
    listens?: boolean;
    /** The field of the answer that lists files to send. */
    files?: string;
    /** The field of the answer that names a mini app. */
    miniApp?: string;
    /** The end of the session this step continues, or why it cannot. */
    origin?: SessionEnd | { problem: string };
  },
): Promise<TaskId> {
  return (async () => {
    const { origin } = options;
    let conversationId = options.sessions[options.session];
    let problem: string | undefined;
    if (conversationId === undefined) {
      const agent = options.agent ?? "default";
      const facts: SessionFacts = {
        executionId: options.executionId,
        runId: options.runId,
        session: options.session,
        agent,
        tags: options.tags,
        environment: options.environment,
      };
      if (origin !== undefined) {
        problem = "problem" in origin ? origin.problem : continueProblem(origin, agent, options.environment);
      }
      conversationId = origin === undefined || "problem" in origin || problem !== undefined
        ? await createSession(tx, options.runId, facts)
        : await forkSession(tx, options.runId, origin, facts);
      options.sessions[options.session] = conversationId;
      options.sessionCreated(options.session);
    }
    const session = await tx.doc(SessionDoc, conversationId);
    session.promptAhead = true;
    if (options.listens === true) session.listens = { key: null };
    else if (options.listens === false) delete session.listens;
    const input: AgentInput = {
      conversationId,
      prompt: options.prompt,
      schema: options.schema,
      executionId: options.executionId,
      runId: options.runId,
      key: options.key,
      session: options.session,
      agent: options.agent,
      environment: options.environment,
      ...(options.filter === undefined ? {} : { filter: options.filter }),
      ...(options.files === undefined ? {} : { files: options.files }),
      ...(options.miniApp === undefined ? {} : { miniApp: options.miniApp }),
      timeoutMs: options.timeoutMs,
      ...(problem === undefined ? {} : { problem }),
    };
    return tx.createTask(AgentStep, input, { ownership: { kind: "task", taskId: options.runId } });
  })();
}

/** Steps loaded from the run document are plain objects; copy them so this execution changes its own state. */
function cloneSteps(steps: Record<string, StepState>): Record<string, StepState> {
  const copy: Record<string, StepState> = {};
  for (const [key, value] of Object.entries(steps)) copy[key] = { ...value };
  return copy;
}

/** Whether an inline state is a step or a checkpoint; a checkpoint keeps its marker in every state. */
function inlineKind(state: StepState): "step" | "checkpoint" {
  return state.checkpoint === true ? "checkpoint" : "step";
}

function stepOutcome(key: string, state: StepState): OutcomeInfo | undefined {
  if (state.status === "done") {
    return {
      key,
      endedAt: state.finishedAt,
      taskId: undefined,
      outcome: { status: "completed", result: state.value },
    };
  }
  if (state.status === "failed") {
    return {
      key,
      endedAt: state.finishedAt,
      taskId: undefined,
      outcome: { status: "failed", error: { message: state.message } },
    };
  }
  return undefined;
}


function deferred(): Waiter {
  const holder: { resolve?: (value: JsonValue) => void; reject?: (error: Error) => void } = {};
  const promise = new Promise<JsonValue>((resolve, reject) => {
    holder.resolve = resolve;
    holder.reject = reject;
  });
  // A workflow may never await this operation; attach a handler so a stored failure cannot crash the process.
  promise.catch(() => {});
  return {
    promise,
    resolve: (value) => holder.resolve?.(value),
    reject: (error) => holder.reject?.(error),
  };
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason === undefined ? new Error("The workflow invocation was aborted") : signal.reason;
}

function drain(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}


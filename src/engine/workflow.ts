// defineWorkflow: the Durable run task that executes plain async workflow code from the top on every wake.
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineTask,
  type ConversationId,
  type RunningTask,
  type TaskId,
  type TaskOutcome,
  type TaskRuntime,
  type Tx,
} from "@earendil-works/pi-durable";
import { compile, type Schema, type Static, unknown } from "@earendil-works/pi-schema";
import { AgentStep, DEFAULT_AGENT_TIMEOUT_MS, type AgentInput } from "./agent-step.ts";
import { agentHost } from "./agents.ts";
import { boundValue, errorText, jsonBytes, jsonProblemText, MAX_OPERATIONS, toJsonValue } from "./bounds.ts";
import type {
  AgentOptions,
  EventResult,
  StepInfo,
  StepOptions,
  WaitOptions,
  Workflow,
  WorkflowContext,
} from "./context.ts";
import { StepFailed } from "./context.ts";
import { appendEvents, clipError, opEndedEvent, type WorkflowEvent } from "./events.ts";
import { nextOutcome } from "./order.ts";
import { initialRunDoc, RunDoc, type RunDocState } from "./run-doc.ts";
import { assertSchema, formatValidationErrors } from "./schema.ts";
import { SessionDoc } from "./session-doc.ts";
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
import { createWaitTask, Timer } from "./waits.ts";
import { openWorkspace } from "./workspace.ts";

/** The largest note data value the event log accepts. */
const MAX_NOTE_BYTES = 64 * 1024;

/** A task creation requested by the current execution, done in the commit that parks the run. */
type CreateEntry = {
  kind: OpKind;
  make: (tx: Tx) => Promise<TaskId>;
  session?: string;
  agent?: string;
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


/** Defines a workflow from a name, a version, an input schema and plain async code. */
export function defineWorkflow<S extends Schema, R extends JsonValue>(definition: {
  name: string;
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
        const events: WorkflowEvent[] = [
          { at: endedAt, runId: task.id, type: "run.cancel-requested" },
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
  const seed: RunDocState = { ...stored };
  const ops: Record<string, OpRecord> = { ...stored.ops };
  const order: string[] = [...stored.order];
  const orderSet = new Set(order);
  const sessions = { ...stored.sessions };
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
    for (const { key, state } of stepWrites) doc.steps[key] = state;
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

  const claim = (key: string, kind: OpKind | "step" | "note"): void => {
    if (typeof key !== "string" || key === "") fail("An operation key must be a non-empty string");
    if (used.has(key)) fail(`Operation key "${key}" is used twice in one workflow execution`);
    used.add(key);
    const op = ops[key];
    const step = steps[key];
    const noted = notes[key] === true;
    if (kind === "note") {
      if (op !== undefined) fail(`Operation key "${key}" is already used by a ${op.kind} operation`);
      if (step !== undefined) fail(`Operation key "${key}" is already used by a step`);
      // The note key is in the run document, so a replay finds it already written.
      if (noted) return;
      if (opsCount >= MAX_OPERATIONS) {
        fail(`Workflow run has more than ${MAX_OPERATIONS} operations; move part of it into a child workflow`);
      }
      opsCount++;
      return;
    }
    if (noted) fail(`Operation key "${key}" is already used by a note`);
    if (op !== undefined && kind === "step") {
      fail(`Operation key "${key}" is already used by a ${op.kind} operation`);
    }
    if (op !== undefined && kind !== "step" && op.kind !== kind) {
      fail(`Operation key "${key}" is already used by a ${op.kind} operation`);
    }
    if (step !== undefined && kind !== "step") {
      fail(`Operation key "${key}" is already used by a step`);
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
        // A claimed but not yet created operation is not in the run document; leave it out of the stored count too,
        // so a restart that claims it again does not count it twice. Timer counts stay: their retry state records them.
        let pending = 0;
        for (const entry of creates.values()) {
          if (entry.kind !== "timer") pending++;
        }
        const storedCount = opsCount - pending;
        written = await writeRunChanges(tx, {
          status: "running",
          endedAt: null,
          error: null,
          count: storedCount,
        });
        await appendInOrder(tx, eventsForWritten(written));
        return { status: "running", checkpoint: runningCheckpoint() };
      }, context);
      if (written !== undefined) {
        markWritten(written);
        committed();
      }
    });
  };

  const stepRunner = new StepRunner({
    signal: runtime.signal,
    steps,
    outcomes,
    now: () => runtime.now(),
    timer,
    commitStep,
    touch,
    workspace: (reference, signal) => {
      if (runHost === undefined) throw new Error("The host that owns this run is not open");
      return openWorkspace(runHost.environments, reference, {
        databaseId,
        executionId,
        conversationId: runtime.conversationId,
      }, signal);
    },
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

  const contextOperations: WorkflowContext = {
    runId: task.id,
    signal: runtime.signal,
    step: <T extends JsonValue>(key: string, fn: (info: StepInfo) => Promise<T> | T, options?: StepOptions) => {
      claim(key, "step");
      const pending = waiter(key);
      stepRunner.start(key, fn, options);
      return pending.promise as Promise<T>; // the step stores a JSON value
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
        const agent = options.agent ?? null;
        ensureCreate(key, {
          kind: "agent",
          session,
          agent: agent ?? "default",
          make: (tx) =>
            createAgentTask(tx, {
              executionId,
              runId: task.id,
              key,
              session,
              agent,
              environment: options.environment ?? null,
              timeoutMs,
              prompt: options.prompt,
              schema: schemaJson.value,
              tags: sessionTags,
              sessions,
              sessionCreated: (name) => dirtySessions.add(name),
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
    waitFor: <A extends Schema = Schema<JsonValue>>(key: string, options?: WaitOptions<A>) => {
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
          make: (tx) =>
            createWaitTask(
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
            ),
        });
      }
      return pending.promise as Promise<EventResult<Static<A>>>; // the wait task stores an EventResult
    },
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
      await stepRunner.stop();
      throw abortReason(runtime.signal);
    }
    if (fatal !== undefined) break;
    if (stepCommitError !== undefined) {
      // A step commit failed while the loop was elsewhere; the result it carried is not stored.
      await stepRunner.stop();
      throw stepCommitError;
    }
    const ended = end as End | undefined; // assigned from the run promise's callbacks
    if (ended !== undefined) break;
    // Inline steps are host code: let them finish before the next stored result is delivered.
    const racing = stepRunner.race();
    if (racing !== undefined) {
      try {
        await Promise.race([body, racing]);
      } catch (error) {
        // A step can be refused for the run's operation budget; that is a clean fatal failure.
        if (fatal !== undefined) continue;
        await stepRunner.stop();
        throw stepCommitError ?? error;
      }
      continue;
    }
    const next = nextOutcome(order, delivered, new Set(waiters.keys()), outcomes);
    if (next !== undefined) {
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
    await stepRunner.stop();
    throw abortReason(runtime.signal);
  }
  const ended = end as End | undefined; // assigned from the run promise's callbacks
  const fatalMessage = fatal;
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
        for (const event of terminalEvents(task, at, status, error)) {
          events.push({ seq: nextEventSeq(), event });
        }
        await appendInOrder(tx, events);
        return { status: "terminal", outcome };
      }, context),
    );
    if (written !== undefined) markWritten(written);
    notifyEnded();
  };

  if (fatalMessage !== undefined) {
    await stepRunner.stop();
    await commitTerminal("failed", { status: "failed", error: { message: fatalMessage } }, fatalMessage);
    return;
  }
  if (ended?.kind === "done") {
    await stepRunner.stop();
    const result = toJsonValue(ended.result);
    if ("problem" in result) {
      const message = `Workflow result is ${jsonProblemText(result.problem)}`;
      await commitTerminal("failed", { status: "failed", error: { message } }, message);
      return;
    }
    const owned = await runtime.ownedTasks(context);
    if (owned.length > 0) {
      // The run has leftover work: store the result, never run the workflow again, and let finish abort it.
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
    await stepRunner.stop();
    const message = errorText(ended.error);
    await commitTerminal("failed", { status: "failed", error: { message } }, message);
    return;
  }

  if (creates.size === 0 && live.size === 0) {
    throw new Error(
      "The workflow waits for a promise that is not a workflow operation; call ctx.agent, ctx.step, ctx.child, ctx.waitFor or ctx.sleep",
    );
  }

  await stepRunner.stop();
  let parked = false;
  let conflictEnded = false;
  let written: WrittenChanges | undefined;
  await serialize(() =>
    runtime.commit(async (tx) => {
      const conflict = await sessionConflict(tx);
      if (conflict !== undefined) {
        const at = runtime.now();
        written = await writeRunChanges(tx, { status: "failed", endedAt: at, error: conflict });
        const events = eventsForWritten(written);
        for (const event of terminalEvents(task, at, "failed", conflict)) {
          events.push({ seq: nextEventSeq(), event });
        }
        await appendInOrder(tx, events);
        conflictEnded = true;
        return { status: "terminal", outcome: { status: "failed", error: { message: conflict } } };
      }
      const on = new Set<TaskId>(live);
      for (const [key, entry] of creates) {
        if (ops[key] !== undefined) continue;
        const id = await entry.make(tx);
        ops[key] = {
          kind: entry.kind,
          taskId: id,
          ...(entry.session === undefined ? {} : { session: entry.session }),
          ...(entry.agent === undefined ? {} : { agent: entry.agent }),
        };
        dirtyOps.add(key);
        on.add(id);
      }
      written = await writeRunChanges(tx, { status: "waiting", endedAt: null, error: null });
      await appendInOrder(tx, [...childEvents, ...eventsForWritten(written)]);
      parked = true;
      return { status: "waiting", checkpoint: runningCheckpoint(), on: [...on], policy: "any" };
    }, context),
  );
  if (written !== undefined) {
    markWritten(written);
    if (parked) committed();
    if (conflictEnded) notifyEnded();
  }
  if (parked) {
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

/** Finishes a run whose workflow already returned: abort its leftover work, then store the terminal outcome. */
async function finish(
  task: RunningTask<RunTaskInput, Extract<WorkflowState, { phase: "finish" }>, JsonValue>,
  runtime: TaskRuntime<RunTaskInput, WorkflowState, JsonValue, object>,
  context: Context,
): Promise<void> {
  const live = await runtime.ownedTasks(context);
  for (const owned of live) await runtime.abortOwned(owned.id, context);
  const endedAt = runtime.now();
  const limits = task.input.runId === undefined
    ? await runtime.snapshot(HostLimits, context).catch(() => undefined)
    : undefined;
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
    createdAt: endedAt,
  });
  await runtime.commit(async (tx) => {
    const doc = await tx.doc(RunDoc, runtime.conversationId, String(task.id), seed);
    doc.status = "completed";
    doc.endedAt = endedAt;
    doc.error = null;
    await appendEvents(tx, runtime.conversationId, terminalEvents(task, endedAt, "completed", null));
    return {
      status: "terminal",
      outcome: { status: "completed", result: task.state.checkpoint.result },
    };
  }, context);
  if (task.input.runId === undefined) {
    try {
      runHost?.executionEnded?.(task.input.executionId ?? task.id);
    } catch {
      // Cleanup is background work; the next open retries it.
    }
  }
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
    tags: Record<string, string>;
    sessions: Record<string, ConversationId>;
    sessionCreated: (name: string) => void;
  },
): Promise<TaskId> {
  return (async () => {
    let conversationId = options.sessions[options.session];
    if (conversationId === undefined) {
      const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: options.runId } });
      conversationId = conversation.id;
      const session = await tx.doc(SessionDoc, conversationId);
      session.executionId = options.executionId;
      session.runId = options.runId;
      session.session = options.session;
      session.agent = options.agent ?? "default";
      session.tags = options.tags;
      session.environment = options.environment;
      options.sessions[options.session] = conversationId;
      options.sessionCreated(options.session);
    }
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
      timeoutMs: options.timeoutMs,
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


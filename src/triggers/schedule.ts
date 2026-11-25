// Schedules: one Durable background task per schedule, polling outside the commit and sleeping to the next tick.
import type { JsonValue } from "@earendil-works/chord/json";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  DEFAULT_RESTART_LIMIT,
  defineTask,
  type ConversationId,
  type Cursor,
  type Harness,
  type RunningTask,
  type Storage,
  type TaskId,
  type TaskRecord,
  type TaskRuntime,
  type Tx,
} from "@earendil-works/pi-durable";
import { errorText } from "../engine/bounds.ts";
import type { Workflow } from "../engine/context.ts";
import type { Runs } from "../engine/runs.ts";
import { HostLimits } from "../engine/slots.ts";
import { withTimeLimit, type Timed } from "./timeout.ts";

/** At least one second between ticks. */
const MIN_EVERY_MS = 1_000;
/** A new tick starts at most this many runs; the rest waits for the next tick. */
const MAX_STARTS_PER_TICK = 100;
const DEFAULT_TIMEOUT_MS = 60_000;

/** One run a poll asks for. */
export type ScheduleStart = {
  readonly workflow: Workflow;
  readonly key: string;
  readonly input: JsonValue;
  readonly tags?: Record<string, string>;
};

/** What a poll is told: a signal for its own I/O, and the host clock. */
export type SchedulePollRequest = {
  readonly signal: AbortSignal;
  readonly now: number;
};

/** One schedule: a name, an interval, and a poll that returns the runs this tick wants to start. */
export type ScheduleDefinition = {
  readonly name: string;
  readonly everyMs: number;
  readonly timeoutMs: number;
  readonly poll: (request: SchedulePollRequest) => Promise<readonly ScheduleStart[]> | readonly ScheduleStart[];
};

/** Defines a schedule and refuses an interval or a poll the task cannot run with. */
export function defineSchedule(definition: {
  name: string;
  everyMs: number;
  timeoutMs?: number;
  poll: (request: SchedulePollRequest) => Promise<readonly ScheduleStart[]> | readonly ScheduleStart[];
}): ScheduleDefinition {
  if (typeof definition.name !== "string" || definition.name === "") {
    throw new Error("A schedule needs a name");
  }
  if (!Number.isFinite(definition.everyMs) || definition.everyMs < MIN_EVERY_MS) {
    throw new Error(`Schedule "${definition.name}" needs everyMs of at least ${MIN_EVERY_MS}, not ${String(definition.everyMs)}`);
  }
  const timeoutMs = definition.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Schedule "${definition.name}" has an invalid timeoutMs value: ${String(definition.timeoutMs)}`);
  }
  if (typeof definition.poll !== "function") {
    throw new Error(`Schedule "${definition.name}" needs a poll function`);
  }
  return {
    name: definition.name,
    everyMs: definition.everyMs,
    timeoutMs,
    poll: definition.poll,
  };
}

/** What one schedule task's phase needs from its host: the live definitions and the run starters. */
export type SchedulePort = {
  readonly definitions: ReadonlyMap<string, ScheduleDefinition>;
  readonly startProblem: Runs["startProblem"];
  readonly find: Runs["find"];
  readonly startIn: Runs["startIn"];
};

/** The host a schedule task belongs to, by the fresh host id in the host limits document. */
const ports = new Map<string, SchedulePort>();

export function installSchedulePort(hostId: string, port: SchedulePort): void {
  ports.set(hostId, port);
}

export function removeSchedulePort(hostId: string): void {
  ports.delete(hostId);
}

/** The durable input of one schedule task. It finds its live host through the host limits document. */
export type ScheduleTaskInput = {
  name: string;
  createdAt: number;
  everyMs: number;
  timeoutMs: number;
};

type ScheduleState = { phase: "tick"; progress: number; dueAt: number };

/** One schedule's background task: it polls, starts, and sleeps to its next tick, one commit per tick. */
export const ScheduleTick = defineTask<ScheduleTaskInput, ScheduleState, null>({
  name: "wf.schedule",
  version: 1,
  initial: (input) => ({ phase: "tick", progress: 0, dueAt: input.createdAt }),
  phases: {
    tick: (task, runtime, context) => tick(task, runtime, context),
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

async function tick(
  task: RunningTask<ScheduleTaskInput, ScheduleState, null>,
  runtime: TaskRuntime<ScheduleTaskInput, ScheduleState, null, object>,
  context: Context,
): Promise<void> {
  const input = task.input;
  const limits = await runtime.snapshot(HostLimits, context);
  const port = ports.get(limits?.hostId ?? "");
  const definition = port?.definitions.get(input.name);
  if (port === undefined || definition === undefined) {
    // The schedule is no longer defined for this host; end quietly instead of ticking a missing poll.
    await runtime.commit(
      () => ({ status: "terminal", outcome: { status: "completed", result: null } }),
      context,
    );
    return;
  }

  const reports: string[] = [];
  let polled: Timed<readonly ScheduleStart[]> | undefined;
  try {
    polled = await withTimeLimit(
      (signal) => definition.poll({ signal, now: runtime.now() }),
      definition.timeoutMs,
      `Schedule "${definition.name}" poll timed out after ${definition.timeoutMs} ms`,
      runtime.signal,
    );
  } catch (error) {
    // An aborted invocation must not be stored as a failed tick; any other poll failure is reported and the tick goes on.
    if (runtime.signal.aborted) throw error;
    reports.push(`Schedule "${definition.name}" poll failed: ${errorText(error)}`);
  }
  let items: readonly ScheduleStart[] = [];
  if (polled === undefined) {
    items = [];
  } else if (polled.kind === "timed_out") {
    // A poll that times out is reported, and the tick still commits its next sleep.
    reports.push(polled.message);
  } else if (!Array.isArray(polled.value)) {
    reports.push(`Schedule "${definition.name}" poll did not return a list of starts`);
  } else {
    items = polled.value;
  }

  // Look every item up and check it before the commit, so the commit holds only the starts and the sleep. A key that
  // already has a run is skipped before its input is checked: an old item that no longer validates is not reported.
  const ready: ScheduleStart[] = [];
  let fresh = 0;
  let limited = false;
  for (const item of items) {
    const check = await checkStart(port, input.name, item);
    if (check.kind === "existing") continue;
    if (check.kind === "problem") {
      reports.push(check.message);
      continue;
    }
    if (fresh >= MAX_STARTS_PER_TICK) {
      limited = true;
      break;
    }
    ready.push(check.item);
    fresh++;
  }
  if (limited) {
    reports.push(
      `Schedule "${input.name}" has more than ${MAX_STARTS_PER_TICK} new runs; the rest waits for the next tick`,
    );
  }

  const state = task.state.checkpoint;
  await runtime.commit(async (tx) => {
    for (const item of ready) {
      await port.startIn(tx, item.workflow, item.key, item.input, {
        tags: item.tags,
        trigger: { kind: "schedule", name: input.name },
      });
    }
    // The rhythm stays on the previous due time, and ticks missed while the process was down collapse into the tick
    // that runs now. Reading the clock here keeps the next sleep in the future even after a long poll.
    const next = nextDue(state.dueAt, definition.everyMs, runtime.now());
    // A new checkpoint every tick: a new state resets Durable's restart count, so a long life never reaches the limit.
    return {
      status: "sleeping",
      until: next,
      checkpoint: { phase: "tick", progress: state.progress + 1, dueAt: next },
    };
  }, context);

  for (const message of reports) runtime.report(new Error(message));
}

type ItemCheck =
  | { kind: "existing" }
  | { kind: "ready"; item: ScheduleStart }
  | { kind: "problem"; message: string };

/** One item's lookup and checks, outside the commit; nothing it throws may escape the tick. */
async function checkStart(port: SchedulePort, name: string, item: ScheduleStart): Promise<ItemCheck> {
  try {
    const problem = checkItem(name, item);
    if (problem !== undefined) return { kind: "problem", message: problem };
    // The lookup comes before the input check: an item whose key already has a run is skipped, not reported.
    if ((await port.find(item.workflow, item.key)) !== undefined) return { kind: "existing" };
    if (item.input === undefined) return { kind: "problem", message: `Schedule "${name}" poll returned a start without an input` };
    const refused = port.startProblem(item.workflow, item.key, item.input, {
      tags: item.tags,
      trigger: { kind: "schedule", name },
    });
    if (refused !== undefined) return { kind: "problem", message: `Schedule "${name}" refused a start: ${refused}` };
    return { kind: "ready", item };
  } catch (error) {
    return { kind: "problem", message: `Schedule "${name}" could not check a start: ${errorText(error)}` };
  }
}

/** A poll item must at least be an object with the three fields a start needs; a broken item is reported, not thrown. */
function checkItem(name: string, item: ScheduleStart): string | undefined {
  if (typeof item !== "object" || item === null) {
    return `Schedule "${name}" poll returned an item that is not a start`;
  }
  if (typeof item.key !== "string") return `Schedule "${name}" poll returned a start without a key`;
  if (typeof item.workflow !== "object" || item.workflow === null) {
    return `Schedule "${name}" poll returned a start without a workflow`;
  }
  return undefined;
}

/** The next due time, kept on the schedule's rhythm and always in the future, however many ticks were missed. */
function nextDue(dueAt: number, everyMs: number, now: number): number {
  const interval = Math.max(everyMs, MIN_EVERY_MS);
  const steps = Math.floor((now - dueAt) / interval) + 1;
  return dueAt + steps * interval;
}

export type ScheduleReconcileOptions = {
  storage: Storage;
  harness: Harness;
  conversationId: ConversationId;
  schedules: readonly ScheduleDefinition[];
  now: () => number;
  /** A schedule failure that is not a poll error, such as a replacement after the restart limit. */
  report: (error: unknown, name: string) => void;
};

/**
 * Opening the host: a live schedule task stays, a missing or ended one is created, a changed interval applies from
 * the next tick through the live definitions, and the tasks of schedules no longer defined are stopped.
 */
export async function reconcileSchedules(options: ScheduleReconcileOptions): Promise<void> {
  const definitions = new Map<string, ScheduleDefinition>();
  for (const definition of options.schedules) {
    if (definitions.has(definition.name)) {
      throw new Error(`Two schedules are named "${definition.name}"`);
    }
    definitions.set(definition.name, definition);
  }
  const live = await liveScheduleTasks(options.storage);
  for (const record of live) {
    const defined = definitions.has(record.name);
    const exhausted = record.restarts >= DEFAULT_RESTART_LIMIT;
    if (defined && !exhausted) continue;
    if (defined && exhausted) {
      // Durable raised the count in Harness.open and would end this task as faulted on its next reservation. Stop it
      // now and let the fresh task below run, so the same open recovers the schedule.
      options.report(
        new Error(
          `Schedule "${record.name}" was cut off ${record.restarts} times without progress; starting a fresh task`,
        ),
        record.name,
      );
    }
    await options.harness.abortTask(record.id, BACKGROUND_CONTEXT);
    await options.harness.waitForTask(record.id, BACKGROUND_CONTEXT);
  }
  for (const definition of definitions.values()) {
    const kept = live.some(
      (record) => record.name === definition.name && record.restarts < DEFAULT_RESTART_LIMIT,
    );
    if (kept) continue;
    await options.harness.commit(async (tx) => {
      await tx.createTask(
        ScheduleTick,
        {
          name: definition.name,
          createdAt: options.now(),
          everyMs: definition.everyMs,
          timeoutMs: definition.timeoutMs,
        },
        { ownership: { kind: "conversation" }, conversationId: options.conversationId, background: true },
      );
    }, BACKGROUND_CONTEXT);
  }
}

type LiveSchedule = { id: TaskId; name: string; restarts: number };

/** Live schedule tasks of this storage, ignoring ended ones: a missing or ended schedule gets a fresh task. */
async function liveScheduleTasks(storage: Storage): Promise<LiveSchedule[]> {
  const found: LiveSchedule[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanTasks(
      { kind: ScheduleTick.definition.name, order: "ascending" },
      1_000,
      cursor,
      BACKGROUND_CONTEXT,
    );
    for (const record of page.items) {
      const input = parseScheduleInput(record);
      if (input === undefined) continue;
      found.push({
        id: record.id,
        name: input.name,
        restarts: record.restarts ?? 0,
      });
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

function parseScheduleInput(record: TaskRecord<JsonValue, JsonValue, JsonValue>): ScheduleTaskInput | undefined {
  if (record.state.status === "terminal") return undefined;
  const value = record.input;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const name = value.name;
  const createdAt = value.createdAt;
  const everyMs = value.everyMs;
  const timeoutMs = value.timeoutMs;
  if (typeof name !== "string") return undefined;
  if (typeof createdAt !== "number" || typeof everyMs !== "number" || typeof timeoutMs !== "number") return undefined;
  return { name, createdAt, everyMs, timeoutMs };
}

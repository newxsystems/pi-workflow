// Waiting for an outside event with a fixed deadline, and the inbox that keeps an early event.
import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineDocFamily,
  defineSignal,
  defineTask,
  type Tx,
  type TaskId,
} from "@earendil-works/pi-durable";
import { obj, unknown } from "@earendil-works/pi-schema";
import type { EventResult } from "./context.ts";
import { appendEvents, opEndedEvent } from "./events.ts";
import { schemaProblem } from "./schema.ts";

export type EventInboxState = { empty: boolean; value: JsonValue | null; delivered: boolean; by: string | null };

/** A fresh inbox: no value, and no event delivered under this run and key yet. */
export function emptyInbox(): EventInboxState {
  return { empty: true, value: null, delivered: false, by: null };
}

/** One document per run operation, so an event that arrives before its wait is not lost. */
export const EventInbox = defineDocFamily<EventInboxState, EventInboxState>({
  kind: "wf.event-inbox",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => false,
});

export const EventSignal = defineSignal({
  name: "wf.event",
  version: 1,
  schema: obj({ value: unknown() }),
});

export type WaitTaskInput = {
  /** The execution this wait belongs to. */
  executionId: number;
  /** The run whose operation created this wait. */
  runId: number;
  key: string;
  schema: JsonValue;
  deadline: number | null;
  hasInitial: boolean;
  initialValue: JsonValue | null;
};

type WaitTaskState = { phase: "wait" } | { phase: "done" };

export const WaitForEvent = defineTask<WaitTaskInput, WaitTaskState, EventResult<JsonValue>>({
  name: "wf.wait",
  version: 1,
  initial: () => ({ phase: "wait" }),
  phases: {
    wait: (task, runtime, context) => {
      if (task.input.hasInitial) {
        return runtime.commit(
          async (tx) => {
            await appendEvents(tx, runtime.conversationId, [
              opEndedEvent(runtime.now(), task.input.runId, task.input.key, "completed", null),
            ]);
            return {
              status: "terminal",
              outcome: {
                status: "completed",
                result: { kind: "value", value: task.input.initialValue ?? null },
              },
            };
          },
          context,
        );
      }
      const signals = [EventSignal.key("event")];
      return runtime.commit(
        () => ({
          status: "sleeping",
          checkpoint: { phase: "done" },
          signals,
          ...(task.input.deadline === null ? {} : { until: task.input.deadline }),
        }),
        context,
      );
    },
    done: async (task, runtime, context) => {
      const state = await runtime.readSignal(EventSignal, "event", context);
      const result: EventResult<JsonValue> =
        state !== undefined && "value" in state
          ? { kind: "value", value: state.value.value as JsonValue } // EventSignal carries JSON
          : { kind: "expired" };
      await runtime.commit(async (tx) => {
        await appendEvents(tx, runtime.conversationId, [
          opEndedEvent(runtime.now(), task.input.runId, task.input.key, "completed", null),
        ]);
        return { status: "terminal", outcome: { status: "completed", result } };
      }, context);
    },
  },
  abort: (task, runtime, context) =>
    runtime.commit(async (tx) => {
      await appendEvents(tx, runtime.conversationId, [
        opEndedEvent(runtime.now(), task.input.runId, task.input.key, "aborted", null),
      ]);
      return { status: "terminal", outcome: { status: "aborted" } };
    }, context),
});

/** A durable wait for a fixed time, also used for step retry backoff. */
export const Timer = defineTask<
  { until: number; executionId: number; runId: number; key: string },
  { phase: "wait" } | { phase: "done" },
  null
>({
  name: "wf.timer",
  version: 1,
  initial: () => ({ phase: "wait" }),
  phases: {
    wait: (task, runtime, context) => runtime.sleepUntil(task.input.until, { phase: "done" }, context),
    done: (task, runtime, context) =>
      runtime.commit(async (tx) => {
        if (!task.input.key.startsWith("$retry:")) {
          await appendEvents(tx, runtime.conversationId, [
            opEndedEvent(runtime.now(), task.input.runId, task.input.key, "completed", null),
          ]);
        }
        return { status: "terminal", outcome: { status: "completed", result: null } };
      }, context),
  },
  abort: (task, runtime, context) =>
    runtime.commit(async (tx) => {
      if (!task.input.key.startsWith("$retry:")) {
        await appendEvents(tx, runtime.conversationId, [
          opEndedEvent(runtime.now(), task.input.runId, task.input.key, "aborted", null),
        ]);
      }
      return { status: "terminal", outcome: { status: "aborted" } };
    }, context),
});

/** Makes the wait task, consuming an event that arrived before the workflow reached this wait. */
export async function createWaitTask(
  tx: Tx,
  input: {
    executionId: number;
    runId: number;
    key: string;
    inboxKey: string;
    schema: JsonValue;
    deadline: number | null;
    owner: { kind: "task"; taskId: TaskId };
  },
  onRefused?: (reason: string) => void,
): Promise<TaskId<EventResult<JsonValue>>> {
  const inbox = await tx.doc(EventInbox, input.inboxKey, emptyInbox());
  let hasInitial = false;
  let initialValue: JsonValue | null = null;
  if (!inbox.empty) {
    const value = inbox.value;
    inbox.empty = true;
    inbox.value = null;
    const schema = input.schema;
    const isSchema = typeof schema === "boolean" || (typeof schema === "object" && schema !== null);
    const problem = isSchema ? schemaProblem(schema, value) : "the wait schema is not a JSON Schema";
    if (problem === undefined) {
      hasInitial = true;
      initialValue = value;
    } else {
      // The value arrived before the wait existed, so it could not be checked at delivery. Refusing it here
      // lets a later, valid delivery still reach the wait.
      inbox.delivered = false;
      onRefused?.(problem ?? "the wait schema is not a JSON Schema");
    }
  }
  return tx.createTask(
    WaitForEvent,
    {
      executionId: input.executionId,
      runId: input.runId,
      key: input.key,
      schema: input.schema,
      deadline: input.deadline,
      hasInitial,
      initialValue,
    },
    { ownership: input.owner },
  );
}

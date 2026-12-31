// The clock of one running agent step: a small durable task that tells the step when its working time is used up.
// The step cannot sleep with the limit itself: when a sleep's `until` passes, Durable closes every signal key the sleep
// listed, and an answer that comes after more time was granted, for example for downtime, would be lost.
import { defineSignal, defineTask, type ConversationId, type TaskId, type Tx } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { deliverAll, type Delivery } from "./signals.ts";
import { HostLimits } from "./slots.ts";

/** What a step keeps of its clock; `id` is null for a step from before clocks existed, which gets one at its next sleep. */
export type ClockRef = {
  id: TaskId | null;
  /** The clock's number within its step: each clock has its own signal key. */
  k: number;
  dueAt: number;
  /** The host's total downtime when the clock started; what is added later moves the limit. */
  downMs: number;
};

/** A clock that stands still, with the time that was left. */
export type StoppedClock = { k: number; leftMs: number };

/** Tells a step that its time is used up. */
export const TimeUp = defineSignal({ name: "wf.time-up", version: 1, schema: obj({}) });
const ClockStop = defineSignal({ name: "wf.clock-stop", version: 1, schema: obj({}) });

export function timeUpKey(clock: ClockRef | StoppedClock): string {
  return `time-up-${clock.k}`;
}

/** The working time a step has left, with the downtime since its clock started given back. */
export function timeLeft(clock: ClockRef | StoppedClock, downMs: number, now: number): number {
  if ("leftMs" in clock) return clock.leftMs;
  return Math.max(1, clock.dueAt + (downMs - clock.downMs) - now);
}

type ClockInput = { step: TaskId; key: string; dueAt: number; downMs: number };
/** `sleeps` numbers the stop keys: a sleep that ran out has closed its key for good. */
type ClockState = { phase: "wait"; sleeps: number };

export const AgentClock = defineTask<ClockInput, ClockState, null>({
  name: "wf.agent-clock",
  version: 1,
  initial: () => ({ phase: "wait", sleeps: 0 }),
  phases: {
    wait: async (task, runtime, context) => {
      const { sleeps } = task.state.checkpoint;
      const stop = sleeps === 0 ? undefined : await runtime.readSignal(ClockStop, `stop-${sleeps - 1}`, context);
      await runtime.commit(async (tx) => {
        const step = await tx.task(task.input.step);
        const limits = await tx.doc(HostLimits);
        const done = { status: "terminal", outcome: { status: "completed", result: null } } as const;
        if (stop !== undefined && "value" in stop) return done;
        if (step === undefined || step.state.status === "terminal" || step.state.status === "completing") return done;
        const dueAt = task.input.dueAt + ((limits.downMs ?? 0) - task.input.downMs);
        if (runtime.now() >= dueAt) {
          await deliverAll(tx, [{ id: task.input.step, token: TimeUp, key: task.input.key }]);
          return done;
        }
        return {
          status: "sleeping",
          until: dueAt,
          checkpoint: { phase: "wait", sleeps: sleeps + 1 },
          signals: [ClockStop.key(`stop-${sleeps}`)],
        };
      }, context);
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/**
 * Starts a clock in the commit that starts or continues a step's work. It is a background task of the execution's
 * conversation and not a child of the step, so a step that ends does not have to wait for it.
 */
export async function startClock(
  tx: Tx,
  step: TaskId,
  conversationId: ConversationId,
  k: number,
  leftMs: number,
  now: number,
): Promise<ClockRef> {
  const limits = await tx.doc(HostLimits);
  const clock: ClockRef = { id: null, k, dueAt: now + leftMs, downMs: limits.downMs ?? 0 };
  const id = await tx.createTask(
    AgentClock,
    { step, key: timeUpKey(clock), dueAt: clock.dueAt, downMs: clock.downMs },
    { ownership: { kind: "conversation" }, conversationId, background: true },
  );
  return { ...clock, id };
}

/** The signal that ends a clock, under the key it sleeps on now or will sleep on next. */
export async function clockStop(tx: Tx, clock: ClockRef | StoppedClock | undefined): Promise<Delivery[]> {
  if (clock === undefined || "leftMs" in clock || clock.id === null) return [];
  const record = await tx.task(clock.id);
  if (record === undefined || record.state.status === "terminal" || record.state.status === "completing") return [];
  // A record is read without its state type; this task only ever stores ClockState.
  const { sleeps } = record.state.checkpoint as ClockState;
  const key = record.state.status === "sleeping" ? `stop-${sleeps - 1}` : `stop-${sleeps}`;
  return [{ id: clock.id, token: ClockStop, key }];
}

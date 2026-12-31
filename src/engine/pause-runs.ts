// Pausing and resuming one execution: its pause record, the signals to its working agent steps, and the events.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Cursor, Harness, TaskId, TaskRecord, Tx } from "@earendil-works/pi-durable";
import { AgentStep, type AgentInput } from "./agent-step.ts";
import { appendEvents } from "./events.ts";
import { endPause, executionPause, pauseKey, PauseRequested, startPause } from "./pause.ts";
import { deliverAll, type Delivery } from "./signals.ts";

export type PauseOptions = { by?: string };

/** `changed` is false when the run or schedule already was in the state asked for. */
export type PauseResult =
  | { result: "paused" | "resumed"; changed: boolean }
  | { result: "refused"; message: string }
  | { result: "not_found" };

/** The name a caller gave, checked: it is stored and shown. */
export function pausedBy(options: PauseOptions | undefined): string | null {
  const by = options?.by;
  if (by === undefined) return null;
  if (typeof by !== "string" || by === "") throw new Error("A pause's or resume's by must be a non-empty string");
  return by;
}

type RunTask = TaskRecord<JsonValue, JsonValue, unknown>;

type PauseRunOptions = {
  harness: Harness;
  now: () => number;
  /** Why this record cannot be paused or resumed, or undefined for a live top-level run. */
  problem: (record: RunTask | undefined) => Exclude<PauseResult, { changed: boolean }> | undefined;
};

/** Pauses the execution of a live top-level run; each working agent step is told in the same commit. */
export function pauseExecution(options: PauseRunOptions, id: TaskId, by: string | null): Promise<PauseResult> {
  return options.harness.commit(async (tx): Promise<PauseResult> => {
    const run = await tx.task(id);
    const problem = options.problem(run);
    if (problem !== undefined || run === undefined) return problem ?? { result: "not_found" };
    const steps = await liveAgentSteps(tx, id);
    const pause = await executionPause(tx, id);
    const at = options.now();
    if (!startPause(pause, at, by)) return { result: "paused", changed: false };
    // A step that does not wait for its answer now reads the record itself before it goes on.
    const key = pauseKey(pause.n);
    await deliverAll(tx, steps.map((step): Delivery => ({ id: step, token: PauseRequested, key })));
    await appendEvents(tx, run.conversationId, [{ at, runId: id, type: "run.paused", by }]);
    return { result: "paused", changed: true };
  }, BACKGROUND_CONTEXT);
}

/** Lets a paused execution go on: every task that waits for the resume wakes in the same commit. */
export function resumeExecution(options: PauseRunOptions, id: TaskId, by: string | null): Promise<PauseResult> {
  return options.harness.commit(async (tx): Promise<PauseResult> => {
    const run = await tx.task(id);
    const problem = options.problem(run);
    if (problem !== undefined || run === undefined) return problem ?? { result: "not_found" };
    const wake = endPause(await executionPause(tx, id));
    if (wake === undefined) return { result: "resumed", changed: false };
    await deliverAll(tx, wake);
    await appendEvents(tx, run.conversationId, [{ at: options.now(), runId: id, type: "run.resumed", by }]);
    return { result: "resumed", changed: true };
  }, BACKGROUND_CONTEXT);
}

/**
 * Every agent step of the execution that has not ended, its child runs and subagents included. A subagent's step lives in
 * its parent's session, so this looks at the live steps of all executions.
 */
async function liveAgentSteps(tx: Tx, executionId: TaskId): Promise<TaskId[]> {
  const found: TaskId[] = [];
  for (const status of ["pending", "running", "sleeping", "waiting"] as const) {
    let cursor: Cursor | undefined;
    do {
      const page = await tx.scanTasks({ kind: AgentStep.definition.name, status }, 1_000, cursor);
      for (const record of page.items) {
        const input = record.input as AgentInput; // tasks of this kind are only created with this input
        if (input.executionId === executionId) found.push(record.id);
      }
      cursor = page.next;
    } while (cursor !== undefined);
  }
  return found;
}

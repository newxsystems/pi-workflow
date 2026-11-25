// Durable records of one workflow run: its checkpoint, operations and the identity its children carry.
import type { TaskId, TaskOutcome } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";

/** The kind of child task one operation created. */
export type OpKind = "agent" | "child" | "wait" | "sleep" | "timer";

/** One durable child of the run, found again by its operation key. */
export type OpRecord = {
  kind: OpKind;
  taskId: TaskId;
  /** The agent session this operation uses, for the one-live-step-per-session rule. */
  session?: string;
  /** The agent definition an agent operation runs, for the op.created record. */
  agent?: string;
};

/** Inline step state. A stored `running` state means an attempt was cut off; it retries (at least once). */
export type StepState =
  | { status: "running"; attempt: number }
  | {
      status: "retrying";
      attempt: number;
      nextAttempt: number;
      lastError: string;
      timerKey: string;
      /** Whether this retry timer is already included in opsCount. */
      counted: boolean;
    }
  | { status: "done"; attempt: number; value: JsonValue; finishedAt: number }
  | { status: "failed"; attempt: number; message: string; finishedAt: number };

/**
 * Checkpoint of the workflow run task. It holds only the phase and a progress counter: every fact is in the run
 * document, and the counter makes each such commit a state change for Durable's restart limit.
 */
export type WorkflowState =
  | { phase: "run"; progress: number }
  | { phase: "finish"; progress: number; result: JsonValue };

/** A terminal operation result, as the delivery pump sees it. */
export type OutcomeInfo = {
  key: string;
  /** For ordering new outcomes: the Durable task's end, or the step's finish time. */
  endedAt: number;
  /** Undefined for an inline step. */
  taskId: TaskId | undefined;
  outcome: TaskOutcome<JsonValue>;
};

/** Input of a workflow run task. A child run adds the execution and the parent operation that created it. */
export type RunTaskInput = {
  workflow: string;
  version: number;
  startKey: string;
  input: JsonValue;
  executionId?: number;
  /** The parent run: the run whose operation created this child run. */
  runId?: number;
  key?: string;
};

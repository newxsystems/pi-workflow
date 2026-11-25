// The durable run document: everything about one run that must outlive its task checkpoint.
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import { defineDocFamily } from "@earendil-works/pi-durable";
import type { OpRecord, StepState } from "./state.ts";

/** How a run was started. A child run has its parent instead of a trigger. */
export type Trigger = {
  kind: "manual" | "webhook" | "schedule" | "retry";
  name?: string;
  ref?: string;
};

/** The state a run document keeps. A scheduler-ended run leaves it at its last written state. */
export type RunDocState = {
  executionId: number;
  parentRunId: number | null;
  parentKey: string | null;
  workflow: string;
  version: number;
  startKey: string;
  trigger: Trigger | null;
  /** Tags the run was created with; a replay always builds from these. */
  creationTags: Record<string, string>;
  /** Current tags: creation tags plus the ctx.tag calls already committed. */
  tags: Record<string, string>;
  /** Number of ctx.tag calls whose effect is included in tags. */
  tagCalls: number;
  createdAt: number;
  endedAt: number | null;
  status: "running" | "waiting" | "completed" | "failed" | "cancelled";
  error: string | null;
  /** Durable children of the run, found again by their operation key. */
  ops: Record<string, OpRecord>;
  /** Keys whose outcomes were delivered, in the order they were first observed. */
  order: string[];
  /** Session name to the conversation that holds it. */
  sessions: Record<string, ConversationId>;
  /** Inline step results and final failures. */
  steps: Record<string, StepState>;
  /** Note keys already written; a replay must not append the note again. */
  notes: Record<string, true>;
  /** Operations counted against the per-run budget, retry timers included. */
  opsCount: number;
};

/** What a new run document starts with. */
export type RunDocSeed = {
  id: TaskId;
  executionId: number;
  parentRunId: number | null;
  parentKey: string | null;
  workflow: string;
  version: number;
  startKey: string;
  trigger: Trigger | null;
  creationTags: Record<string, string>;
  tags: Record<string, string>;
  tagCalls: number;
  createdAt: number;
};

/** The initial state of a run document. */
export function initialRunDoc(seed: RunDocSeed): RunDocState {
  return {
    executionId: seed.executionId,
    parentRunId: seed.parentRunId,
    parentKey: seed.parentKey,
    workflow: seed.workflow,
    version: seed.version,
    startKey: seed.startKey,
    trigger: seed.trigger,
    creationTags: { ...seed.creationTags },
    tags: { ...seed.tags },
    tagCalls: seed.tagCalls,
    createdAt: seed.createdAt,
    endedAt: null,
    status: "running",
    error: null,
    ops: {},
    order: [],
    sessions: {},
    steps: {},
    notes: {},
    opsCount: 0,
  };
}

/** One document per run, keyed by run id, in the execution's conversation. */
export const RunDoc = defineDocFamily<RunDocState, RunDocState>({
  kind: "wf.run-doc",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: (value, _ops, { deltasSinceBase }) => {
    // A base stores every operation, session, step, tag and note entry; each delta stores the entries that changed
    // in its commit. The order array is left out: one delta pushes the keys it added and a base stores the same keys.
    const entries =
      Object.keys(value.ops).length +
      Object.keys(value.sessions).length +
      Object.keys(value.steps).length +
      Object.keys(value.tags).length +
      Object.keys(value.notes).length;
    return deltasSinceBase >= entries;
  },
});

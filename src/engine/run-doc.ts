// The durable run document: everything about one run that must outlive its task checkpoint.
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import { defineDocFamily } from "@earendil-works/pi-durable";
import type { EnvironmentReference } from "./environments.ts";
import type { SnapshotReference } from "./snapshots.ts";
import type { OpRecord, StepState } from "./state.ts";

/** How a run was started. A child run has its parent instead of a trigger. */
export type Trigger = {
  kind: "manual" | "webhook" | "schedule" | "retry" | "branch";
  name?: string;
  /** The execution a retry or a branch continues. */
  ref?: string;
  /** The operation key a branch starts from. */
  at?: string;
};

/**
 * One workspace a branch restores before its first live operation. A branch writes these in the commit that starts
 * it, so a crash leaves either the whole restore list or none of it.
 */
export type RunRestore = {
  /** The operation key of the directory checkpoint the workspace comes from. */
  key: string;
  reference: SnapshotReference;
  /** The environment the branch opens the workspace with. */
  environment: EnvironmentReference;
  /** The execution of that checkpoint, for the workspace.restored event. */
  sourceRun: number;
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
  /** Who asked for the cancel, when they said so. */
  cancelledBy?: string;
  /** Durable children of the run, found again by their operation key. */
  ops: Record<string, OpRecord>;
  /** Keys whose outcomes were delivered, in the order they were first observed. */
  order: string[];
  /** Session name to the conversation that holds it. */
  sessions: Record<string, ConversationId>;
  /** Directory checkpoints of a branch's workspaces, by workspace name; absent in run documents written before MB2. */
  restores?: Record<string, RunRestore>;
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
  /** Facts a branch already holds in the commit that starts it: copied operations and the sessions it continues. */
  reused?: {
    ops: Record<string, OpRecord>;
    steps: Record<string, StepState>;
    order: string[];
    opsCount: number;
    sessions: Record<string, ConversationId>;
    restores: Record<string, RunRestore>;
  };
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
    ops: { ...seed.reused?.ops },
    order: [...(seed.reused?.order ?? [])],
    sessions: { ...seed.reused?.sessions },
    restores: { ...seed.reused?.restores },
    steps: { ...seed.reused?.steps },
    notes: {},
    opsCount: seed.reused?.opsCount ?? 0,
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

// The seed of a branch: the operations of an ended run it reuses, the workspaces it restores, and its session forks.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Cursor, EntryId, Harness, Storage, TaskId } from "@earendil-works/pi-durable";
import { isEnvironmentReference, type EnvironmentDefinition, type EnvironmentReference } from "./environments.ts";
import { RunDoc, type RunDocState, type RunRestore } from "./run-doc.ts";
import { SessionDoc } from "./session-doc.ts";
import {
  emptySnapshotRecord,
  isSnapshotReference,
  SnapshotRecord,
  snapshotRemovalText,
  workspaceOf,
  type SnapshotReference,
  type SnapshotStore,
} from "./snapshots.ts";
import type { OpRecord, StepState } from "./state.ts";

/** One page of the source execution's conversations, when it is checked for workspaces. */
const SESSION_PAGE = 1_000;

/** One session a branch continues: a fork of its conversation at the newest entry before its first live step. */
export type BranchFork = {
  session: string;
  conversationId: ConversationId;
  at: EntryId;
  agent: string | null;
  tags: Record<string, string>;
  /** The workspace the session worked in, so a live step of the branch finds the restored one. */
  environment: EnvironmentReference | null;
};

/** The facts a branch's run document and forks start with, written in the commit that starts it. */
export type BranchSeed = {
  ops: Record<string, OpRecord>;
  steps: Record<string, StepState>;
  order: string[];
  opsCount: number;
  forks: readonly BranchFork[];
  restores: Record<string, RunRestore>;
};

export type BranchSeedResult = { seed: BranchSeed } | { problem: string };

/** One session's workspace, from the environment reference its session document holds. */
type SessionWorkspace = { workspace: string; environment: EnvironmentReference };

/** One reused operation that used a workspace before the branch point. */
type WorkspaceUse = { index: number; key: string; environment: EnvironmentReference };

/** One reused directory checkpoint of a workspace. */
type WorkspaceCheckpoint = { index: number; key: string; reference: SnapshotReference; sourceRun: number };

/** Reads the old run's completed operations before the branch point, its workspaces and every session fork. */
export async function branchSeed(options: {
  storage: Storage;
  harness: Harness;
  id: TaskId;
  /** The source execution's conversation, which owns every session of its runs, children included. */
  conversationId: ConversationId;
  doc: Readonly<RunDocState>;
  from: string;
  environments: ReadonlyMap<string, EnvironmentDefinition>;
  snapshots: SnapshotStore | undefined;
}): Promise<BranchSeedResult> {
  const { storage, harness, id, conversationId, doc, from, environments, snapshots } = options;
  if (from.startsWith("wf:")) {
    return { problem: `Operation "${from}" is pi-workflows' own and cannot start a branch` };
  }
  if (doc.ops[from] === undefined && doc.steps[from] === undefined) {
    return { problem: `Run ${id} has no operation "${from}"` };
  }
  // A session of any run of the execution is owned by a task of the execution's conversation.
  const sessions = new Map<ConversationId, SessionWorkspace>();
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanConversations(
      { ownerConversationId: conversationId },
      SESSION_PAGE,
      cursor,
      BACKGROUND_CONTEXT,
    );
    for (const record of page.items) {
      const session = await harness.snapshot(SessionDoc, record.id, BACKGROUND_CONTEXT);
      if (session === undefined || session.environment === null) continue;
      const reference = session.environment;
      if (!isEnvironmentReference(reference)) {
        return { problem: `Session "${session.session}" has an environment that is not a plain reference` };
      }
      const definition = environments.get(reference.kind);
      if (definition === undefined) {
        return {
          problem: `Session "${session.session}" has environment kind "${reference.kind}", which this host does not provide`,
        };
      }
      if (definition.freshWorkspace !== true) {
        return {
          problem: `Session "${session.session}" has a ${reference.kind} environment, which a branch cannot restore; ` +
            "only a kind whose every execution gets its own, empty workspace can be snapshotted",
        };
      }
      const workspace = workspaceOf(reference);
      if (workspace === undefined) {
        return { problem: `Session "${session.session}" names no workspace in its environment` };
      }
      sessions.set(record.id, { workspace, environment: reference });
    }
    cursor = page.next;
  } while (cursor !== undefined);

  // Everything delivered before the branch point is reused; a key that was never delivered reuses all of them.
  const at = doc.order.indexOf(from);
  const prefix = at === -1 ? doc.order : doc.order.slice(0, at);
  const ops: Record<string, OpRecord> = {};
  const steps: Record<string, StepState> = {};
  const order: string[] = [];
  const uses = new Map<string, WorkspaceUse>();
  const checkpoints = new Map<string, WorkspaceCheckpoint>();
  const noteUse = (workspace: string, use: WorkspaceUse): void => {
    const current = uses.get(workspace);
    if (current === undefined || current.index <= use.index) uses.set(workspace, use);
  };
  /** Every agent operation of one reused run used its session's workspace, children of it included. */
  const noteChildUses = async (
    childDoc: Readonly<RunDocState>,
    index: number,
    key: string,
    seen: Set<TaskId>,
  ): Promise<void> => {
    for (const op of Object.values(childDoc.ops)) {
      if (op.kind === "agent" && op.session !== undefined) {
        const conversationId_ = childDoc.sessions[op.session];
        const workspace = conversationId_ === undefined ? undefined : sessions.get(conversationId_);
        if (workspace !== undefined) noteUse(workspace.workspace, { index, key, environment: workspace.environment });
      }
      if (op.kind !== "child" || seen.has(op.taskId)) continue;
      seen.add(op.taskId);
      const grandchild = await harness.snapshot(RunDoc, conversationId, String(op.taskId), BACKGROUND_CONTEXT);
      if (grandchild !== undefined) await noteChildUses(grandchild, index, key, seen);
    }
  };
  for (const [index, key] of prefix.entries()) {
    // Reminder operations are the engine's own; a branch never carries them.
    if (key.startsWith("wf:")) continue;
    const step = doc.steps[key];
    if (step !== undefined) {
      // A failed step is never reused, or I3 would replay its failure into the new run.
      if (step.status !== "done") continue;
      if (step.checkpoint === true && isSnapshotReference(step.value)) {
        checkpoints.set(step.value.workspace, {
          index,
          key,
          reference: step.value,
          sourceRun: step.reusedFrom ?? id,
        });
      }
      steps[key] = { ...step, reusedFrom: id };
      order.push(key);
      continue;
    }
    const op = doc.ops[key];
    if (op === undefined) continue;
    const record = await harness.getTask(op.taskId, BACKGROUND_CONTEXT);
    if (record === undefined || record.state.status !== "terminal") continue;
    if (record.state.outcome.status !== "completed") continue;
    ops[key] = { ...op, reusedFrom: id };
    order.push(key);
    // MB2 rule 7: a workspace is used before the branch point by a reused agent operation, here or in a reused child.
    if (op.kind === "agent" && op.session !== undefined) {
      const conversationId_ = doc.sessions[op.session];
      const workspace = conversationId_ === undefined ? undefined : sessions.get(conversationId_);
      if (workspace !== undefined) noteUse(workspace.workspace, { index, key, environment: workspace.environment });
    }
    if (op.kind === "child") {
      const childDoc = await harness.snapshot(RunDoc, conversationId, String(op.taskId), BACKGROUND_CONTEXT);
      if (childDoc !== undefined) await noteChildUses(childDoc, index, key, new Set());
    }
  }

  /** Whether the source run's own checkpoints lost any of their data while a removal of it was under way. */
  const partlyGone = async (sourceRun: number): Promise<boolean> => {
    if (snapshots === undefined) return false;
    for (const [workspace_, checkpoint_] of checkpoints) {
      if (checkpoint_.sourceRun !== sourceRun) continue;
      if (!(await snapshots.hasData(workspace_, sourceRun))) return true;
    }
    return false;
  };

  const restores: Record<string, RunRestore> = {};
  for (const [workspace, use] of uses) {
    const checkpoint = checkpoints.get(workspace);
    if (checkpoint === undefined) {
      return {
        problem: `Workspace "${workspace}" is used by operation "${use.key}" before the branch point and has no ` +
          `directory checkpoint; branch from an operation after a directory checkpoint of "${workspace}"`,
      };
    }
    if (checkpoint.index <= use.index) {
      return {
        problem: `Workspace "${workspace}" is used by operation "${use.key}" before the branch point and its last ` +
          `directory checkpoint "${checkpoint.key}" comes before that operation; branch from an operation after a ` +
          `directory checkpoint of "${workspace}"`,
      };
    }
    if (snapshots?.configOf(workspace) === undefined) {
      return { problem: `Workspace "${workspace}" has no snapshots entry in openHost(); a branch cannot restore it` };
    }
    // Retention may have removed the data this checkpoint needs; a branch then has nothing to restore from.
    const record = await harness.snapshot(SnapshotRecord, String(checkpoint.sourceRun), BACKGROUND_CONTEXT)
      ?? emptySnapshotRecord();
    if (record.removedAt !== null) {
      return {
        problem: `Workspace "${workspace}" needs the snapshot of run ${checkpoint.sourceRun}, but its ` +
          `${snapshotRemovalText(record, true)}`,
      };
    }
    // A removal that started and already deleted part of that run cannot be abandoned, so no branch can restore it.
    if (record.removalPending !== null && await partlyGone(checkpoint.sourceRun)) {
      return {
        problem: `Workspace "${workspace}" needs the snapshot of run ${checkpoint.sourceRun}, but its snapshot data ` +
          `was removed (${record.removalPending}) and that removal must finish`,
      };
    }
    restores[workspace] = {
      key: checkpoint.key,
      reference: checkpoint.reference,
      environment: use.environment,
      sourceRun: checkpoint.sourceRun,
    };
  }

  const forkedSessions: string[] = [];
  for (const op of Object.values(ops)) {
    if (op.kind !== "agent" || op.session === undefined || forkedSessions.includes(op.session)) continue;
    forkedSessions.push(op.session);
  }
  const forks: BranchFork[] = [];
  for (const session of forkedSessions) {
    const fork = await forkOf(storage, harness, doc, session, new Set(Object.keys(ops)));
    if ("problem" in fork) return fork;
    forks.push(fork.fork);
  }
  return { seed: { ops, steps, order, opsCount: order.length, forks, restores } };
}

/** The fork of one session: at the newest entry before its first live agent step, or at its newest entry. */
async function forkOf(
  storage: Storage,
  harness: Harness,
  doc: Readonly<RunDocState>,
  session: string,
  reused: ReadonlySet<string>,
): Promise<{ fork: BranchFork } | { problem: string }> {
  const conversationId = doc.sessions[session];
  if (conversationId === undefined) return { problem: `Session "${session}" of the run has no conversation to fork` };
  // The first live agent step of the session: task IDs grow with creation, so the smallest is the first made.
  let first: TaskId | undefined;
  for (const [key, op] of Object.entries(doc.ops)) {
    if (op.kind !== "agent" || op.session !== session || reused.has(key)) continue;
    if (first === undefined || op.taskId < first) first = op.taskId;
  }
  let before: EntryId | undefined;
  if (first !== undefined) {
    // The step's first prompt carries the request ID its task input was submitted with; the fork ends before it.
    const input = await storage.submissionByRequest(conversationId, `agent-${first}-1`, BACKGROUND_CONTEXT);
    // A prompt that was placed keeps its entry also when its step ended without an answer (a time limit, a cancel, a
    // model error, an interrupted run): the fork must end before that attempt too. A queued input has no entry yet.
    const entry = input?.entry;
    // Entry IDs are positive integers, so the entry before this one is one less.
    if (entry === 1) return { problem: `Session "${session}" of the run starts at its live step; nothing to fork` };
    if (entry !== undefined) before = (entry - 1) as EntryId;
  }
  const page = await storage.scanEntries(
    { conversationId, order: "descending", ...(before === undefined ? {} : { maxEntryId: before }) },
    1,
    undefined,
    BACKGROUND_CONTEXT,
  );
  const newest = page.items[0];
  if (newest === undefined) return { problem: `Session "${session}" of the run has no entry to fork at` };
  const docSession = await harness.snapshot(SessionDoc, conversationId, BACKGROUND_CONTEXT);
  const environment = docSession?.environment ?? null;
  return {
    fork: {
      session,
      conversationId,
      at: newest.id,
      agent: docSession?.agent ?? null,
      tags: { ...(docSession?.tags ?? {}) },
      environment: isEnvironmentReference(environment) ? environment : null,
    },
  };
}
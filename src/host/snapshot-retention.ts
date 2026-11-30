// Retention of snapshot data: the window, pins, drops, discard after completion, the prune and the catalog copy. The
// catalog is an in-memory index built once in the background, so a capture costs no document read and a prune no scan.
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ConversationId, Cursor, Harness, Storage, TaskId, TaskRecord } from "@earendil-works/pi-durable";
import type { Workflow } from "../engine/context.ts";
import { appendEvents, type WorkflowEvent } from "../engine/events.ts";
import { RunDoc, type RunDocState } from "../engine/run-doc.ts";
import type { RunId, RunStatus } from "../engine/runs.ts";
import { runStatusOf } from "../engine/runs.ts";
import {
  DISCARD_SNAPSHOTS_KEY,
  emptySnapshotRecord,
  isSnapshotReference,
  restoreKey,
  SnapshotRecord,
  snapshotRemovalText,
  type SnapshotCapture,
  type SnapshotLock,
  type SnapshotMethod,
  type SnapshotRecordState,
  type SnapshotRemovalWhy,
} from "../engine/snapshots.ts";
import type { SnapshotData } from "./snapshots.ts";

const PAGE = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const CATALOG_VERSION = 1;
/** The catalog file is written at most this often after a change; a copy may lag a moment, and decides nothing. */
const CATALOG_DEBOUNCE_MS = 2_000;

/** One checkpoint of one workspace of one execution, as the durable record names it. */
export type SnapshotCheckpointRow = { key: string; method: SnapshotMethod; bytes: number; created: number };
export type SnapshotWorkspaceRow = { workspace: string; bytes: number; checkpoints: SnapshotCheckpointRow[] };
/** One execution's snapshot data: what it holds, whether it is pinned, and when and why it went. */
export type SnapshotExecutionRow = {
  execution: number;
  workflow: string;
  version: number;
  status: RunStatus;
  createdAt: number;
  endedAt: number | null;
  pinned: boolean;
  removedAt: number | null;
  removedWhy: SnapshotRemovalWhy | null;
  /** When the window removes it; null while it runs, is pinned or is already removed. */
  removalAt: number | null;
  bytes: number;
  workspaces: SnapshotWorkspaceRow[];
};
export type SnapshotList = { retentionDays: number; generatedAt: number; executions: SnapshotExecutionRow[] };
export type SnapshotResult =
  | { result: "ok"; pinned: boolean }
  | { result: "refused"; message: string }
  | { result: "not_found" };
export type SnapshotDropResult =
  | { result: "removed"; bytes: number }
  | { result: "no_snapshot_data" }
  | { result: "refused"; message: string }
  | { result: "not_found" };
export type SnapshotPruneReport = {
  dryRun: boolean;
  removed: { execution: number; why: SnapshotRemovalWhy; bytes: number }[];
  kept: { execution: number; removalAt: number }[];
  bytes: number;
};

/** What the HTTP API and the CLI ask about snapshot retention. */
export type SnapshotAdmin = {
  /** Pins one top-level run's data; a pinned execution is never removed by the window, a drop or a discard. */
  pin(id: RunId): Promise<SnapshotResult>;
  unpin(id: RunId): Promise<SnapshotResult>;
  /** Removes an ended, unpinned execution's data at once, unless a branch still needs it. */
  drop(id: RunId): Promise<SnapshotDropResult>;
  list(): Promise<SnapshotList>;
  prune(options?: { dryRun?: boolean }): Promise<SnapshotPruneReport>;
};

/** One execution's snapshot data and retention state, as the index and the catalog hold them. */
type ExecutionEntry = {
  id: number;
  workflow: string;
  version: number;
  status: RunStatus;
  createdAt: number;
  endedAt: number | null;
  record: SnapshotRecordState;
  references: SnapshotCapture[];
};

/** The host's retention: the admin calls, the background index, the open and daily prune and the two hooks. */
export type SnapshotRetention = {
  admin: SnapshotAdmin;
  /** Rebuilds the catalog index in the background, prunes once and schedules the next prune a day later. */
  start(): void;
  /** A checkpoint was stored: add it to the index without reading a document. */
  captured(executionId: number, captured: SnapshotCapture): void;
  /** A top-level run ended: refresh its entry and remove the data of a completed run marked for discard. */
  executionEnded(executionId: number): void;
  /** Stops the timer and writes a pending catalog copy. */
  close(): Promise<void>;
};

/** Builds one host's retention over its durable records and its snapshot store. */
export function createSnapshotRetention(options: {
  database: string;
  retentionDays: number;
  storage: Storage;
  harness: Harness;
  workflows: readonly Workflow[];
  data: SnapshotData;
  lock: SnapshotLock;
  now: () => number;
  report: (error: unknown) => void;
}): SnapshotRetention {
  const { storage, harness, data, lock, now, retentionDays } = options;
  const snapshotsDir = `${options.database}.snapshots`;
  const catalogFile = `${snapshotsDir}/catalog.json`;
  const kinds = [...new Set(options.workflows.map((workflow) => workflow.task.definition.name))];
  const windowMs = retentionDays * DAY_MS;
  const index = new Map<number, ExecutionEntry>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let catalogTimer: ReturnType<typeof setTimeout> | undefined;
  let catalogWriting: Promise<void> | undefined;
  let catalogDirty = false;
  let closed = false;
  /** The index is complete only after a build that ran to its end: nothing answers from a partial index. */
  let built = false;
  let buildTail: Promise<void> | undefined;
  /** Work close() must not leave running: the build, every prune and every discard. */
  const running = new Set<Promise<unknown>>();
  const track = <Value>(work: Promise<Value>): Promise<Value> => {
    running.add(work);
    void work.finally(() => running.delete(work)).catch(() => undefined);
    return work;
  };
  /** The in-flight first read of an execution, with the references that arrived while it ran. */
  const firstReads = new Map<number, Promise<void>>();
  const pendingRefs = new Map<number, SnapshotCapture[]>();

  const recordOf = async (executionId: number): Promise<SnapshotRecordState> =>
    (await harness.snapshot(SnapshotRecord, String(executionId), BACKGROUND_CONTEXT)) ?? emptySnapshotRecord();

  /** One reference per workspace and key, the newest kept: the same key can appear in a parent's and a child's document. */
  const mergeReference = (references: SnapshotCapture[], next: SnapshotCapture): SnapshotCapture[] => [
    ...references.filter((reference) => reference.workspace !== next.workspace || reference.key !== next.key),
    next,
  ];

  /** The checkpoints one run document holds: its own, never a reused one and never a restore step's value. */
  const referencesOf = (doc: Readonly<RunDocState>): SnapshotCapture[] => {
    const found: SnapshotCapture[] = [];
    for (const [key, state] of Object.entries(doc.steps)) {
      if (state.status !== "done" || state.checkpoint !== true || state.reusedFrom !== undefined) continue;
      if (!isSnapshotReference(state.value)) continue;
      found.push({ workspace: state.value.workspace, key, method: state.value.method, bytes: state.value.bytes, created: state.finishedAt });
    }
    return found;
  };

  const entryFor = (record: TaskRecord<JsonValue, JsonValue, unknown>, doc: Readonly<RunDocState>): ExecutionEntry => ({
    id: record.id,
    workflow: doc.workflow,
    version: doc.version,
    status: runStatusOf(record),
    createdAt: doc.createdAt,
    endedAt: record.endedAt ?? doc.endedAt,
    record: emptySnapshotRecord(),
    references: [],
  });

  /** Reads one execution's top-level run task and document, or nothing when this id is not one. */
  const readExecution = async (
    executionId: number,
  ): Promise<{ task: TaskRecord<JsonValue, JsonValue, unknown>; doc: Readonly<RunDocState> } | undefined> => {
    const task = await harness.getTask(executionId as TaskId, BACKGROUND_CONTEXT);
    if (task === undefined) return undefined;
    const doc = await harness.snapshot(RunDoc, task.conversationId, String(executionId), BACKGROUND_CONTEXT);
    if (doc === undefined) return undefined;
    return { task, doc };
  };

  /** The index entry of one execution, read once when the index does not hold it yet. */
  const ensureEntry = async (executionId: number): Promise<ExecutionEntry | undefined> => {
    const known = index.get(executionId);
    if (known !== undefined) return known;
    const execution = await readExecution(executionId);
    if (execution === undefined) return undefined;
    const entry = entryFor(execution.task, execution.doc);
    // A child run's checkpoints belong to its execution.
    for (const other of await runDocsOf(execution.task.conversationId, executionId)) {
      for (const reference of referencesOf(other)) entry.references = mergeReference(entry.references, reference);
    }
    entry.record = await recordOf(executionId);
    if (entry.references.length === 0 && !entry.record.pinned && entry.record.removedAt === null) return undefined;
    index.set(executionId, entry);
    return entry;
  };

  /** Builds the index from every run document; false when a close stopped it between pages. */
  const build = async (): Promise<boolean> => {
    for (const kind of kinds) {
      let cursor: Cursor | undefined;
      do {
        // A closing host does not need the rest of the index; the next open builds it again.
        if (closed) return false;
        const page = await storage.scanTasks({ kind, order: "ascending" }, PAGE, cursor, BACKGROUND_CONTEXT);
        for (const task of page.items) {
          const doc = await harness.snapshot(RunDoc, task.conversationId, String(task.id), BACKGROUND_CONTEXT);
          // A child run's checkpoints belong to its execution; its document adds them below.
          if (doc === undefined || doc.parentRunId !== null) continue;
          if (closed) return false;
          const entry = entryFor(task, doc);
          for (const other of await runDocsOf(task.conversationId, doc.executionId)) {
            for (const reference of referencesOf(other)) entry.references = mergeReference(entry.references, reference);
          }
          entry.record = await recordOf(entry.id);
          // A capture, a pin or an end may have refreshed this execution while the pass read an older document: keep
          // that state and only merge what the older read adds, its references.
          const existing = index.get(entry.id);
          if (existing === undefined) {
            if (entry.references.length > 0 || entry.record.pinned || entry.record.removedAt !== null) index.set(entry.id, entry);
            continue;
          }
          for (const reference of entry.references) existing.references = mergeReference(existing.references, reference);
        }
        cursor = page.next;
      } while (cursor !== undefined);
    }
    return true;
  };

  /** One build attempt, with the stale catalog copies of a crash first (they could race a write). */
  const buildOnce = async (): Promise<void> => {
    const entries = await readdir(snapshotsDir).catch(() => [] as string[]);
    for (const name of entries) {
      if (name.startsWith("catalog.json.") && name.endsWith(".tmp")) await rm(`${snapshotsDir}/${name}`, { force: true });
    }
    if (await build()) built = true;
  };

  /** Waits for the complete index, building it now; a failed attempt is reported and retried on the next call. */
  const ensureBuilt = async (): Promise<void> => {
    if (built) return;
    if (buildTail === undefined) {
      const attempt = buildOnce();
      buildTail = attempt;
      void attempt.finally(() => { buildTail = undefined; }).catch(() => undefined);
    }
    await buildTail;
  };

  /** Every run document of one execution in its conversation. */
  const runDocsOf = async (conversationId: ConversationId, executionId: number): Promise<Readonly<RunDocState>[]> => {
    const docs: Readonly<RunDocState>[] = [];
    let cursor: Cursor | undefined;
    do {
      const page = await storage.scanTasks({ conversationId, order: "ascending" }, PAGE, cursor, BACKGROUND_CONTEXT);
      for (const task of page.items) {
        const doc = await harness.snapshot(RunDoc, task.conversationId, String(task.id), BACKGROUND_CONTEXT);
        if (doc !== undefined && doc.executionId === executionId) docs.push(doc);
      }
      cursor = page.next;
    } while (cursor !== undefined);
    return docs;
  };

  /** The catalog rows of the index. */
  const rows = (): SnapshotExecutionRow[] => {
    const found: SnapshotExecutionRow[] = [];
    for (const entry of index.values()) {
      if (entry.references.length === 0 && !entry.record.pinned && entry.record.removedAt === null) continue;
      const removalAt =
        entry.record.removedAt !== null || entry.record.pinned || entry.endedAt === null ||
          entry.status === "running" || entry.status === "waiting"
          ? null
          : entry.endedAt + windowMs;
      const workspaces = new Map<string, SnapshotWorkspaceRow>();
      for (const reference of entry.references) {
        let workspace = workspaces.get(reference.workspace);
        if (workspace === undefined) {
          workspace = { workspace: reference.workspace, bytes: 0, checkpoints: [] };
          workspaces.set(reference.workspace, workspace);
        }
        workspace.bytes += reference.bytes;
        workspace.checkpoints.push({ key: reference.key, method: reference.method, bytes: reference.bytes, created: reference.created });
      }
      const listed = [...workspaces.values()].sort((left, right) => left.workspace.localeCompare(right.workspace));
      for (const workspace of listed) workspace.checkpoints.sort((left, right) => left.created - right.created);
      found.push({
        execution: entry.id,
        workflow: entry.workflow,
        version: entry.version,
        status: entry.status,
        createdAt: entry.createdAt,
        endedAt: entry.endedAt,
        pinned: entry.record.pinned,
        removedAt: entry.record.removedAt,
        removedWhy: entry.record.removedWhy,
        removalAt,
        bytes: listed.reduce((sum, workspace) => sum + workspace.bytes, 0),
        workspaces: listed,
      });
    }
    return found.sort((left, right) => left.execution - right.execution);
  };

  const list = (): SnapshotList => ({ retentionDays, generatedAt: now(), executions: rows() });

  /** Writes `<database>.snapshots/catalog.json` from the index, through a temporary name and a rename. */
  const writeCatalog = async (): Promise<void> => {
    const catalog = { version: CATALOG_VERSION, ...list() };
    await mkdir(snapshotsDir, { recursive: true, mode: 0o700 });
    const staged = `${catalogFile}.${String(process.pid)}.${String(now())}.tmp`;
    await writeFile(staged, `${JSON.stringify(catalog, null, 2)}\n`, { mode: 0o600 });
    await rename(staged, catalogFile);
    catalogDirty = false;
  };

  /** Writes the catalog file at most once every few seconds, never twice at a time. */
  const scheduleCatalog = (): void => {
    catalogDirty = true;
    if (closed || catalogTimer !== undefined) return;
    catalogTimer = setTimeout(() => {
      catalogTimer = undefined;
      catalogWriting = writeCatalog()
        .catch(options.report)
        .finally(() => {
          catalogWriting = undefined;
        });
    }, CATALOG_DEBOUNCE_MS);
    catalogTimer.unref?.();
  };

  /** Whether a live branch of this execution still has a restore from it that is not done. */
  const branchNeeds = async (executionId: number, record: SnapshotRecordState): Promise<boolean> => {
    for (const branchId of Object.keys(record.pendingRestores)) {
      const id = Number(branchId);
      if (!Number.isInteger(id)) continue;
      const task = await harness.getTask(id as TaskId, BACKGROUND_CONTEXT);
      // A branch that ended no longer protects its source, whether or not its restore finished.
      if (task === undefined || task.state.status === "terminal") continue;
      const doc = await harness.snapshot(RunDoc, task.conversationId, branchId, BACKGROUND_CONTEXT);
      if (doc === undefined) continue;
      for (const [workspace, restore] of Object.entries(doc.restores ?? {})) {
        if (restore.sourceRun !== executionId) continue;
        if (doc.steps[restoreKey(workspace)]?.status !== "done") return true;
      }
    }
    return false;
  };

  /** Whether any workspace of one execution has no data left; a workspace this host no longer configures counts as there. */
  const anyDataGone = async (executionId: number, references: readonly SnapshotCapture[]): Promise<boolean> => {
    for (const workspace of new Set(references.map((reference) => reference.workspace))) {
      if (data.methodOf(workspace) === undefined) continue;
      if (!(await data.has(workspace, executionId))) return true;
    }
    return false;
  };

  /** Deletes one execution's data and records the removal with its event; called while holding the lock. */
  const removeOne = async (
    executionId: number,
    task: TaskRecord<JsonValue, JsonValue, unknown>,
    references: readonly SnapshotCapture[],
    why: SnapshotRemovalWhy,
  ): Promise<number> => {
    const bytes = references.reduce((sum, reference) => sum + reference.bytes, 0);
    const workspaces = [...new Set(references.map((reference) => reference.workspace))];
    for (const workspace of workspaces) {
      // A workspace this host does not configure now cannot be looked for; a failure stops this removal, unrecorded.
      if (data.methodOf(workspace) === undefined) continue;
      await data.remove(workspace, executionId);
    }
    const at = now();
    const event: WorkflowEvent = { at, runId: executionId, type: "snapshots.removed", why, bytes };
    await harness.commit(async (tx) => {
      const record = await tx.doc(SnapshotRecord, String(executionId), emptySnapshotRecord());
      if (record.removedAt === null) {
        record.removedAt = at;
        record.removedWhy = why;
      }
      record.removalPending = null;
      await appendEvents(tx, task.conversationId, [event]);
    }, BACKGROUND_CONTEXT);
    return bytes;
  };

  type Removal =
    | { kind: "removed"; bytes: number; why: SnapshotRemovalWhy }
    | { kind: "kept"; reason: "pinned" | "status" | "branch" | "window"; message: string; removalAt?: number }
    | { kind: "no_data" };

  /**
   * Re-reads everything a pass may have missed and removes one execution when it is allowed: called while holding the
   * lock, so a branch start, a pin or a capture cannot slip between the check and the removal.
   */
  const removeIfAllowed = async (
    executionId: number,
    why: "window" | "drop" | "discard",
    childAllowed: boolean,
  ): Promise<Removal> => {
    const execution = await readExecution(executionId);
    if (execution === undefined) return { kind: "no_data" };
    const { task, doc } = execution;
    if (!childAllowed && doc.parentRunId !== null) return { kind: "kept", reason: "status", message: `Run ${executionId} is a child run` };
    const record = await recordOf(executionId);
    if (record.removedAt !== null) return { kind: "no_data" };
    const references = index.get(executionId)?.references ?? [];
    if (references.length === 0) return { kind: "no_data" };
    // A pin, a live restore and a run that has not ended win over every removal, a started one included.
    const status = runStatusOf(task);
    const protection =
      record.pinned
        ? { reason: "pinned" as const, message: `Run ${executionId} is pinned; unpin it first` }
        : status === "running" || status === "waiting"
          ? { reason: "status" as const, message: `Run ${executionId} is ${status}; only an ended run can lose its data` }
          : (await branchNeeds(executionId, record))
            ? {
                reason: "branch" as const,
                message: `Run ${executionId} has a branch that has not finished its restore, so its data is still needed`,
              }
            : undefined;
    if (protection !== undefined) {
      if (record.removalPending !== null) {
        // A removal that already deleted part of the data cannot be abandoned; otherwise it never deleted anything.
        if (await anyDataGone(executionId, references)) {
          return {
            kind: "kept",
            reason: protection.reason,
            message: `${protection.message}; its snapshot data was partly removed (${record.removalPending}) and that removal must finish`,
          };
        }
        await harness.commit(async (tx) => {
          const record_ = await tx.doc(SnapshotRecord, String(executionId), emptySnapshotRecord());
          record_.removalPending = null;
        }, BACKGROUND_CONTEXT);
      }
      return { kind: "kept", ...protection };
    }
    let finalWhy: SnapshotRemovalWhy = record.removalPending ?? why;
    if (record.removalPending === null) {
      // missing is for data that went without a removal: when one was started, its own reason stands.
      if (await anyDataGone(executionId, references)) finalWhy = "missing";
      else if (why === "window") {
        if (task.endedAt === null && doc.endedAt === null) return { kind: "no_data" };
        const endedAt = task.endedAt ?? doc.endedAt ?? now();
        if (now() < endedAt + windowMs) {
          return { kind: "kept", reason: "window", message: `Run ${executionId} is inside the window`, removalAt: endedAt + windowMs };
        }
      }
      // Written before the data goes, so a retry after a partial removal records the same reason.
      await harness.commit(async (tx) => {
        const pending = await tx.doc(SnapshotRecord, String(executionId), emptySnapshotRecord());
        pending.removalPending = finalWhy;
      }, BACKGROUND_CONTEXT);
    }
    const bytes = await removeOne(executionId, task, references, finalWhy);
    const entry = index.get(executionId);
    if (entry !== undefined) entry.record = { ...entry.record, removedAt: now(), removedWhy: finalWhy };
    scheduleCatalog();
    return { kind: "removed", bytes, why: finalWhy };
  };

  /**
   * What a dry run says about one indexed execution, without touching anything: the same protection order the real
   * prune uses, so a run it leaves out is one the real prune refuses too.
   */
  const decide = async (
    entry: ExecutionEntry,
  ): Promise<{ kind: "removed"; why: SnapshotRemovalWhy } | { kind: "kept"; removalAt: number } | undefined> => {
    // The task and the record are re-read, so a pin, an end or a branch started after the build still counts.
    const execution = await readExecution(entry.id);
    if (execution === undefined) return undefined;
    const { task, doc } = execution;
    const record = await recordOf(entry.id);
    if (record.removedAt !== null || record.pinned) return undefined;
    const status = runStatusOf(task);
    if (status === "running" || status === "waiting") return undefined;
    if (await branchNeeds(entry.id, record)) return undefined;
    if (record.removalPending !== null) return { kind: "removed", why: record.removalPending };
    if (await anyDataGone(entry.id, entry.references)) return { kind: "removed", why: "missing" };
    const endedAt = task.endedAt ?? doc.endedAt;
    if (endedAt === null) return undefined;
    if (now() < endedAt + windowMs) return { kind: "kept", removalAt: endedAt + windowMs };
    return { kind: "removed", why: "window" };
  };

  const pruneNow = async (dryRun: boolean): Promise<SnapshotPruneReport> => {
    // Nothing is decided from an index that is still being built.
    await ensureBuilt();
    const report: SnapshotPruneReport = { dryRun, removed: [], kept: [], bytes: 0 };
    // The decision comes from the index; each removal re-checks under the lock, so the pass holds it briefly.
    for (const entry of [...index.values()]) {
      if (closed) break;
      if (entry.references.length === 0) continue;
      if (dryRun) {
        const decision = await decide(entry);
        if (decision === undefined) continue;
        if (decision.kind === "kept") report.kept.push({ execution: entry.id, removalAt: decision.removalAt });
        else {
          report.removed.push({ execution: entry.id, why: decision.why, bytes: entry.references.reduce((sum, r) => sum + r.bytes, 0) });
          report.bytes += entry.references.reduce((sum, r) => sum + r.bytes, 0);
        }
        continue;
      }
      try {
        const outcome = await lock(() => removeIfAllowed(entry.id, "window", true));
        if (outcome.kind === "removed") {
          report.removed.push({ execution: entry.id, why: outcome.why, bytes: outcome.bytes });
          report.bytes += outcome.bytes;
        } else if (outcome.kind === "kept" && outcome.reason === "window" && outcome.removalAt !== undefined) {
          // Pinned and restoring runs are not listed as kept, exactly as a dry run leaves them out.
          report.kept.push({ execution: entry.id, removalAt: outcome.removalAt });
        }
      } catch (error) {
        // A failed removal records nothing and does not stop the pass; the next prune retries it.
        options.report(error);
      }
    }
    // A pass that a close stopped leaves the sweep to the next open.
    if (!dryRun && !closed) {
      // Every workspace's store is swept once per pass, under the lock, for what a crashed capture or drop left.
      await lock(async () => {
        for (const workspace of data.workspaces()) {
          try {
            await data.sweep(workspace);
          } catch (error) {
            options.report(error);
          }
        }
      });
      scheduleCatalog();
    }
    return report;
  };

  const admin: SnapshotAdmin = {
    async pin(id) {
      return setPinned(id, true);
    },
    async unpin(id) {
      return setPinned(id, false);
    },
    async drop(id) {
      await ensureBuilt();
      const execution = await readExecution(id);
      if (execution === undefined) return { result: "not_found" } as const;
      if (execution.doc.parentRunId !== null) {
        return { result: "refused", message: `Run ${id} is a child run; drop its execution's data` } as const;
      }
      const entry = index.get(id);
      if (entry === undefined || entry.references.length === 0) return { result: "no_snapshot_data" } as const;
      const outcome = await track(lock(() => removeIfAllowed(id, "drop", false)));
      if (outcome.kind === "removed") return { result: "removed", bytes: outcome.bytes } as const;
      if (outcome.kind === "kept") return { result: "refused", message: outcome.message } as const;
      return { result: "no_snapshot_data" } as const;
    },
    async list() {
      await ensureBuilt();
      return list();
    },
    async prune(pruneOptions) {
      await ensureBuilt();
      return track(pruneNow(pruneOptions?.dryRun === true));
    },
  };

  /** Sets the pin of one top-level run and updates the index and the catalog copy. */
  const setPinned = async (id: RunId, pinned: boolean): Promise<SnapshotResult> =>
    lock(async () => {
      const execution = await readExecution(id);
      if (execution === undefined) return { result: "not_found" } as const;
      if (execution.doc.parentRunId !== null) {
        return { result: "refused", message: `Run ${id} is a child run; pin its execution` } as const;
      }
      await harness.commit(async (tx) => {
        const record = await tx.doc(SnapshotRecord, String(id), emptySnapshotRecord());
        record.pinned = pinned;
      }, BACKGROUND_CONTEXT);
      const entry = await ensureEntry(id);
      if (entry !== undefined) entry.record = { ...entry.record, pinned };
      scheduleCatalog();
      return { result: "ok", pinned } as const;
    });

  /** Adds one captured checkpoint to the index, without reading a document when the execution is known. */
  const captured = (executionId: number, capturedRef: SnapshotCapture): void => {
    if (closed) return;
    // A reference that arrives while the first read of this execution runs merges into that same entry.
    pendingRefs.set(executionId, [...(pendingRefs.get(executionId) ?? []), capturedRef]);
    const known = index.get(executionId);
    if (known !== undefined) {
      known.references = mergeReference(known.references, capturedRef);
      pendingRefs.delete(executionId);
      scheduleCatalog();
      return;
    }
    if (firstReads.has(executionId)) return;
    // The first checkpoint of an execution not seen at open: one task and every run document of the execution, once.
    const read = readExecution(executionId)
      .then(async (execution) => {
        if (execution === undefined) return;
        // The background build may have added this execution while the documents were read.
        const entry = index.get(executionId) ?? entryFor(execution.task, execution.doc);
        if (!index.has(executionId)) {
          for (const other of await runDocsOf(execution.task.conversationId, executionId)) {
            for (const reference of referencesOf(other)) entry.references = mergeReference(entry.references, reference);
          }
          entry.record = await recordOf(executionId);
          index.set(executionId, entry);
        }
        // No await between draining the pending references and removing them, so none can slip past.
        for (;;) {
          for (const reference of pendingRefs.get(executionId) ?? []) {
            entry.references = mergeReference(entry.references, reference);
          }
          pendingRefs.delete(executionId);
          if (!pendingRefs.has(executionId)) break;
        }
        scheduleCatalog();
      })
      .catch(options.report)
      .finally(() => {
        firstReads.delete(executionId);
      });
    firstReads.set(executionId, read);
    track(read);
  };

  /** Refreshes one execution's index entry from its task and document, then removes its data if it discarded it. */
  const executionEnded = (executionId: number): void => {
    if (closed) return;
    track((async () => {
      const execution = await readExecution(executionId);
      if (execution === undefined) return;
      const entry = await ensureEntry(executionId);
      if (entry !== undefined) {
        entry.status = runStatusOf(execution.task);
        entry.endedAt = execution.task.endedAt ?? execution.doc.endedAt;
        scheduleCatalog();
      }
      if (execution.doc.steps[DISCARD_SNAPSHOTS_KEY]?.status !== "done") return;
      // A failed or cancelled run keeps its data: it is the one most likely to be branched.
      if (runStatusOf(execution.task) !== "completed") return;
      // A pin wins: the window applies later.
      await lock(() => removeIfAllowed(executionId, "discard", true));
    })().catch(options.report));
  };

  return {
    admin,
    start() {
      // In the background, so opening does not wait. Anything that answers builds the index if it is not complete
      // (`ensureBuilt`); a failed attempt is reported and retried by the next caller. close() stops it between pages.
      track(
        (async () => {
          await ensureBuilt();
          if (closed) return;
          scheduleCatalog();
          await pruneNow(false);
        })().catch(options.report),
      );
      timer = setInterval(() => {
        if (closed) return;
        track(pruneNow(false).catch(options.report));
      }, DAY_MS);
      // A daily timer must not keep the process alive on its own.
      timer.unref?.();
    },
    captured,
    executionEnded,
    async close() {
      // No new build, prune or discard starts; one under way finishes (a prune stops between executions).
      closed = true;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      await Promise.allSettled([...running]);
      if (catalogTimer !== undefined) {
        clearTimeout(catalogTimer);
        catalogTimer = undefined;
      }
      await catalogWriting;
      if (catalogDirty) await writeCatalog().catch(options.report);
    },
  };
}

// The engine side of workspace snapshots: the reference a directory checkpoint stores, and what a host must offer.
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDocFamily } from "@earendil-works/pi-durable";
import type { WorkspaceHandle } from "./environments.ts";

/** A workspace name names a folder in the host's snapshot store, so it may never leave it. */
export const SNAPSHOT_WORKSPACE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The method a workspace is snapshotted with. */
export type SnapshotMethod = "git" | "chunks";

/** A chunks checkpoint's manifest names at most this many bytes of one file, so a chunk's copy stays small. */
export const SNAPSHOT_CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * A git directory checkpoint, far below the 256 KiB value bound: the commit objects, their trees, the HEAD facts and
 * the size of the bundle the capture copied out. It holds no credential: `origin` has no user or password.
 */
export type GitSnapshotReference = {
  method: "git";
  workspace: string;
  /** The checkpoint commit: its tree is the working tree the agent could see. */
  commit: string;
  /** The tree of `commit`; ignored files are left out and `forceInclude` paths are in. */
  tree: string;
  /** A commit whose tree is the staging area; a tree of its own would not travel in a bundle of the checkpoint. */
  indexCommit: string;
  /** The tree of `indexCommit`: what `git status` compares the index against. */
  index: string;
  /** The commit HEAD named, or null for a repository without a commit. */
  head: string | null;
  /** The branch HEAD was on, or null when it was detached. */
  branch: string | null;
  /** The origin URL without user or password, or null when there is no remote. */
  origin: string | null;
  /** The size of the bundle the capture copied into the host store. */
  bytes: number;
};

/** A chunks checkpoint: the content-addressed manifest of one workspace in the host store. */
export type ChunkSnapshotReference = {
  method: "chunks";
  workspace: string;
  /** The SHA-256 of the manifest file, as stored. */
  manifest: string;
  /** How many regular files the manifest lists. */
  files: number;
  /** The total size of those files. */
  bytes: number;
};

export type SnapshotReference = GitSnapshotReference | ChunkSnapshotReference;

/** What `openHost({ snapshots })` takes for one workspace with the git method; `path` and the lists are optional. */
export type GitSnapshotOptions = {
  readonly method: "git";
  /** The repository root inside the workspace; `/workspace` by default. */
  readonly path?: string;
  /** A checkpoint whose bundle is larger fails with a message. */
  readonly maxBytes: number;
  /** Ignored paths to keep anyway; relative to `path`, without `..`. */
  readonly forceInclude?: readonly string[];
  /** The argv run in `path` after a restore, for example a dependency install. */
  readonly onRestore?: readonly string[];
};

/** What `openHost({ snapshots })` takes for one workspace with the chunks method; `path` and the lists are optional. */
export type ChunkSnapshotOptions = {
  readonly method: "chunks";
  /** The directory to snapshot inside the workspace; `/workspace` by default. */
  readonly path?: string;
  /** The checkpoint fails when the files it would store are larger than this. */
  readonly maxBytes: number;
  /** Relative paths to leave out: `name` or `name/**`, without `..`. */
  readonly exclude?: readonly string[];
  /** The argv run in `path` after a restore. */
  readonly onRestore?: readonly string[];
};

export type SnapshotOptions = GitSnapshotOptions | ChunkSnapshotOptions;

/** One workspace's git settings after `openHost` filled the defaults. */
export type GitSnapshotConfig = {
  readonly method: "git";
  readonly path: string;
  readonly maxBytes: number;
  readonly forceInclude: readonly string[];
  readonly onRestore: readonly string[];
};

/** One workspace's chunks settings after `openHost` filled the defaults. */
export type ChunkSnapshotConfig = {
  readonly method: "chunks";
  readonly path: string;
  readonly maxBytes: number;
  readonly exclude: readonly string[];
  readonly onRestore: readonly string[];
};

export type SnapshotConfig = GitSnapshotConfig | ChunkSnapshotConfig;

/** What every capture is told, whatever its method. */
export type CreateSnapshotOptions = {
  workspace: string;
  /** The execution the checkpoint belongs to; it names the checkpoint's data in the store. */
  executionId: number;
  key: string;
  /** The commit of the newest earlier checkpoint of this workspace in this run, for an incremental git bundle. */
  previous?: string;
  handle: WorkspaceHandle;
  signal: AbortSignal;
};

/** What every restore is told, whatever its method. */
export type RestoreSnapshotOptions = {
  workspace: string;
  /** The execution and key of the checkpoint whose data the store keeps. */
  sourceRun: number;
  key: string;
  handle: WorkspaceHandle;
  signal: AbortSignal;
};

/** The git method's store, as the engine calls it. */
export type GitSnapshotStore = {
  create(options: CreateSnapshotOptions & { config: GitSnapshotConfig }): Promise<GitSnapshotReference>;
  restore(
    options: RestoreSnapshotOptions & { config: GitSnapshotConfig; reference: GitSnapshotReference },
  ): Promise<void>;
};

/** The chunks method's store, as the engine calls it. */
export type ChunkSnapshotStore = {
  create(options: CreateSnapshotOptions & { config: ChunkSnapshotConfig }): Promise<ChunkSnapshotReference>;
  restore(
    options: RestoreSnapshotOptions & { config: ChunkSnapshotConfig; reference: ChunkSnapshotReference },
  ): Promise<void>;
};

/** What a host gives the engine for directory snapshots: the settings of every workspace and one store per method. */
export type SnapshotStore = {
  /** The settings of one workspace, or undefined when the host snapshots no such workspace. */
  configOf(workspace: string): SnapshotConfig | undefined;
  /** Whether the store still holds data of one execution in one workspace; a host that snapshots it no longer says yes. */
  hasData(workspace: string, executionId: number): Promise<boolean>;
  /** The git method's store, when the host configures any workspace with it. */
  readonly git?: GitSnapshotStore;
  /** The chunks method's store, when the host configures any workspace with it. */
  readonly chunks?: ChunkSnapshotStore;
};

/** One in-process lock around every change to a host's snapshot store: captures, restores, drops and prunes. */
export type SnapshotLock = <T>(work: () => Promise<T>) => Promise<T>;

/** What one stored directory checkpoint holds, as the host's catalog knows it. */
export type SnapshotCapture = {
  workspace: string;
  key: string;
  method: SnapshotMethod;
  bytes: number;
  created: number;
};

/** Why an execution's snapshot data was removed; `missing` means it was not there when a prune looked. */
export type SnapshotRemovalWhy = "window" | "drop" | "discard" | "missing";

/**
 * The durable per-execution record of snapshot retention: a pin, the branches that still claim a restore from this
 * execution, and, once the data is gone, when and why.
 */
export type SnapshotRecordState = {
  /** Pinned data is never removed by the window, a drop or a prune. */
  pinned: boolean;
  /** The branch run ids whose restore names this execution; a branch adds its id in the commit that starts it. */
  pendingRestores: Record<string, true>;
  /** The reason a removal was started for, written before any data goes, so a retry records the same reason. */
  removalPending: SnapshotRemovalWhy | null;
  removedAt: number | null;
  removedWhy: SnapshotRemovalWhy | null;
};

/** A fresh retention record: unpinned, no pending restore, no removal started, its data present. */
export function emptySnapshotRecord(): SnapshotRecordState {
  return { pinned: false, pendingRestores: {}, removalPending: null, removedAt: null, removedWhy: null };
}

/** One document per execution, in the database's root session. */
export const SnapshotRecord = defineDocFamily<SnapshotRecordState, SnapshotRecordState>({
  kind: "wf.snapshot-record",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => false,
});

/** The line `show` prints for removed data, and, with `was`, the sentence a refused branch uses. */
export function snapshotRemovalText(record: SnapshotRecordState, was = false): string {
  const at = record.removedAt === null ? "an unknown date" : new Date(record.removedAt).toISOString();
  return `${was ? "snapshot data was removed" : "snapshot data removed"} on ${at} (${record.removedWhy ?? "unknown"})`;
}

/** The reserved key of the engine operation that marks an execution for discarding its snapshot data on completion. */
export const DISCARD_SNAPSHOTS_KEY = "wf:discard-snapshots";

/** The reserved key of the engine step that restores one workspace of a branch, before its first live operation. */
export function restoreKey(workspace: string): string {
  return `wf:restore:${workspace}`;
}

/** Whether an operation key belongs to the restore machinery and never to workflow code. */
export function isRestoreKey(key: string): boolean {
  return key.startsWith("wf:restore:");
}

/** The workspace name an environment reference names, if it names one the snapshot store can keep. */
export function workspaceOf(reference: JsonValue): string | undefined {
  if (typeof reference !== "object" || reference === null || Array.isArray(reference)) return undefined;
  const workspace = reference["workspace"];
  return typeof workspace === "string" && SNAPSHOT_WORKSPACE_NAME.test(workspace) ? workspace : undefined;
}

/** Whether a stored step value is the reference of a directory checkpoint, of either method. */
export function isSnapshotReference(value: JsonValue): value is SnapshotReference {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as { readonly [key: string]: JsonValue }; // a stored JSON object
  if (typeof record["workspace"] !== "string" || typeof record["bytes"] !== "number") return false;
  if (record["method"] === "chunks") {
    return typeof record["manifest"] === "string" && typeof record["files"] === "number";
  }
  return record["method"] === "git" &&
    typeof record["commit"] === "string" &&
    typeof record["tree"] === "string" &&
    typeof record["indexCommit"] === "string" &&
    typeof record["index"] === "string" &&
    isStringOrNull(record["head"]) &&
    isStringOrNull(record["branch"]) &&
    isStringOrNull(record["origin"]);
}

function isStringOrNull(value: JsonValue | undefined): boolean {
  return value === null || typeof value === "string";
}

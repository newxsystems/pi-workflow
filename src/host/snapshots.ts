// The host's snapshot option checks, its resolved per-workspace settings, and the store of each method for the engine.
import { posix } from "node:path";
import {
  SNAPSHOT_WORKSPACE_NAME,
  type ChunkSnapshotConfig,
  type GitSnapshotConfig,
  type SnapshotConfig,
  type SnapshotMethod,
  type SnapshotOptions,
  type SnapshotStore,
} from "../engine/snapshots.ts";
import { chunkSnapshots } from "./chunk-snapshots.ts";
import { gitSnapshots } from "./git-snapshots.ts";
import { createSnapshotLock, type SnapshotLock } from "./snapshot-lock.ts";

const DEFAULT_PATH = "/workspace";

/** Refuses a `snapshots` option `openHost` cannot act on: only each method's documented fields and values pass. */
export function checkSnapshots(snapshots: Readonly<Record<string, SnapshotOptions>> | undefined): void {
  if (snapshots === undefined) return;
  if (typeof snapshots !== "object" || snapshots === null || Array.isArray(snapshots)) {
    throw new Error("openHost() needs snapshots to be an object of workspace names");
  }
  for (const [workspace, config] of Object.entries(snapshots)) {
    if (!SNAPSHOT_WORKSPACE_NAME.test(workspace)) {
      throw new Error(`snapshots names the workspace "${workspace}"; names match ${String(SNAPSHOT_WORKSPACE_NAME)}`);
    }
    if (typeof config !== "object" || config === null || Array.isArray(config)) {
      throw new Error(`snapshots "${workspace}" needs an object`);
    }
    const record = config as { readonly [key: string]: unknown }; // an option object the caller wrote
    const method = record["method"];
    if (method !== "git" && method !== "chunks") {
      throw new Error(`snapshots "${workspace}" needs method "git" or "chunks", not "${String(method)}"`);
    }
    const allowed =
      method === "git"
        ? ["method", "path", "maxBytes", "forceInclude", "onRestore"]
        : ["method", "path", "maxBytes", "exclude", "onRestore"];
    for (const key of Object.keys(record)) {
      if (allowed.includes(key)) continue;
      if (key === "forceInclude" || key === "exclude") {
        throw new Error(`snapshots "${workspace}" is the ${method} method, which has no "${key}"`);
      }
      throw new Error(`snapshots "${workspace}" has an unknown field "${key}"`);
    }
    if (record["path"] !== undefined) checkPath(workspace, record["path"]);
    const maxBytes = record["maxBytes"];
    if (typeof maxBytes !== "number" || !Number.isInteger(maxBytes) || maxBytes < 1) {
      throw new Error(`snapshots "${workspace}" needs maxBytes to be an integer of 1 or more`);
    }
    if (method === "git") {
      checkForceInclude(workspace, record["forceInclude"]);
    } else {
      checkExclude(workspace, record["exclude"]);
    }
    checkOnRestore(workspace, record["onRestore"]);
  }
}

/** A snapshot path is an absolute, normalized path inside the workspace, and never the root itself. */
function checkPath(workspace: string, value: unknown): void {
  const segments = typeof value === "string" ? value.split("/") : [];
  if (
    typeof value !== "string" ||
    !posix.isAbsolute(value) ||
    value === "/" ||
    value.endsWith("/") ||
    segments.some((part) => part === "." || part === "..") ||
    posix.normalize(value) !== value
  ) {
    throw new Error(`snapshots "${workspace}" needs an absolute, normalized path other than "/", not "${String(value)}"`);
  }
}

/** Git's `forceInclude` paths are relative and stay inside the workspace. */
function checkForceInclude(workspace: string, value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error(`snapshots "${workspace}" needs forceInclude to be a list`);
  for (const path of value) {
    if (typeof path !== "string" || path === "" || posix.isAbsolute(path) || path.split("/").includes("..")) {
      throw new Error(`snapshots "${workspace}" forceInclude needs relative paths without "..", not "${String(path)}"`);
    }
  }
}

/** A chunks `exclude` entry is a relative path, or a relative path followed by `/**` for everything below it. */
function checkExclude(workspace: string, value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error(`snapshots "${workspace}" needs exclude to be a list`);
  for (const entry of value) {
    if (typeof entry !== "string" || entry === "") {
      throw new Error(`snapshots "${workspace}" exclude needs non-empty relative paths`);
    }
    const path = entry.endsWith("/**") ? entry.slice(0, -3) : entry;
    if (
      path === "" ||
      posix.isAbsolute(path) ||
      path.endsWith("/") ||
      path.split("/").some((part) => part === "" || part === "." || part === ".." || /[*?[\]]/.test(part))
    ) {
      throw new Error(
        `snapshots "${workspace}" exclude takes a relative path or a relative path followed by "/**", not "${entry}"`,
      );
    }
  }
}

function checkOnRestore(workspace: string, value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error(`snapshots "${workspace}" needs onRestore to be an argv list`);
  for (const part of value) {
    if (typeof part !== "string" || part === "") {
      throw new Error(`snapshots "${workspace}" onRestore needs non-empty strings`);
    }
  }
}

/** The resolved settings of every workspace, with each method's defaults filled in. */
function resolveSnapshots(snapshots: Readonly<Record<string, SnapshotOptions>>): Map<string, SnapshotConfig> {
  const configs = new Map<string, SnapshotConfig>();
  for (const [workspace, config] of Object.entries(snapshots)) {
    if (config.method === "git") {
      const git: GitSnapshotConfig = {
        method: "git",
        path: config.path ?? DEFAULT_PATH,
        maxBytes: config.maxBytes,
        forceInclude: [...(config.forceInclude ?? [])],
        onRestore: [...(config.onRestore ?? [])],
      };
      configs.set(workspace, git);
    } else {
      const chunks: ChunkSnapshotConfig = {
        method: "chunks",
        path: config.path ?? DEFAULT_PATH,
        maxBytes: config.maxBytes,
        exclude: [...(config.exclude ?? [])],
        onRestore: [...(config.onRestore ?? [])],
      };
      configs.set(workspace, chunks);
    }
  }
  return configs;
}

/** The snapshot data behind the stores, for retention: where it is, whether it is there, and its removal. */
export type SnapshotData = {
  /** Every workspace this host configures. */
  workspaces(): readonly string[];
  /** The method of one workspace, or undefined when this host configures none. */
  methodOf(workspace: string): SnapshotMethod | undefined;
  /** Whether the store holds data of this execution in the workspace; an unconfigured workspace is not missing. */
  has(workspace: string, executionId: number): Promise<boolean>;
  /** Deletes the execution's data in the workspace: its references first, then the data they kept. */
  remove(workspace: string, executionId: number): Promise<void>;
  /** Removes the unreferenced data a crash left behind in the workspace's store. */
  sweep(workspace: string): Promise<void>;
};

/** What one host's snapshot configuration gives: the engine's store, the change lock and the data for retention. */
export type SnapshotHost = {
  store: SnapshotStore;
  lock: SnapshotLock;
  data: SnapshotData;
};

/** The store one host hands the engine, its lock, and the data retention needs. */
export function createSnapshots(options: {
  database: string;
  snapshots: Readonly<Record<string, SnapshotOptions>>;
}): SnapshotHost {
  const configs = resolveSnapshots(options.snapshots);
  const lock = createSnapshotLock();
  const hasGit = [...configs.values()].some((config) => config.method === "git");
  const hasChunks = [...configs.values()].some((config) => config.method === "chunks");
  const git = hasGit ? gitSnapshots({ database: options.database, lock }) : undefined;
  const chunks = hasChunks ? chunkSnapshots({ database: options.database, lock }) : undefined;
  const methodOf = (workspace: string): SnapshotMethod | undefined => configs.get(workspace)?.method;
  const data: SnapshotData = {
    workspaces: () => [...configs.keys()],
    methodOf,
    async has(workspace, executionId) {
      if (methodOf(workspace) === "git") return git === undefined ? true : git.hasData(executionId, workspace);
      if (methodOf(workspace) === "chunks") return chunks === undefined ? true : chunks.hasData(executionId, workspace);
      // A workspace this host no longer configures cannot be checked or removed; it is not reported as missing.
      return true;
    },
    async remove(workspace, executionId) {
      if (methodOf(workspace) === "git") await git?.removeData(executionId, workspace);
      else if (methodOf(workspace) === "chunks") await chunks?.removeData(executionId, workspace);
    },
    async sweep(workspace) {
      if (methodOf(workspace) === "git") await git?.sweep(workspace);
      else if (methodOf(workspace) === "chunks") await chunks?.sweep(workspace);
    },
  };
  return {
    store: {
      configOf: (workspace) => configs.get(workspace),
      hasData: (workspace, executionId) => data.has(workspace, executionId),
      ...(git === undefined ? {} : { git }),
      ...(chunks === undefined ? {} : { chunks }),
    },
    lock,
    data,
  };
}

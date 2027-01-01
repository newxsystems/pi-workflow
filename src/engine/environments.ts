// Environment kinds a session can attach: a plain JSON reference, a scope, a check, and the Durable environment it builds.
import type { JsonValue } from "@earendil-works/chord/json";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { Connection } from "@earendil-works/pi-env";

/** The plain JSON stored in a session document: a kind and whatever that kind needs, such as a cwd or workspace. */
export type EnvironmentReference = { readonly kind: string; readonly [key: string]: JsonValue };

/** What one created environment belongs to: this database, this execution and this session conversation. */
export type EnvironmentScope = {
  readonly databaseId: string;
  readonly executionId: number;
  readonly conversationId: ConversationId;
};

/** What a host gives an environment kind once, when it opens. */
export type EnvironmentView = {
  readonly databaseId: string;
  /** When the execution's run ended; undefined while it lives or when no such run exists. */
  executionEndedAt(executionId: number): Promise<number | undefined>;
  /** Whether the execution's run still lives; a missing run is not live. */
  executionLive(executionId: number): Promise<boolean>;
  /** Whether only the next message of a person wakes the execution. */
  executionRests(executionId: number): Promise<boolean>;
  report(error: unknown): void;
};

/** One workspace a host knows about; an environment kind fills this in for its containers and volumes. */
export type WorkspaceInfo = {
  executionId: number;
  workspace: string;
  image: string;
  state: "running" | "stopped" | "kept";
  /** Milliseconds since the container or volume was created. */
  ageMs: number;
  /** Whether its volume is kept after the execution ended. */
  kept: boolean;
};

/** The answer to `workspaces rm`: removed, refused while the execution lives, or nothing to remove. */
export type WorkspaceRemoval =
  | { result: "removed" }
  | { result: "refused"; message: string }
  | { result: "not_found" };

/** A bounded command result of a workspace handle, for host code in a step. */
export type WorkspaceCommandResult = {
  exitCode: number;
  output: string;
  /** Whether output was cut at the bound; the tail is missing then. */
  truncated: boolean;
};

/** How one workspace command runs: its folder inside the environment, and variables for it alone. */
export type WorkspaceCommandOptions = {
  cwd?: string;
  env?: Record<string, string>;
};

/** Host code's handle on the same environment a session's tools use, e.g. a container. */
export type WorkspaceHandle = {
  exec(argv: readonly string[], options?: WorkspaceCommandOptions): Promise<WorkspaceCommandResult>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string | Uint8Array): Promise<void>;
  copyIn(hostPath: string, path: string): Promise<void>;
  copyOut(path: string, hostPath: string): Promise<void>;
};

/** One environment kind supplied by a host. A second kind needs no change in the engine. */
export type EnvironmentDefinition = {
  readonly kind: string;
  /** Why the reference cannot be used, or undefined when it can. */
  check(reference: EnvironmentReference, scope: EnvironmentScope): Promise<string | undefined>;
  /** The Durable environment tools run in; called at each use from the stored reference. */
  create(reference: EnvironmentReference, scope: EnvironmentScope): ExecutionEnv | Promise<ExecutionEnv>;
  /** The pi-env connection of the same place, for MCP servers that run inside it. */
  connection?(reference: EnvironmentReference, scope: EnvironmentScope): Connection;
  /** The host variables a local command gets; environments without this keep their own command environment. */
  commandEnv?(reference: EnvironmentReference): Record<string, string>;
  /** Called once when a host opens, before runs resume; cleanup belongs here. */
  open?(view: EnvironmentView): Promise<void>;
  /** Called after an execution ended, in any way. Background removal belongs here. */
  released?(executionId: number): void | Promise<void>;
  /**
   * Called when only the next message of a person wakes a live execution, and has for some minutes. What runs for it may stop, and has to start again at
   * its next use; its files stay.
   */
  rest?(executionId: number): Promise<void>;
  /** Called once when a host closes; live containers must stay. */
  close?(): void | Promise<void>;
  /**
   * Whether every execution of this kind gets its own, initially empty workspace, named by the reference's `workspace`
   * field. Only such a kind can be captured by a directory checkpoint and restored by a branch.
   */
  readonly freshWorkspace?: boolean;
  /** Workspace listing, when this kind has workspaces. */
  listWorkspaces?(): Promise<WorkspaceInfo[]>;
  /** Removal of every workspace of one execution, refused while it lives. */
  removeWorkspace?(executionId: number): Promise<WorkspaceRemoval>;
};

/** Whether a stored JSON value has the shape of an environment reference. */
export function isEnvironmentReference(value: JsonValue): value is EnvironmentReference {
  return typeof value === "object" && value !== null && !Array.isArray(value) && typeof value.kind === "string";
}

/** JSON equality for references, independent of object property order. */
export function sameJson(left: JsonValue, right: JsonValue): boolean {
  if (left === right) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => sameJson(item, right[index] ?? null));
  }
  if (typeof left !== "object" || typeof right !== "object") return false;
  const leftEntries = Object.entries(left);
  const rightObject = right as { readonly [key: string]: JsonValue };
  if (leftEntries.length !== Object.keys(rightObject).length) return false;
  return leftEntries.every(([key, value]) => key in rightObject && sameJson(value, rightObject[key] ?? null));
}

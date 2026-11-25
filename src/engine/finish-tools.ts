// The finish tool of each open step schema: one extension per canonical schema, installed while an open step uses it.
import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineExtension,
  type Extension,
  type Registry,
  type TaskId,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { finishTool } from "./answer.ts";
import { schemaHash } from "./canonical-json.ts";

/** What one step's configuring commit selects: its finish extension and the tool it offers. */
export type DeclaredFinish = {
  readonly extension: Extension;
  readonly tool: ToolRegistration;
};

type InstalledFinish = {
  readonly extension: Extension;
  readonly tool: ToolRegistration;
  readonly users: Set<TaskId>;
};

/** The finish extensions of one open host, shared by equal schemas and released by their last open step. */
export class FinishExtensions {
  readonly #registry: Registry;
  readonly #byHash = new Map<string, InstalledFinish>();
  readonly #byTask = new Map<TaskId, string>();

  constructor(registry: Registry) {
    this.#registry = registry;
  }

  /** Retains a step's schema and returns its extension and tool; equal schemas share one extension. */
  adopt(taskId: TaskId, schema: JsonValue): DeclaredFinish {
    const hash = schemaHash(schema);
    const previous = this.#byTask.get(taskId);
    if (previous === hash) {
      const installed = this.#byHash.get(hash);
      if (installed !== undefined) return { extension: installed.extension, tool: installed.tool };
    } else if (previous !== undefined) {
      this.release(taskId);
    }
    let installed = this.#byHash.get(hash);
    if (installed === undefined) {
      const tool = finishTool(schema, hash);
      const extension = defineExtension({ name: `wf.finish.${hash}`, tools: [tool] });
      this.#registry.install(extension);
      installed = { extension, tool, users: new Set() };
      this.#byHash.set(hash, installed);
    }
    installed.users.add(taskId);
    this.#byTask.set(taskId, hash);
    return { extension: installed.extension, tool: installed.tool };
  }

  /** Releases a step; its extension is uninstalled when no other open step uses the schema. */
  release(taskId: TaskId): void {
    const hash = this.#byTask.get(taskId);
    if (hash === undefined) return;
    this.#byTask.delete(taskId);
    const installed = this.#byHash.get(hash);
    if (installed === undefined) return;
    installed.users.delete(taskId);
    if (installed.users.size > 0) return;
    this.#registry.uninstall(installed.extension);
    this.#byHash.delete(hash);
  }
}

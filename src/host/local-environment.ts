// The local environment kind: a starting folder, and a command environment that holds only the listed host names.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { defineExtension, type ToolRegistration } from "@earendil-works/pi-durable";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { sessionOf } from "../engine/session-doc.ts";
import { isEnvironmentReference, type EnvironmentDefinition } from "../engine/environments.ts";

/** Variables every local command gets from the host, before the names a host lists. */
export const LOCAL_COMMAND_ENV = ["PATH", "HOME", "USER", "SHELL", "LANG", "TMPDIR", "TERM"];

/** `localEnvironment({ env: ["LANG"] })`: a local execution environment and a command environment without secrets. */
export function localEnvironment(options?: { env?: readonly string[] }): EnvironmentDefinition {
  const extra = [...(options?.env ?? [])];
  return {
    kind: "local",
    async check(reference) {
      if (reference.kind !== "local") return `a local environment has kind "local", not "${reference.kind}"`;
      const cwd = reference["cwd"];
      if (typeof cwd !== "string" || !isAbsolute(cwd)) return "cwd must be an absolute path";
      try {
        const info = await stat(cwd);
        if (!info.isDirectory()) return `cwd ${cwd} is not a directory`;
      } catch {
        return `cwd ${cwd} does not exist`;
      }
      return undefined;
    },
    create(reference) {
      const cwd = reference["cwd"];
      if (typeof cwd !== "string" || !isAbsolute(cwd)) {
        throw new Error("The local environment cwd must be an absolute path");
      }
      return new NodeExecutionEnv({ cwd });
    },
    commandEnv(reference) {
      const env: Record<string, string> = {};
      for (const name of [...LOCAL_COMMAND_ENV, ...extra]) {
        const value = process.env[name];
        if (value !== undefined) env[name] = value;
      }
      return env;
    },
  };
}

/** Every environment tool extension; the bash tool drops the host environment for local sessions. */
export function createEnvironmentTools(
  environments: ReadonlyMap<string, EnvironmentDefinition>,
): ReturnType<typeof defineExtension> {
  const bash = createBashTool({
    prepare: async (execution, api, context) => {
      const session = await sessionOf(api, context);
      const reference = session?.environment;
      if (reference === undefined || !isEnvironmentReference(reference)) return;
      const definition = environments.get(reference.kind);
      if (definition?.commandEnv === undefined) return;
      execution.inheritEnv = false;
      execution.env = definition.commandEnv(reference);
    },
  });
  const tools: ToolRegistration[] = [createReadTool(), createWriteTool(), createEditTool(), bash];
  return defineExtension({ name: "wf.environment-tools", tools });
}


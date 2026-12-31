// Finds a registered workflow by the name a caller writes.
import type { Workflow } from "./context.ts";

/** A registered workflow by `name@version`, or by name when only one version of it exists. */
export function findWorkflow(workflows: readonly Workflow[], name: string): Workflow | "ambiguous" | undefined {
  const at = name.lastIndexOf("@");
  if (at > 0) {
    const base = name.slice(0, at);
    const version = Number(name.slice(at + 1));
    if (!Number.isInteger(version)) return undefined;
    return workflows.find((workflow) => workflow.name === base && workflow.version === version);
  }
  const matches = workflows.filter((workflow) => workflow.name === name);
  if (matches.length === 0) return undefined;
  return matches.length === 1 ? matches[0] : "ambiguous";
}

// Environment kinds a session can attach: a plain JSON reference, a check, and the Durable environment it builds.
import type { JsonValue } from "@earendil-works/chord/json";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";

/** The plain JSON stored in a session document: a kind and whatever that kind needs, such as a cwd. */
export type EnvironmentReference = { readonly kind: string; readonly [key: string]: JsonValue };

/** One environment kind supplied by a host. A second kind needs no change in the engine. */
export type EnvironmentDefinition = {
  readonly kind: string;
  /** Why the reference cannot be used, or undefined when it can. */
  check(reference: EnvironmentReference): Promise<string | undefined>;
  /** The Durable environment tools run in; called at each use from the stored reference. */
  create(reference: EnvironmentReference): ExecutionEnv;
  /** The host variables a local command gets; environments without this keep their own command environment. */
  commandEnv?(reference: EnvironmentReference): Record<string, string>;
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

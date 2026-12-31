// Bounds and JSON checks shared by every stored value: 256 KiB per value, 2,000 operations per run.
import type { JsonValue } from "@earendil-works/chord/json";

export const MAX_VALUE_BYTES = 256 * 1024;
export const MAX_OPERATIONS = 2_000;

/** Why a value cannot be stored: it is not JSON, or it is above the per-value bound. */
export type JsonProblem = { kind: "not_json"; message: string } | { kind: "too_large"; bytes: number };

/** A readable explanation of a JSON problem. */
export function jsonProblemText(problem: JsonProblem): string {
  return problem.kind === "not_json"
    ? `not JSON: ${problem.message}`
    : `above ${MAX_VALUE_BYTES} bytes (${problem.bytes} bytes)`;
}

/** Plain JSON copy of `value`, or the problem that stops it from being stored. */
export function toJsonValue(value: unknown): { value: JsonValue } | { problem: JsonProblem } {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch (error) {
    return { problem: { kind: "not_json", message: errorText(error) } };
  }
  if (text === undefined) return { problem: { kind: "not_json", message: "the value is not JSON" } };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { problem: { kind: "not_json", message: errorText(error) } };
  }
  return { value: parsed as JsonValue }; // JSON.parse of a JSON.stringify result is a JsonValue
}

/** UTF-8 size of a JSON value, or undefined when it cannot be serialized. */
export function jsonBytes(value: JsonValue): number | undefined {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    return undefined;
  }
}

/** A stored value that is JSON and within the per-value bound, or the problem that refuses it. */
export function boundValue(
  value: unknown,
  what: string,
): { value: JsonValue } | { message: string; problem: JsonProblem } {
  const json = toJsonValue(value);
  if ("problem" in json) {
    return { message: `${what} is ${jsonProblemText(json.problem)}`, problem: json.problem };
  }
  const bytes = jsonBytes(json.value);
  if (bytes === undefined) {
    return { message: `${what} is not JSON`, problem: { kind: "not_json", message: "the value is not JSON" } };
  }
  if (bytes > MAX_VALUE_BYTES) {
    return {
      message: `${what} is above ${MAX_VALUE_BYTES} bytes (${bytes} bytes)`,
      problem: { kind: "too_large", bytes },
    };
  }
  return { value: json.value };
}

/** A readable message for any thrown value, with its cause chain. */
export function errorText(error: unknown): string {
  if (!(error instanceof Error)) {
    try {
      return String(error);
    } catch {
      return "unknown error";
    }
  }
  const parts = [error.message];
  const seen = new Set<unknown>([error]);
  let cause: unknown = error.cause;
  while (cause !== undefined && !seen.has(cause)) {
    seen.add(cause);
    parts.push(cause instanceof Error ? cause.message : safeString(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return parts.join(" -> ");
}

function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "unknown cause";
  }
}

/** A description is shown to a model in a list, so it is one line. */
export function checkDescription(what: string, description: string | undefined): void {
  if (description === undefined) return;
  if (typeof description !== "string" || !/^[^\r\n]*\S[^\r\n]*$/.test(description)) {
    throw new Error(`${what} needs its description to be one line of text`);
  }
}

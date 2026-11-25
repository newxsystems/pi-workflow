// JSON navigation helpers for values that come back from Twenty.
import type { JsonValue } from "@earendil-works/chord/json";

export type JsonObject = Record<string, JsonValue>;

export function asObject(value: JsonValue | undefined): JsonObject | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value;
}

export function asArray(value: JsonValue | undefined): JsonValue[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

export function stringField(row: JsonObject, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

export function numberField(row: JsonObject, key: string): number | null {
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function booleanField(row: JsonObject, key: string): boolean | null {
  const value = row[key];
  return typeof value === "boolean" ? value : null;
}

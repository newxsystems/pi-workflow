// Canonical JSON text of a schema, so equal schemas name the same finish extension.
import { createHash } from "node:crypto";
import type { JsonValue } from "@earendil-works/chord/json";

/** JSON text with object keys sorted at every depth; arrays keep their order. */
export function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key] ?? null)}`).join(",")}}`;
}

/** A stable, short name for a schema: the first 32 hex digits of its SHA-256. */
export function schemaHash(schema: JsonValue): string {
  return createHash("sha256").update(canonicalJson(schema), "utf8").digest("hex").slice(0, 32);
}

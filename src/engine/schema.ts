// Schema checks and the messages they produce for workflow inputs, agent answers and events.
import { compile, type JsonSchema, type ValidationError } from "@earendil-works/pi-schema";
import type { JsonValue } from "@earendil-works/chord/json";
import { errorText } from "./bounds.ts";

/** A compact list of validation errors, for an error message a person can act on. */
export function formatValidationErrors(errors: readonly ValidationError[]): string {
  return errors.map((error) => `${error.path === "" ? "/" : error.path}: ${error.message}`).join("; ");
}

/** Checks a value against a JSON Schema; returns the errors or undefined when the value matches. */
export function checkSchema(schema: JsonSchema, value: unknown): ValidationError[] | undefined {
  const validator = compile(schema);
  if (validator.check(value)) return undefined;
  return validator.errors(value);
}

/** A reason string for a value that does not match, or undefined when it matches. */
export function schemaProblem(schema: JsonSchema, value: unknown): string | undefined {
  try {
    const errors = checkSchema(schema, value);
    return errors === undefined ? undefined : formatValidationErrors(errors);
  } catch (error) {
    return `The schema could not be checked: ${errorText(error)}`;
  }
}

/** Refuses a value that cannot be a JSON Schema, before a task is created with it. */
export function assertSchema(schema: JsonValue, what: string): JsonSchema {
  if (typeof schema !== "boolean" && (typeof schema !== "object" || schema === null || Array.isArray(schema))) {
    throw new Error(`${what} is not a JSON Schema`);
  }
  try {
    compile(schema);
  } catch (error) {
    throw new Error(`${what} is not a usable JSON Schema: ${errorText(error)}`);
  }
  return schema;
}

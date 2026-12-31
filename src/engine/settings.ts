// Settings: values an app declares in code and people change while the host runs. The database holds the changed ones.
import type { JsonValue } from "@earendil-works/chord/json";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ModelRef } from "@earendil-works/pi-durable";
import { oneOf, type Schema, type Static } from "@earendil-works/pi-schema";
import { checkDescription, toJsonValue } from "./bounds.ts";
import { assertSchema } from "./schema.ts";

/** What an agent with the change_setting tool may do to a setting. */
export type AgentRule = {
  /** The values it may set; they have to fit the setting's own schema as well. */
  readonly schema: Schema;
  /** How long it waits after any change of the setting, so that the change can be measured first. */
  readonly waitMs: number;
};

/** One declared setting. `get` gives the value in force, and throws while no host with this setting is open. */
export type Setting<T extends JsonValue = JsonValue> = {
  readonly name: string;
  readonly description: string;
  readonly schema: Schema;
  readonly default: T;
  /** Absent when only people may change it. */
  readonly agents?: AgentRule;
  readonly get: () => T;
};

/** A model as an option takes it: fixed in code, or a setting with the text `provider/model`. */
export type ModelOption = ModelRef | Setting<string>;

const THINKING_LEVELS = [
  "off", "minimal", "low", "medium", "high", "xhigh", "max",
] as const satisfies readonly ModelThinkingLevel[];

/** The schema of a setting for an agent's thinking level. */
export const ThinkingLevel = oneOf(THINKING_LEVELS);

/** Every setting made here, and the values in force while a host is open. */
const made = new WeakSet<object>();
const inForce = new WeakMap<Setting, JsonValue>();

export function defineSetting<S extends Schema>(definition: {
  /** Letters, digits, `.`, `_` and `-`, starting with a letter. */
  name: string;
  /** One line that says what the value does. */
  description: string;
  schema: S;
  default: Static<S> & JsonValue;
  /** Lets agents change it, within these bounds; without it only people can. */
  agents?: AgentRule;
}): Setting<Static<S> & JsonValue> {
  const { name, description, schema, agents } = definition;
  if (!/^[a-zA-Z][\w.-]{0,79}$/.test(name)) {
    throw new Error(`"${name}" is no setting name: up to 80 letters, digits, ".", "_" and "-", starting with a letter`);
  }
  if (description === undefined) throw new Error(`Setting "${name}" needs a description`);
  checkDescription(`Setting "${name}"`, description);
  assertSchema(schemaJson(schema), `The schema of setting "${name}"`);
  if (agents !== undefined) {
    assertSchema(schemaJson(agents.schema), `The agents schema of setting "${name}"`);
    if (!Number.isInteger(agents.waitMs) || agents.waitMs < 0) {
      throw new Error(`Setting "${name}" needs agents.waitMs to be a whole number of 0 or more, not ${String(agents.waitMs)}`);
    }
  }
  const setting: Setting<Static<S> & JsonValue> = {
    name,
    description,
    schema,
    default: structuredClone(definition.default),
    ...(agents === undefined ? {} : { agents: { ...agents } }),
    get: () => {
      const value = inForce.get(setting);
      if (value === undefined) throw new Error(`Setting "${name}" was read while no host that lists it is open`);
      return structuredClone(value) as Static<S> & JsonValue; // the host puts only values in force that fit the schema
    },
  };
  made.add(setting);
  return setting;
}

/** A schema as the plain JSON that is stored, sent and shown. */
export function schemaJson(schema: Schema): JsonValue {
  const json = toJsonValue(schema);
  if ("problem" in json) throw new Error("A schema is not JSON");
  return json.value;
}

export function isSetting(value: unknown): value is Setting {
  return typeof value === "object" && value !== null && made.has(value);
}

/** The value of an option now. */
export function valueOf<T extends string | number>(option: T | Setting<T>): T {
  return typeof option === "object" ? option.get() : option;
}

/** The value a definition can be checked with before a host is open. */
export function firstValueOf<T extends string | number>(option: T | Setting<T>): T {
  return typeof option === "object" ? option.default : option;
}

/** The model of an option now. */
export function modelOf(option: ModelOption): ModelRef {
  if (!isSetting(option)) return { ...option };
  const text = option.get();
  const model = typeof text === "string" ? parseModel(text) : undefined;
  if (model === undefined) throw new Error(`Setting "${option.name}" is no model: ${JSON.stringify(text)}`);
  return model;
}

/** `provider/model`; the model's own name may contain slashes. */
export function parseModel(text: string): ModelRef | undefined {
  const split = text.indexOf("/");
  if (split < 1 || split === text.length - 1) return undefined;
  return { provider: text.slice(0, split), modelId: text.slice(split + 1) };
}

/** Puts a value in force. Only the open host calls this and `forget`. */
export function putInForce(setting: Setting, value: JsonValue): void {
  inForce.set(setting, value);
}

export function forget(setting: Setting): void {
  inForce.delete(setting);
}

export function hasValue(setting: Setting): boolean {
  return inForce.has(setting);
}

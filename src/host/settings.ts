// The settings of an open host: loads the stored values, checks them against every place they are used in, changes them.
import { isDeepStrictEqual } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Models } from "@earendil-works/pi-ai";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import type { AgentDefinition } from "../engine/agents.ts";
import { boundValue } from "../engine/bounds.ts";
import { clip } from "../engine/manage-text.ts";
import { schemaProblem } from "../engine/schema.ts";
import {
  type HostSettings,
  MAX_CHANGES,
  type Measured,
  type PersonChange,
  type SettingChange,
  SettingRecord,
  type SettingRecordState,
  type SettingResult,
  type SettingRow,
} from "../engine/setting-changes.ts";
import {
  forget, hasValue, isSetting, type ModelOption, parseModel, putInForce, schemaJson, type Setting, ThinkingLevel,
} from "../engine/settings.ts";
import { HostLimits } from "../engine/slots.ts";
import type { Search } from "../index/search.ts";
import { MAX_ACTIVE_LIMIT } from "../triggers/schedule-limits.ts";
import { MIN_EVERY_MS, type ScheduleDefinition } from "../triggers/schedule.ts";

const MAX_REASON = 1_000;
/** The history keeps every value twice, so a setting stays small. */
const MAX_VALUE = 10_000;

export type OpenSettings = HostSettings & { close(): void };

/** One place of the core that reads a setting: what it accepts, and what else a change has to write. */
type Use = {
  setting: Setting;
  where: string;
  problem: (value: JsonValue) => string | undefined;
  write?: (tx: Tx, value: JsonValue) => Promise<void>;
};

/** What of the host's options can hold a setting. */
type Places = {
  settings: readonly Setting[];
  agents: readonly AgentDefinition[];
  schedules: readonly ScheduleDefinition[];
  defaultModel: ModelOption;
  limits: { agents: number | Setting<number> };
  models: Models;
};

/** One change as asked for: by a person, or by an agent, which has more rules to keep. */
type Wanted = {
  kind: SettingChange["kind"];
  /** Only for a set. */
  value?: JsonValue;
  by: string | null;
  reason: string | null;
  agent?: { call: number; seen?: JsonValue };
};

export async function openSettings(
  harness: Harness,
  places: Places,
  now: () => number,
  report: (error: Error) => void,
  summary: Search["summary"],
): Promise<OpenSettings> {
  const { settings } = places;
  const uses = usesOf(places);
  checkDeclarations(settings, uses);
  const problemOf = (setting: Setting, value: JsonValue): string | undefined => {
    const misfit = schemaProblem(setting.schema, value);
    if (misfit !== undefined) return misfit;
    for (const use of uses) {
      const problem = use.setting === setting ? use.problem(value) : undefined;
      if (problem !== undefined) return `${use.where} ${problem}`;
    }
    return undefined;
  };
  for (const setting of settings) {
    const problem = problemOf(setting, setting.default);
    if (problem !== undefined) throw new Error(`The default of setting "${setting.name}" does not fit: ${problem}`);
  }
  const byName = new Map(settings.map((setting) => [setting.name, setting]));

  const recordOf = async (setting: Setting): Promise<SettingRecordState> => {
    const record = await harness.snapshot(SettingRecord, setting.name, BACKGROUND_CONTEXT);
    return record === undefined ? { changes: [], locked: null } : structuredClone(record) as SettingRecordState; // a copy is not readonly
  };
  const rowOf = async (setting: Setting): Promise<SettingRow> => {
    const { changes, locked } = await recordOf(setting);
    const last = changes.at(-1);
    const stored = last === undefined || last.isDefault ? undefined : last;
    const problem = stored === undefined ? undefined : problemOf(setting, stored.to);
    const isDefault = stored === undefined || problem !== undefined;
    const { agents } = setting;
    return {
      name: setting.name,
      description: setting.description,
      schema: schemaJson(setting.schema),
      value: isDefault ? structuredClone(setting.default) : stored.to,
      default: structuredClone(setting.default),
      isDefault,
      changed: last ?? null,
      problem: problem ?? null,
      agents: agents === undefined ? null : { schema: schemaJson(agents.schema), waitMs: agents.waitMs },
      locked,
    };
  };

  // Taken before the first wait, so a second host that opens meanwhile finds them in use.
  for (const setting of settings) putInForce(setting, setting.default);
  try {
    for (const setting of settings) {
      const row = await rowOf(setting);
      putInForce(setting, row.value);
      if (row.problem !== null) {
        report(new Error(`The stored value of setting "${row.name}" does not fit any more, so its default counts: ${row.problem}`));
      }
    }
  } catch (error) {
    for (const setting of settings) forget(setting);
    throw error;
  }

  // One change at a time: each is checked against the values the one before it left.
  let line: Promise<unknown> = Promise.resolve();
  const inLine = (work: () => Promise<SettingResult>): Promise<SettingResult> => {
    const turn = line.then(work);
    line = turn.catch(() => {});
    return turn;
  };

  const change = (name: string, wanted: Wanted): Promise<SettingResult> => inLine(async () => {
    const setting = byName.get(name);
    if (setting === undefined) return { result: "not_found" };
    const row = await rowOf(setting);
    const { changes } = await recordOf(setting);
    const { kind, by, reason, agent } = wanted;
    if (agent !== undefined && changes.some(({ call }) => call === agent.call)) return { result: "changed", setting: row };
    const target = targetOf(setting, wanted, changes);
    const problem = "problem" in target
      ? target.problem
      : (agent === undefined ? undefined : agentProblem(setting, row, wanted, target.value, now())) ?? problemOf(setting, target.value);
    if (problem !== undefined || "problem" in target) return { result: "refused", message: `Setting "${name}": ${problem}` };
    const { value, isDefault } = target;
    if (JSON.stringify(value).length > MAX_VALUE) return { result: "refused", message: `Setting "${name}" takes at most ${MAX_VALUE} characters of JSON` };
    const made: SettingChange = {
      n: (row.changed?.n ?? 0) + 1, at: now(), by, agent: agent !== undefined, reason, from: row.value, to: value, kind, isDefault,
      wasDefault: row.isDefault,
      call: agent?.call ?? null,
    };
    await harness.commit(async (tx) => {
      const record = await tx.doc(SettingRecord, name, { changes: [], locked: null });
      record.changes.push(made);
      if (record.changes.length > MAX_CHANGES) record.changes.splice(0, record.changes.length - MAX_CHANGES);
      for (const use of uses) if (use.setting === setting) await use.write?.(tx, value);
    }, BACKGROUND_CONTEXT);
    putInForce(setting, value);
    return { result: "changed", setting: await rowOf(setting) };
  });

  const setLock = (name: string, locked: SettingRow["locked"]): Promise<SettingResult> => inLine(async () => {
    const setting = byName.get(name);
    if (setting === undefined) return { result: "not_found" };
    await harness.commit(async (tx) => {
      (await tx.doc(SettingRecord, name, { changes: [], locked: null })).locked = locked;
    }, BACKGROUND_CONTEXT);
    return { result: "changed", setting: await rowOf(setting) };
  });

  const work = async (from: number, until: number): Promise<{ measured: Measured; pending: number }> => {
    // The end belongs to the next stretch, and the summary counts both of its bounds.
    const { workflows, agents, pending } = await summary({ since: from, until: Math.max(from, until - 1) });
    return { measured: { from, until, workflows, agents }, pending };
  };

  return {
    list: () => Promise.all(settings.map(rowOf)),
    async changes(name) {
      const setting = byName.get(name);
      return setting === undefined ? undefined : (await recordOf(setting)).changes.reverse();
    },
    async set(name, value, options) {
      const bounded = boundValue(value, `The value of setting "${name}"`);
      if ("message" in bounded) return { result: "refused", message: bounded.message };
      return change(name, { kind: "set", value: bounded.value, ...person(options) });
    },
    async reset(name, options) {
      return change(name, { kind: "reset", ...person(options) });
    },
    async undo(name, options) {
      return change(name, { kind: "undo", ...person(options) });
    },
    async lock(name, options) {
      return setLock(name, { at: now(), by: person(options).by });
    },
    unlock: (name) => setLock(name, null),
    async changeAsAgent(name, asked) {
      const { by, reason, call } = asked;
      if (reason.trim() === "" || reason.length > MAX_REASON) {
        return { result: "refused", message: `A change needs a reason of up to ${MAX_REASON} characters` };
      }
      return change(name, asked.kind === "set"
        ? { kind: "set", value: asked.value, by, reason, agent: { call, seen: asked.seen } }
        : { kind: "undo", by, reason, agent: { call } });
    },
    async measure(name, n) {
      const setting = byName.get(name);
      if (setting === undefined) return undefined;
      const { changes } = await recordOf(setting);
      const index = n === undefined ? changes.length - 1 : changes.findIndex((entry) => entry.n === n);
      const found = changes[index];
      if (found === undefined) return undefined;
      const until = changes[index + 1]?.at ?? now();
      // The change before the oldest kept one is gone with its time, so nothing before that one can be compared.
      const earliest = changes[index - 1]?.at ?? (found.n === 1 ? 0 : found.at);
      const from = Math.max(found.at - (until - found.at), earliest);
      const [before, after, others] = await Promise.all([
        work(from, found.at),
        work(found.at, until),
        Promise.all(settings.map(async (other) => other === setting ? [] : (await recordOf(other)).changes
          .filter(({ at }) => at >= from && at <= until).map((entry) => ({ name: other.name, change: entry })))),
      ]);
      return { change: found, before: before.measured, after: after.measured, others: others.flat(), pending: after.pending };
    },
    close() {
      for (const setting of settings) forget(setting);
    },
  };
}

function person(options: PersonChange | undefined): { by: string | null; reason: string | null } {
  const { by, reason } = options ?? {};
  if (by !== undefined && (typeof by !== "string" || by === "")) throw new Error("A setting's by must be a non-empty string");
  if (reason !== undefined && (typeof reason !== "string" || reason === "" || reason.length > MAX_REASON)) {
    throw new Error(`A setting's reason must be a text of 1 to ${MAX_REASON} characters`);
  }
  return { by: by ?? null, reason: reason ?? null };
}

/** The value a change leads to. */
function targetOf(
  setting: Setting,
  { kind, value }: Wanted,
  changes: readonly SettingChange[],
): { value: JsonValue; isDefault: boolean } | { problem: string } {
  if (kind === "set" && value !== undefined) return { value, isDefault: false };
  if (kind === "undo") {
    const last = changes.at(-1);
    if (last === undefined) return { problem: "there is no change to undo" };
    if (last.kind === "undo") return { problem: "the last change is an undo already; set the value you want" };
    if (!last.wasDefault) return { value: last.from, isDefault: false };
  }
  return { value: structuredClone(setting.default), isDefault: true };
}

/** Why an agent may not make this change. People are held by none of this. */
function agentProblem(setting: Setting, row: SettingRow, wanted: Wanted, value: JsonValue, at: number): string | undefined {
  const { agents } = setting;
  if (agents === undefined) return "only people may change it";
  if (row.locked !== null) return "a person locked it";
  // Taking back a harmful change needs no wait and no bounds, but what a person set stays.
  if (wanted.kind === "undo") return row.changed?.agent === true ? undefined : "the last change was made by a person";
  if (!isDeepStrictEqual(wanted.agent?.seen, row.value)) return `its value is ${clip(JSON.stringify(row.value))} by now, not the one you gave as current`;
  if (isDeepStrictEqual(value, row.value)) return "it has this value already";
  const misfit = schemaProblem(agents.schema, value);
  if (misfit !== undefined) return `an agent may not set this value: ${misfit}`;
  const free = (row.changed?.at ?? 0) + agents.waitMs;
  return at < free ? `it was changed a short time ago; an agent may change it again from ${new Date(free).toISOString()}` : undefined;
}

function checkDeclarations(settings: readonly Setting[], uses: readonly Use[]): void {
  const names = new Set<string>();
  for (const setting of settings) {
    if (!isSetting(setting)) throw new Error("settings takes what defineSetting() returns");
    if (names.has(setting.name)) throw new Error(`Two settings are named "${setting.name}"`);
    if (hasValue(setting)) throw new Error(`Setting "${setting.name}" is in use by another open host of this process`);
    names.add(setting.name);
  }
  for (const { setting, where } of uses) {
    if (!settings.includes(setting)) throw new Error(`${where} uses setting "${setting.name}", which the app's settings do not list`);
  }
}

function usesOf({ agents, schedules, defaultModel, limits, models }: Places): Use[] {
  const uses: Use[] = [];
  const add = (option: unknown, where: string, problem: Use["problem"], write?: Use["write"]): void => {
    if (isSetting(option)) uses.push({ setting: option, where, problem, ...(write === undefined ? {} : { write }) });
  };
  const model = (value: JsonValue): string | undefined => {
    const ref = typeof value === "string" ? parseModel(value) : undefined;
    if (ref === undefined) return "needs a model as provider/model";
    return models.getModel(ref.provider, ref.modelId) === undefined ? `knows no model "${String(value)}"` : undefined;
  };
  const thinking = (value: JsonValue): string | undefined => schemaProblem(ThinkingLevel, value);
  add(defaultModel, "defaultModel", model);
  add(limits.agents, "limits.agents", whole(1), async (tx, value) => {
    (await tx.doc(HostLimits)).agents = Number(value); // checked as a whole number
  });
  for (const agent of agents) {
    add(agent.model, `Agent "${agent.name}" model`, model);
    add(agent.thinking, `Agent "${agent.name}" thinking`, thinking);
    add(agent.maxTurns, `Agent "${agent.name}" maxTurns`, whole(1));
  }
  for (const schedule of schedules) {
    add(schedule.everyMs, `Schedule "${schedule.name}" everyMs`, whole(MIN_EVERY_MS));
    add(schedule.maxActive, `Schedule "${schedule.name}" maxActive`, whole(1, MAX_ACTIVE_LIMIT));
    add(schedule.groupLimit, `Schedule "${schedule.name}" groupLimit`, whole(1));
  }
  return uses;
}

function whole(min: number, max = Number.MAX_SAFE_INTEGER): Use["problem"] {
  return (value) => {
    if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) return undefined;
    return max === Number.MAX_SAFE_INTEGER ? `needs a whole number of ${min} or more` : `needs a whole number from ${min} to ${max}`;
  };
}

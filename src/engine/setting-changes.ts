// The stored record of a setting, its changes, and what the host offers to read, change, undo and measure them.
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDocFamily } from "@earendil-works/pi-durable";
import type { AgentSummaryRow, SummaryRow } from "../index/search.ts";

/** The oldest changes of a setting beyond this many are dropped. */
export const MAX_CHANGES = 100;

export type SettingChange = {
  /** Counts the changes of one setting, from 1. */
  n: number;
  at: number;
  by: string | null;
  /** Whether an agent made it with its tool. */
  agent: boolean;
  reason: string | null;
  /** The value in force before and after. */
  from: JsonValue;
  to: JsonValue;
  kind: "set" | "reset" | "undo";
  /** After this change the default of the code counts, whatever it is then. */
  isDefault: boolean;
  /** Whether the default counted before it, for an undo. */
  wasDefault: boolean;
  /** The tool call that made it, so a call that runs again after a crash changes nothing twice. */
  call: number | null;
};

/** One record per setting, by its name. The last change says what is in force; without one the default is. */
export type SettingRecordState = { changes: SettingChange[]; locked: { at: number; by: string | null } | null };

export const SettingRecord = defineDocFamily<SettingRecordState, SettingRecordState>({
  kind: "wf.setting",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: (value, _ops, { deltasSinceBase }) => deltasSinceBase > value.changes.length + 8,
});

export type SettingRow = {
  name: string;
  description: string;
  /** The JSON Schema of the value. */
  schema: JsonValue;
  /** The value in force. */
  value: JsonValue;
  default: JsonValue;
  isDefault: boolean;
  changed: SettingChange | null;
  /** Why the stored value does not count; the default does. */
  problem: string | null;
  /** What agents may set and how long they wait after any change; null when only people change it. */
  agents: { schema: JsonValue; waitMs: number } | null;
  /** While locked, agents change nothing. */
  locked: { at: number; by: string | null } | null;
};

export type SettingResult =
  | { result: "changed"; setting: SettingRow }
  | { result: "not_found" }
  | { result: "refused"; message: string };

/** The work of the host in one stretch of time: the runs and the agent sessions that began in it. */
export type Measured = { from: number; until: number; workflows: SummaryRow[]; agents: AgentSummaryRow[] };

export type SettingMeasure = {
  change: SettingChange;
  /** At most as long as the time after, and never reaching back over the change before this one. */
  before: Measured;
  /** Up to the next change of the same setting, or now. */
  after: Measured;
  /** Changes of other settings within both stretches: they can be the cause of a difference as well. */
  others: { name: string; change: SettingChange }[];
  /** Executions the index has yet to catch up with. */
  pending: number;
};

export type PersonChange = { by?: string; reason?: string };

export type Settings = {
  list(): Promise<SettingRow[]>;
  /** The kept changes of one setting, the newest first. */
  changes(name: string): Promise<SettingChange[] | undefined>;
  set(name: string, value: unknown, options?: PersonChange): Promise<SettingResult>;
  /** Back to the default of the code. */
  reset(name: string, options?: PersonChange): Promise<SettingResult>;
  /** Takes the last change back. An undo itself cannot be undone. */
  undo(name: string, options?: PersonChange): Promise<SettingResult>;
  /** Keeps agents from changing it until it is unlocked. */
  lock(name: string, options?: { by?: string }): Promise<SettingResult>;
  unlock(name: string): Promise<SettingResult>;
  /** What the host did before and after a change, the last one unless `n` names another. */
  measure(name: string, n?: number): Promise<SettingMeasure | undefined>;
};

/** What an agent's tool asks for. `seen` is the value it decided from. */
export type AgentChange = { by: string; reason: string; call: number } & (
  | { kind: "set"; value: JsonValue; seen: JsonValue }
  | { kind: "undo" }
);

/** The same settings, with the way in for agents, which holds every rule for them. */
export type HostSettings = Settings & { changeAsAgent(name: string, change: AgentChange): Promise<SettingResult> };

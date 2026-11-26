// The limits of one schedule: a cap on active runs, optional per-group caps, and the durable list of the runs it started.
import { defineDocFamily } from "@earendil-works/pi-durable";

/** The upper bound defineSchedule accepts for maxActive. */
export const MAX_ACTIVE_LIMIT = 1_000;

/** The validated limits of one schedule; a schedule that sets neither option has none. */
export type ScheduleLimits = {
  readonly maxActive: number;
  /** Each listed group's cap, or undefined when groups are not listed by name. */
  readonly groups: ReadonlyMap<string, number> | undefined;
  /** One cap for every group name, counted per name; undefined unless the schedule sets groupLimit. */
  readonly groupLimit: number | undefined;
};

/** One start this schedule made: the run, and the group it counted as, null for a schedule that caps no group. */
export type ScheduleStartEntry = { runId: number; group: string | null };

export type ScheduleStartsState = { starts: ScheduleStartEntry[] };

/**
 * One session-scoped document per schedule name. It is not the task's checkpoint: a task that ends, or is replaced
 * after repeated crashes, gets a fresh checkpoint and would forget runs that still work. Nor is it the search index,
 * a copy that may lag.
 */
export const ScheduleStarts = defineDocFamily<ScheduleStartsState, ScheduleStartsState>({
  kind: "wf.schedule-starts",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  // Every change replaces the list, so a base after as many deltas as entries keeps the stored history from growing
  // with every tick.
  checkpointWhen: (value, _ops, { deltasSinceBase }) => deltasSinceBase >= value.starts.length,
});

/**
 * Checks the options and turns groups into a Map, so a name such as "__proto__" is found only when it was listed.
 * Undefined means the schedule behaves as before: it counts nothing and stores nothing.
 */
export function readScheduleLimits(
  name: string,
  maxActive: number | undefined,
  groups: Readonly<Record<string, number>> | undefined,
  groupLimit: number | undefined,
): ScheduleLimits | undefined {
  if (groupLimit !== undefined) {
    if (groups !== undefined) throw new Error(`Schedule "${name}" cannot define both groups and groupLimit`);
    if (maxActive === undefined) throw new Error(`Schedule "${name}" defines groupLimit but no maxActive`);
    if (!Number.isInteger(groupLimit) || groupLimit < 1) {
      throw new Error(`Schedule "${name}" needs groupLimit to be an integer of 1 or more, not ${String(groupLimit)}`);
    }
  }
  if (maxActive === undefined && groups === undefined) return undefined;
  if (maxActive === undefined) {
    throw new Error(`Schedule "${name}" defines groups but no maxActive`);
  }
  if (!Number.isInteger(maxActive) || maxActive < 1 || maxActive > MAX_ACTIVE_LIMIT) {
    throw new Error(
      `Schedule "${name}" needs maxActive to be an integer from 1 to ${MAX_ACTIVE_LIMIT}, not ${String(maxActive)}`,
    );
  }
  if (groups === undefined) return { maxActive, groups: undefined, groupLimit };
  if (typeof groups !== "object" || groups === null || Array.isArray(groups)) {
    throw new Error(`Schedule "${name}" needs groups to be an object of names and limits`);
  }
  const limits = new Map<string, number>();
  for (const [group, limit] of Object.entries(groups)) {
    if (group === "") {
      throw new Error(`Schedule "${name}" has a group without a name`);
    }
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(
        `Schedule "${name}" needs group "${group}" to be an integer of 1 or more, not ${String(limit)}`,
      );
    }
    limits.set(group, limit);
  }
  if (limits.size === 0) {
    throw new Error(`Schedule "${name}" needs at least one group name`);
  }
  return { maxActive, groups: limits, groupLimit };
}

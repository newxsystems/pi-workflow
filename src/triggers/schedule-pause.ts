// Pausing a schedule: a paused one does not poll, and its next tick comes at the resume.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { pausedBy, type PauseOptions, type PauseResult } from "../engine/pause-runs.ts";
import { endPause, noPause, pauseInfo, SchedulePause, startPause, type PauseInfo } from "../engine/pause.ts";
import { valueOf } from "../engine/settings.ts";
import { deliverAll } from "../engine/signals.ts";
import type { ScheduleDefinition } from "./schedule.ts";

export type ScheduleRow = { name: string; everyMs: number; paused: PauseInfo | null; peopleOnly?: true };

/** The schedules this host defines. A pause is stored under the schedule's name and survives restarts. */
export type Schedules = {
  list(): Promise<ScheduleRow[]>;
  /** A tick that already polls finishes; the runs a schedule started are not touched. */
  pause(name: string, options?: PauseOptions): Promise<PauseResult>;
  resume(name: string, options?: PauseOptions): Promise<PauseResult>;
};

export function createSchedules(options: {
  harness: Harness;
  definitions: ReadonlyMap<string, ScheduleDefinition>;
  now: () => number;
}): Schedules {
  const { harness, definitions, now } = options;
  return {
    async list() {
      const rows: ScheduleRow[] = [];
      for (const { name, everyMs, peopleOnly } of definitions.values()) {
        const pause = await harness.snapshot(SchedulePause, name, BACKGROUND_CONTEXT);
        rows.push({ name, everyMs: valueOf(everyMs), paused: pauseInfo(pause), ...(peopleOnly === undefined ? {} : { peopleOnly }) });
      }
      return rows;
    },

    async pause(name, pauseOptions) {
      const by = pausedBy(pauseOptions);
      if (!definitions.has(name)) return { result: "not_found" };
      const changed = await harness.commit(
        async (tx) => startPause(await tx.doc(SchedulePause, name, noPause()), now(), by),
        BACKGROUND_CONTEXT,
      );
      return { result: "paused", changed };
    },

    async resume(name, pauseOptions) {
      pausedBy(pauseOptions);
      if (!definitions.has(name)) return { result: "not_found" };
      const changed = await harness.commit(async (tx) => {
        const wake = endPause(await tx.doc(SchedulePause, name, noPause()));
        if (wake !== undefined) await deliverAll(tx, wake);
        return wake !== undefined;
      }, BACKGROUND_CONTEXT);
      return { result: "resumed", changed };
    },
  };
}

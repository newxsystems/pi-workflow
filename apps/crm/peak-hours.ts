// Peak-hour gate for scheduled starts: skips starting new workflows during DeepSeek's 2x UTC peak windows.
import type { ScheduleDefinition } from "../../src/index.ts";
import { peakHours, skipPeak } from "./settings.ts";

/** Whether `now` (epoch ms) falls inside one of the Monday–Friday UTC windows, such as `1-4,6-10`; one like 22-2 runs past midnight. */
export function isPeakHours(now: number, windows: string): boolean {
  if (windows === "") return false;
  const date = new Date(now);
  const day = date.getUTCDay();
  if (day === 0 || day === 6) return false;
  const hour = date.getUTCHours();
  return windows.split(",").some((window) => {
    const [start = 0, end = 0] = window.split("-").map(Number);
    return start < end ? hour >= start && hour < end : hour >= start || hour < end;
  });
}

/** Wraps a schedule so it returns no new starts during peak hours while the setting `peak.skip` is on. */
export function skipPeakHours(schedule: ScheduleDefinition): ScheduleDefinition {
  return {
    ...schedule,
    poll: (request) => (skipPeak.get() && isPeakHours(request.now, peakHours.get()) ? [] : schedule.poll(request)),
  };
}

// Peak-hour gate for scheduled starts: skips starting new workflows during DeepSeek's 2x UTC peak windows.
import type { ScheduleDefinition } from "../../src/index.ts";

/**
 * DeepSeek V4.1 Flash peak windows (UTC, inclusive start, exclusive end), Monday through Friday, as OpenCode Go's
 * pricing table and DeepSeek's API pricing page give them (checked 2026-12-07). Peak tokens cost twice as much.
 * DeepSeek makes Chinese public holidays off-peak; Go's table does not say so, so holidays stay peak here.
 */
const PEAK_WINDOWS_UTC: readonly (readonly [startHour: number, endHour: number])[] = [
  [1, 4],
  [6, 10],
];

/** Whether `now` (epoch ms) falls inside a Monday–Friday UTC peak pricing window. */
export function isPeakHours(now: number): boolean {
  const date = new Date(now);
  const day = date.getUTCDay();
  if (day === 0 || day === 6) return false;
  const hour = date.getUTCHours();
  return PEAK_WINDOWS_UTC.some(([start, end]) => hour >= start && hour < end);
}

/** Wraps a schedule so it returns no new starts during peak hours when `enabled` is true. */
export function skipPeakHours(schedule: ScheduleDefinition, enabled: boolean): ScheduleDefinition {
  if (!enabled) return schedule;
  return {
    ...schedule,
    poll: (request) => (isPeakHours(request.now) ? [] : schedule.poll(request)),
  };
}

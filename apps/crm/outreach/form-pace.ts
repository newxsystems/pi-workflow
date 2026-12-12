// Contact-form pacing: the quiet hours in the leads' clock, and the starts of the last hour against FORM_PER_HOUR.
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DATA_DIR, FORM_IGNORE_QUIET_HOURS, FORM_QUIET_HOURS, FORM_TIME_ZONE, FORMS_PER_HOUR, type QuietHours } from "../config.ts";

const HOUR_MS = 60 * 60_000;
/** A started touch stays here this long, so the poll does not offer it again while its run is still going. */
const KEEP_MS = 30 * 24 * HOUR_MS;
const STARTS_FILE = join(DATA_DIR, "form-starts.json");

type Start = { readonly touchId: string; readonly at: number };

/** Every form start of the last KEEP_MS, read once from disk; the form workflow adds to it, the poll reads it. */
let starts: Start[] = readStarts();
let saving: Promise<void> = Promise.resolve();

function readStarts(): Start[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(STARTS_FILE, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is Start =>
        typeof entry === "object" && entry !== null && typeof entry.touchId === "string" && typeof entry.at === "number",
    );
  } catch {
    // No file yet, or a broken one: no starts are known.
    return [];
  }
}

/** Records that a submission starts now: called once per run, inside a durable step, right before the agent. */
export async function recordFormStart(touchId: string, now: number): Promise<void> {
  starts = [...starts.filter((start) => start.at > now - KEEP_MS && start.touchId !== touchId), { touchId, at: now }];
  const snapshot = JSON.stringify(starts);
  // One write at a time, each of the latest list, through a temporary file so a crash never leaves half a file.
  // A failed earlier write must not stop this one; this run's own write still throws, so its step retries.
  saving = saving.catch(() => undefined).then(async () => {
    await mkdir(dirname(STARTS_FILE), { recursive: true });
    await writeFile(`${STARTS_FILE}.tmp`, `${snapshot}\n`);
    await rename(`${STARTS_FILE}.tmp`, STARTS_FILE);
  });
  await saving;
}

export type FormPace =
  | { readonly kind: "quiet" }
  | { readonly kind: "full"; readonly startedLastHour: number }
  | { readonly kind: "open"; readonly room: number; readonly started: ReadonlySet<string> };

/** How many new submissions may start now, and which touches already started. */
export function formPace(now: number): FormPace {
  if (!FORM_IGNORE_QUIET_HOURS && inQuietHours(now, FORM_QUIET_HOURS)) return { kind: "quiet" };
  const startedLastHour = starts.filter((start) => start.at > now - HOUR_MS).length;
  if (startedLastHour >= FORMS_PER_HOUR) return { kind: "full", startedLastHour };
  return { kind: "open", room: FORMS_PER_HOUR - startedLastHour, started: new Set(starts.map((start) => start.touchId)) };
}

/** Whether `now` falls in the window, read on the leads' clock; a window like 22:00-07:00 runs past midnight. */
export function inQuietHours(now: number, window: QuietHours): boolean {
  if (window === undefined) return false;
  const minute = minuteOfDay(now);
  return window.start < window.end
    ? minute >= window.start && minute < window.end
    : minute >= window.start || minute < window.end;
}

const CLOCK = new Intl.DateTimeFormat("en-US", { timeZone: FORM_TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function minuteOfDay(now: number): number {
  const parts = CLOCK.formatToParts(new Date(now));
  const part = (type: "hour" | "minute"): number => Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  return part("hour") * 60 + part("minute");
}

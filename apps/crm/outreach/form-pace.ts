// Contact-form pacing: the quiet hours in the leads' clock, and the starts of the last hour against the setting `form.per-hour`.
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DATA_DIR } from "../config.ts";
import { formQuietHours, formsPerHour, formTimeZone } from "../settings.ts";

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
  if (inQuietHours(now, formQuietHours.get(), formTimeZone.get())) return { kind: "quiet" };
  const startedLastHour = starts.filter((start) => start.at > now - HOUR_MS).length;
  const perHour = formsPerHour.get();
  if (startedLastHour >= perHour) return { kind: "full", startedLastHour };
  return { kind: "open", room: perHour - startedLastHour, started: new Set(starts.map((start) => start.touchId)) };
}

/**
 * Whether `now` falls in the window `HH:MM-HH:MM`, read on the clock of `timeZone`; one like 22:00-07:00 runs past midnight, and
 * one that starts when it ends is the whole day. An empty text is no window.
 */
export function inQuietHours(now: number, window: string, timeZone: string): boolean {
  if (window === "") return false;
  const [start = 0, end = 0] = window.split("-").map((time) => {
    const [hours = 0, minutes = 0] = time.split(":").map(Number);
    return hours * 60 + minutes;
  });
  const minute = minuteOfDay(now, timeZone);
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

function minuteOfDay(now: number, timeZone: string): number {
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const parts = clock.formatToParts(new Date(now));
  const part = (type: "hour" | "minute"): number => Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  return part("hour") * 60 + part("minute");
}

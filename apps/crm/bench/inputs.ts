// Benchmark inputs: the first good Google Maps and PageSpeed answer is kept and given to every later run.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PINNED_INPUTS_DIR } from "../config.ts";
import { lookupMaps, type MapsLookup } from "../maps/lookup.ts";
import type { PageSpeedResult } from "../twenty/measure.ts";
import type { Company } from "../twenty/types.ts";

type Strategy = "mobile" | "desktop";

/** `lookupMaps`, or this lead's kept answer. The kept one always holds the search, which only PROFILE is shown. */
export async function pinnedMaps(company: Company, today: string, withSearch: boolean): Promise<MapsLookup> {
  if (PINNED_INPUTS_DIR === "") return lookupMaps(company, today, withSearch);
  const maps = await pinned(`maps-${company.id}`, () => lookupMaps(company, today, true), mapsAnswered);
  return withSearch || maps.status !== "ok" ? maps : { ...maps, search: null };
}

/** One PageSpeed measurement, or the kept one for the same address and form factor. */
export async function pinnedPageSpeed(
  url: string,
  strategy: Strategy,
  measure: (url: string, strategy: Strategy) => Promise<PageSpeedResult>,
): Promise<PageSpeedResult> {
  if (PINNED_INPUTS_DIR === "") return measure(url, strategy);
  const key = createHash("sha256").update(url).digest("hex").slice(0, 16);
  return pinned(`pagespeed-${strategy}-${key}`, () => measure(url, strategy), (result) => typeof result.scores["performance"] === "number");
}

/** A pause, a failure or a skipped search says nothing about the business, so it is asked again instead of kept. */
export function mapsAnswered(maps: MapsLookup): boolean {
  if (maps.status === "not_found") return true;
  return maps.status === "ok" && (maps.search?.status === "ok" || maps.search?.status === "skipped");
}

async function pinned<T>(name: string, ask: () => Promise<T>, keep: (value: T) => boolean): Promise<T> {
  const file = join(PINNED_INPUTS_DIR, `${name}.json`);
  try {
    // Only this module writes the folder, and each name always holds the same type.
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; // readFile's error, or a broken file
  }
  const value = await ask();
  if (keep(value)) {
    await mkdir(PINNED_INPUTS_DIR, { recursive: true });
    await writeFile(`${file}.part`, JSON.stringify(value, null, 1));
    await rename(`${file}.part`, file);
  }
  return value;
}

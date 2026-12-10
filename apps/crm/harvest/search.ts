// One harvest search: a square's centre through the shared Google gate, with the empty-search block rule.
import { GMAPS_IMAGE } from "../config.ts";
import type { CsvRow } from "../maps/csv.ts";
import { mapsGate, type JobOutcome } from "../maps/gate.ts";
import { scrapeFast } from "../maps/scraper.ts";

/** One fast-mode run of three pages takes seconds; the tool's own inactivity exit ends it far earlier. */
const SEARCH_TIMEOUT_MS = 5 * 60_000;
/** Owner decision: five harvest searches in a row without a single row are a block, not five empty squares. */
const EMPTY_SEARCHES_BLOCK = 5;

/** Consecutive searches that returned no row at all, across the process. */
let emptySearches = 0;

export type SquareSearch =
  | { readonly kind: "rows"; readonly rows: CsvRow[] }
  | { readonly kind: "limited"; readonly reason: string }
  | { readonly kind: "failed"; readonly reason: string };

/** One keyword around one point, `depth` pages: the gate queues it and waits the random gap, nothing else. */
export async function searchSquare(
  keyword: string,
  geo: { readonly lat: number; readonly lng: number },
  depth: number,
): Promise<SquareSearch> {
  if (GMAPS_IMAGE === "") return { kind: "failed", reason: "GMAPS_IMAGE is empty, so the scraper is off" };
  const result = await mapsGate.run(
    depth,
    async (): Promise<JobOutcome<SquareSearch>> => {
      const scraped = await scrapeFast(GMAPS_IMAGE, keyword, geo, depth, SEARCH_TIMEOUT_MS);
      if (scraped.kind === "failed") {
        // Our own side failed; that is not a search that returned nothing, so it breaks the empty run.
        emptySearches = 0;
        return { value: { kind: "failed", reason: scraped.reason }, loads: 0, blocked: null };
      }
      if (scraped.kind === "blocked") {
        emptySearches = 0;
        return { value: { kind: "failed", reason: scraped.reason }, loads: 1, blocked: scraped.reason };
      }
      if (scraped.rows.length > 0) {
        emptySearches = 0;
        return { value: { kind: "rows", rows: scraped.rows }, loads: depth, blocked: null };
      }
      emptySearches++;
      if (emptySearches >= EMPTY_SEARCHES_BLOCK) {
        // The block is reported once; research pauses, and this harvest search is told it was limited.
        emptySearches = 0;
        const reason = `${EMPTY_SEARCHES_BLOCK} searches in a row returned nothing`;
        return { value: { kind: "failed", reason }, loads: depth, blocked: reason };
      }
      return { value: { kind: "rows", rows: [] }, loads: depth, blocked: null };
    },
    { unlimited: true },
  );
  if (result.kind === "ran") return result.value;
  if (result.kind === "limited") return { kind: "limited", reason: result.reason };
  // An unlimited job is never paused today; if it ever were, the agent treats it as a limit.
  return { kind: "limited", reason: result.reason };
}

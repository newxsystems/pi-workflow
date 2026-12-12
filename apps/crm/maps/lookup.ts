// What research learns from Google Maps for one lead, through the scraper or the harvest's own search that day: its
// listing and its place in a customer's search.
import { GMAPS_IMAGE } from "../config.ts";
import { harvestListing } from "../harvest/db.ts";
import { dayOf } from "../twenty/load.ts";
import type { Company } from "../twenty/types.ts";
import type { CsvRow } from "./csv.ts";
import { mapsGate, type GateResult, type JobOutcome } from "./gate.ts";
import { toListing, type MapsListing } from "./listing.ts";
import { scrape } from "./scraper.ts";

/** A customer's search on Google Maps: the businesses in the order Maps listed them, and this one's position. */
export type MapsSearch =
  | { readonly status: "ok"; readonly query: string; readonly position: number | null; readonly results: string[] }
  | { readonly status: "paused" | "failed" | "skipped"; readonly note: string };

/**
 * `paused`: Google refused us lately, or the hourly budget is used; nobody may open Google now.
 * `failed`: the scraper could not run or read the page; the agent may read the listing by hand.
 */
export type MapsLookup =
  | { readonly status: "ok"; readonly readAt: string; readonly listing: MapsListing; readonly search: MapsSearch | null }
  | { readonly status: "not_found" | "paused" | "failed"; readonly note: string };

type ListingResult =
  | { readonly status: "ok"; readonly listing: MapsListing }
  | { readonly status: "not_found" | "paused" | "failed"; readonly note: string };

type Rows = { readonly kind: "rows"; readonly rows: CsvRow[] } | { readonly kind: "failed"; readonly reason: string };

type Ranked = { readonly placeId: string; readonly name: string };

/** A name and address search usually opens the place itself: one search page and one place page. */
const LISTING_LOADS = 2;
const LISTING_TIMEOUT_MS = 4 * 60_000;
/** One page of results is about 20 places, each opened once, plus the search page. */
const SEARCH_LOADS = 21;
const SEARCH_TIMEOUT_MS = 12 * 60_000;
const SHOWN_RESULTS = 20;
const PLACE_LIMIT = 2_000;
const SEARCH_LIMIT = 200;

// Keyed by day, so a listing or search is read at most once a day per host; bounded, and empty after a restart.
const places = new Map<string, MapsListing>();
const searches = new Map<string, Ranked[]>();
// The leads of one city start together; the same query asked twice at once runs once.
const pending = new Map<string, Promise<GateResult<Rows>>>();

/** Never throws: a lookup that cannot run says why, and the research type goes on without it. */
export async function lookupMaps(company: Company, today: string, withSearch: boolean): Promise<MapsLookup> {
  if (GMAPS_IMAGE === "") return { status: "failed", note: "GMAPS_IMAGE is empty, so the scraper is off" };
  try {
    const found = await findListing(company, today);
    if (found.status !== "ok") return found;
    const search = withSearch ? await searchFor(found.listing, company, today) : null;
    return { status: "ok", readAt: today, listing: found.listing, search };
  } catch (error) {
    return { status: "failed", note: `the lookup failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function findListing(company: Company, today: string): Promise<ListingResult> {
  const placeId = (company.placeId ?? "").trim();
  const cached = placeId === "" ? undefined : places.get(`${today}|${placeId}`) ?? fromHarvest(placeId, today);
  if (cached !== undefined) return { status: "ok", listing: cached };
  if (company.name === null || company.name.trim() === "") return { status: "failed", note: "the lead has no name to search for" };
  // The name and the street address, so Maps opens this one place instead of a list.
  const address = company.address;
  const query = [company.name, address?.addressStreet1, address?.addressCity, address?.addressState]
    .map((part) => (part ?? "").trim())
    .filter((part) => part !== "")
    .join(" ");
  const result = await scrapeOnce(`place|${today}|${query}`, query, LISTING_LOADS, LISTING_TIMEOUT_MS, false);
  if (result.kind === "paused") return { status: "paused", note: result.reason };
  if (result.kind === "limited") return { status: "paused", note: result.reason };
  if (result.value.kind === "failed") return { status: "failed", note: result.value.reason };
  const listings = remember(result.value.rows, today);
  // Without a place ID only a search that opened one place is certain to be this business.
  const match = placeId !== ""
    ? listings.find((listing) => listing.placeId === placeId)
    : listings.length === 1 ? listings[0] : undefined;
  if (match === undefined) {
    return {
      status: "not_found",
      note: `Google Maps showed ${String(listings.length)} places for "${query}", none with this lead's place ID`,
    };
  }
  return { status: "ok", listing: match };
}

/**
 * The listing the harvest's own search read today, so a lead it found costs no Google page. Only today's, because
 * `readAt` is today for the listing and the search alike.
 */
function fromHarvest(placeId: string, today: string): MapsListing | undefined {
  const stored = harvestListing(placeId);
  if (stored === undefined || dayOf(new Date(stored.readAt)) !== today) return undefined;
  return stored.listing;
}

async function searchFor(listing: MapsListing, company: Company, today: string): Promise<MapsSearch> {
  const city = (company.address?.addressCity ?? "").trim();
  const state = (company.address?.addressState ?? "").trim();
  if (listing.category === "" || city === "") return { status: "skipped", note: "the listing has no category or the lead has no city" };
  // What a customer would type: the listing's primary category in plain words, plus the city and state.
  const query = [listing.category.toLowerCase(), city, state].filter((part) => part !== "").join(" ");
  const key = `${today}|${query.toLowerCase()}`;
  let ranked = searches.get(key);
  if (ranked === undefined) {
    // A category search in a city that finds nothing is a refusal in disguise, so an empty result pauses like a block.
    const result = await scrapeOnce(`search|${key}`, query, SEARCH_LOADS, SEARCH_TIMEOUT_MS, true);
    if (result.kind === "paused") return { status: "paused", note: result.reason };
    if (result.kind === "limited") return { status: "paused", note: result.reason };
    if (result.value.kind === "failed") return { status: "failed", note: result.value.reason };
    // The tool writes places in the order Maps listed them, since it opens them one at a time (`-c 1`).
    ranked = remember(result.value.rows, today).map((entry) => ({ placeId: entry.placeId, name: entry.name }));
    setBounded(searches, key, ranked, SEARCH_LIMIT);
  }
  const index = ranked.findIndex((entry) => entry.placeId === listing.placeId);
  return {
    status: "ok",
    query,
    position: index < 0 ? null : index + 1,
    results: ranked.slice(0, SHOWN_RESULTS).map((entry) => entry.name),
  };
}

/** One scraper run through the gate; a query already running is shared, not run again. */
function scrapeOnce(key: string, query: string, expectedLoads: number, timeoutMs: number, emptyIsBlock: boolean): Promise<GateResult<Rows>> {
  const running = pending.get(key);
  if (running !== undefined) return running;
  const started = mapsGate
    .run(expectedLoads, async (): Promise<JobOutcome<Rows>> => {
      const result = await scrape(GMAPS_IMAGE, query, timeoutMs);
      if (result.kind === "failed") return { value: { kind: "failed", reason: result.reason }, loads: 0, blocked: null };
      if (result.kind === "blocked") return { value: { kind: "failed", reason: result.reason }, loads: 1, blocked: result.reason };
      if (emptyIsBlock && result.rows.length === 0) {
        const reason = `the search "${query}" returned no places`;
        return { value: { kind: "failed", reason }, loads: 1, blocked: reason };
      }
      return { value: { kind: "rows", rows: result.rows }, loads: result.rows.length + 1, blocked: null };
    })
    .finally(() => pending.delete(key));
  pending.set(key, started);
  return started;
}

/** Every place the scraper read is kept for the day, so a later lead in the same results costs no Google page. */
function remember(rows: readonly CsvRow[], today: string): MapsListing[] {
  const listings = rows.map(toListing);
  for (const listing of listings) {
    if (listing.placeId !== "") setBounded(places, `${today}|${listing.placeId}`, listing, PLACE_LIMIT);
  }
  return listings;
}

/** Keeps the map at `limit` entries by dropping the oldest. */
function setBounded<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

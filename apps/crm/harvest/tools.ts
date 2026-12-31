// The harvest tools an agent may call. Each call is scoped by the session's harvest run and reads the run's tags.
import type { Context } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { defineTool, sessionOf } from "../../../src/index.ts";
import { TWENTY } from "../config.ts";
import { toListing } from "../maps/listing.ts";
import { harvestCategories, harvestKeywords, harvestMoreKeywords, harvestProbes, harvestStopMinutes } from "../settings.ts";
import type { JsonObject } from "../twenty/json.ts";
import { currentCity } from "./current-city.ts";
import { submitAccepted } from "./create.ts";
import {
  addSearch,
  doneCityIds,
  ensureSquare,
  finishCity,
  placeRow,
  runCounts,
  setSquareStatus,
  squareRow,
  squaresOf,
  storeListing,
  storePlace,
  type NewPlace,
  type SquareRow,
  type SquareStatus,
} from "./db.ts";
import { duplicateOf } from "./duplicates.ts";
import {
  baseSquareId,
  centreOf,
  childIds,
  cities,
  contains,
  gridOf,
  MAX_DEPTH,
  quadrantOf,
  squareOf,
  type City,
} from "./geometry.ts";
import { categoryOf, detailsOf, isStrict } from "./place.ts";
import { searchSquare } from "./search.ts";
import { siteKeyOf } from "./site.ts";

const SquareId = str({ minLength: 1, maxLength: 40, description: "A square id of the current city, such as r3c5 or r3c5/2/0." });
const Reason = str({ minLength: 1, maxLength: 500, description: "Why, in one or two sentences." });

const CityId = str({ minLength: 1, maxLength: 20, description: "The city id harvest_city returned." });

const NoInput = obj({});
const CrawlSquare = obj({
  cityId: CityId,
  square: SquareId,
  keyword: str({ minLength: 1, maxLength: 60, description: "One of the keywords harvest_city returned." }),
  depth: opt(int({ minimum: 1, maximum: 3, description: "Pages of about 20 places to load; 1 when omitted." })),
});
const SplitSquare = obj({ cityId: CityId, square: SquareId, reason: Reason });
const CloseSquare = obj({
  cityId: CityId,
  square: SquareId,
  outcome: oneOf(["done", "empty"]),
  note: str({ minLength: 1, maxLength: 500, description: "What the square's searches showed." }),
});
const CloseCity = obj({
  cityId: CityId,
  note: str({ minLength: 1, maxLength: 500 }),
});

/** What `scopeOf` reads from the session tags the harvest workflow set: `harvest`, `goal` and `next`. */
type Scope = {
  readonly runKey: string;
  readonly goal: number;
  readonly nextRunAt: number;
  readonly stopBy: number;
};

async function scopeOf(api: ToolExecutionApi, context: Context): Promise<Scope> {
  const session = await sessionOf(api, context);
  const runKey = session?.tags["harvest"] ?? "";
  const goal = Number(session?.tags["goal"] ?? "");
  const next = Number(session?.tags["next"] ?? "");
  if (runKey === "" || !Number.isInteger(goal) || goal < 1 || !Number.isFinite(next) || next <= 0) {
    throw new Error("This tool call has no harvest scope.");
  }
  return { runKey, goal, nextRunAt: next, stopBy: next - harvestStopMinutes.get() * 60_000 };
}

function currentCityOrThrow(): City {
  const city = currentCity(doneCityIds());
  if (city === undefined) throw new Error("Every city in the list is done; call submit_leads and end the run.");
  return city;
}

/** The current city, if the call means it: square ids repeat in every city, and `harvest.cities` can change during a run. */
function askedCity(cityId: string): City {
  const city = currentCityOrThrow();
  if (city.id !== cityId) throw new Error(`The current city is ${city.name} (${city.id}) now, not ${cityId}; call harvest_city and go on with its square.`);
  return city;
}

function text(value: JsonObject) {
  return { output: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

/** The harvest's dense rule, in one place for the crawl answer, the city's searches and the depth rule. */
export function isDense(rows: number, inside: number, depth: number): boolean {
  return rows >= 15 * depth && inside * 2 >= rows;
}

/** The deepest square of a city that holds its centre and has already been used. */
export function centreSquare(city: City, squares: readonly SquareRow[]): string | undefined {
  const start = baseSquareId(city, city.centre);
  if (start === undefined) return undefined;
  const byId = new Map(squares.map((square) => [square.id, square]));
  let id = start;
  for (;;) {
    const record = byId.get(id);
    const square = squareOf(city, id);
    if (record?.status !== "split" || square === undefined) return id;
    id = `${id}/${String(quadrantOf(square, city.centre))}`;
  }
}

/** The next square to work: the nearest open square with searches, else the nearest open square without one, else the nearest unused base square. */
export function nextSquare(city: City, squares: readonly SquareRow[]): string | null {
  const centre = baseRowCol(city);
  if (centre === undefined) return null;
  const ring = (id: string): number => {
    const match = /^r(\d+)c(\d+)/.exec(id);
    if (match === null) return Number.MAX_SAFE_INTEGER;
    return Math.max(Math.abs(Number(match[1]) - centre.row), Math.abs(Number(match[2]) - centre.col));
  };
  const byRingThenId = (left: SquareRow, right: SquareRow): number =>
    ring(left.id) - ring(right.id) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const open = squares.filter((square) => square.status === "open").sort(byRingThenId);
  const started = open.find((square) => square.searches.length > 0);
  if (started !== undefined) return started.id;
  const fresh = open.find((square) => square.searches.length === 0);
  if (fresh !== undefined) return fresh.id;
  const used = new Set(squares.map((square) => square.id));
  const grid = gridOf(city);
  let best: { readonly id: string; readonly distance: number } | undefined;
  for (let row = 0; row < grid.rows; row++) {
    for (let col = 0; col < grid.cols; col++) {
      const id = `r${row}c${col}`;
      if (used.has(id)) continue;
      const distance = Math.max(Math.abs(row - centre.row), Math.abs(col - centre.col));
      // Row then column order is the loop's own order, so an equal distance keeps the earlier square.
      if (best === undefined || distance < best.distance) best = { id, distance };
    }
  }
  return best?.id ?? null;
}

/** The base grid position that holds the city's centre. */
function baseRowCol(city: City): { readonly row: number; readonly col: number } | undefined {
  const id = baseSquareId(city, city.centre);
  const match = id === undefined ? null : /^r(\d+)c(\d+)$/.exec(id);
  if (match === null) return undefined;
  return { row: Number(match[1]), col: Number(match[2]) };
}

export const harvestStatus = defineTool({
  name: "harvest_status",
  description:
    "The goal, this run's accepted and submitted counts, now, the next run, stopBy, and the current city. Call it " +
    "often: time decides when the run must submit and stop.",
  parameters: NoInput,
  replay: "safe",
  executionMode: "sequential",
  async execute(_input, api, context) {
    const scope = await scopeOf(api, context);
    const counts = runCounts(scope.runKey);
    const city = currentCity(doneCityIds());
    return text({
      run: scope.runKey,
      goal: scope.goal,
      accepted: counts.accepted,
      submitted: counts.submitted,
      now: new Date().toISOString(),
      nextRun: new Date(scope.nextRunAt).toISOString(),
      stopBy: new Date(scope.stopBy).toISOString(),
      city: city === undefined ? null : { id: city.id, name: city.name },
    });
  },
});

export const harvestCity = defineTool({
  name: "harvest_city",
  description:
    "The current city: name, bbox, grid size, the city's square counts by status, and nextSquare with that one " +
    "square's record (status, note, searches with keyword, depth, inside and dense, counts); never every square. " +
    "`keywords` holds the lists to search with: probes, first and more.",
  parameters: NoInput,
  replay: "safe",
  executionMode: "sequential",
  async execute(_input, api, context) {
    await scopeOf(api, context);
    const city = currentCityOrThrow();
    const grid = gridOf(city);
    const squares = squaresOf(city.id);
    const next = nextSquare(city, squares);
    const record = next === null ? undefined : squares.find((square) => square.id === next);
    const counts: Record<SquareStatus, number> = { open: 0, split: 0, done: 0, empty: 0 };
    for (const square of squares) counts[square.status] = (counts[square.status] ?? 0) + 1;
    return text({
      city,
      grid: { rows: grid.rows, cols: grid.cols },
      centreSquare: centreSquare(city, squares) ?? null,
      nextSquare: next,
      keywords: { probes: harvestProbes.get(), first: harvestKeywords.get(), more: harvestMoreKeywords.get() },
      square: record === undefined ? null : {
        id: record.id,
        status: record.status,
        note: record.note,
        searches: record.searches.map((search) => ({
          keyword: search.keyword,
          depth: search.depth,
          inside: search.inside,
          dense: isDense(search.rows, search.inside, search.depth),
        })),
        rows: record.searches.reduce((sum, search) => sum + search.rows, 0),
        inside: record.searches.reduce((sum, search) => sum + search.inside, 0),
        newInside: record.searches.reduce((sum, search) => sum + search.newInside, 0),
      },
      counts,
    });
  },
});

export const closeCity = defineTool({
  name: "close_city",
  description:
    "Marks a city done. Work it until it is exhausted first. Closing a city that is already done returns the same " +
    "answer; a city that is not the current one, or that still has a nextSquare, is refused.",
  parameters: CloseCity,
  replay: "safe",
  executionMode: "sequential",
  async execute(input, api, context) {
    await scopeOf(api, context);
    const city = cities().find((entry) => entry.id === input.cityId);
    if (city === undefined) throw new Error(`${input.cityId} is not a city of cities-ca.json.`);
    // Done first: a replay of this call after its write gets the same answer instead of closing the next city.
    if (doneCityIds().has(city.id)) return text({ city: city.id, name: city.name, status: "done" });
    const current = currentCity(doneCityIds());
    if (current === undefined || current.id !== city.id) {
      throw new Error(`${city.name} is not the current city; ${current === undefined ? "every city is done" : `${current.name} is`}.`);
    }
    const next = nextSquare(city, squaresOf(city.id));
    if (next !== null) throw new Error(`${city.name} still has square ${next} to work; close_city needs no next square.`);
    finishCity(city.id, input.note.trim());
    return text({ city: city.id, name: city.name, status: "done" });
  },
});

export const crawlSquare = defineTool({
  name: "crawl_square",
  description:
    "One fast Google Maps search for one keyword around a square's centre, loading depth pages. Every new strict " +
    "place inside the square is checked for duplicates and stored as an accepted lead or a duplicate; it returns " +
    "the counts and this run's total. It accepts only the square harvest_city calls nextSquare, and refuses after " +
    "stopBy, at the goal, any other square, the same keyword and depth twice, and depth above 1 without a dense " +
    "smaller search.",
  parameters: CrawlSquare,
  replay: "safe",
  executionMode: "sequential",
  async execute(input, api, context) {
    const scope = await scopeOf(api, context);
    const now = Date.now();
    if (now > scope.stopBy) {
      throw new Error(`It is ${new Date(now).toISOString()} and stopBy was ${new Date(scope.stopBy).toISOString()}; call submit_leads and end the turn.`);
    }
    const counts = runCounts(scope.runKey);
    const total = counts.accepted + counts.submitted;
    if (total >= scope.goal) {
      throw new Error(`The goal of ${String(scope.goal)} is reached (${String(total)} accepted or submitted); call submit_leads and end with done.`);
    }
    const city = askedCity(input.cityId);
    const square = squareOf(city, input.square);
    if (square === undefined) throw new Error(`${input.square} is not a square of ${city.name}'s grid.`);
    const recorded = squareRow(city.id, square.id);
    const next = nextSquare(city, squaresOf(city.id));
    if (next === null) throw new Error("The current city has no next square; call close_city.");
    if (square.id !== next) throw new Error(`Square ${square.id} is not next; crawl_square accepts only ${next}.`);
    const keyword = input.keyword.trim().toLowerCase();
    const keywords = [...harvestProbes.get(), ...harvestKeywords.get(), ...harvestMoreKeywords.get()];
    // A keyword taken off the lists stays allowed where it was already searched, or a dense square could not be finished.
    if (!keywords.includes(keyword) && !(recorded?.searches ?? []).some((search) => search.keyword === keyword)) {
      throw new Error(`${input.keyword} is not a harvest probe or keyword: ${keywords.join(", ")}.`);
    }
    const depth = input.depth ?? 1;
    if ((recorded?.searches ?? []).some((search) => search.keyword === keyword && search.depth === depth)) {
      throw new Error(`Square ${square.id} was already searched with "${keyword}" at depth ${String(depth)}.`);
    }
    if (depth > 1) {
      const previous = (recorded?.searches ?? []).find((search) => search.keyword === keyword && search.depth === depth - 1);
      const previousDense = previous !== undefined && isDense(previous.rows, previous.inside, previous.depth);
      if (square.depth < MAX_DEPTH || !previousDense) {
        throw new Error(`Depth ${String(depth)} is only for a 500 m square whose depth ${String(depth - 1)} "${keyword}" search came back dense.`);
      }
    }
    // The square is stored when it is first used, before the search, so a crash still leaves the square recorded.
    ensureSquare(city.id, square.id);
    const centre = centreOf(square);
    const found = await searchSquare(keyword, centre, depth);
    if (found.kind === "limited") {
      throw new Error(`Google limited this search: square ${square.id}, keyword "${keyword}": ${found.reason}`);
    }
    if (found.kind === "failed") throw new Error(found.reason);
    // Research reads these instead of opening Google again: every strict-category place's listing, inside the square or not.
    const readAt = new Date().toISOString();
    const categories = harvestCategories.get();
    for (const row of found.rows) {
      const listing = toListing(row);
      if (listing.placeId !== "" && categories.includes(listing.category)) storeListing(listing, readAt);
    }

    const leads: string[] = [];
    let inside = 0;
    let duplicates = 0;
    let nonStrict = 0;
    let known = 0;
    for (const row of found.rows) {
      const details = detailsOf(row);
      if (details.lat === null || details.lng === null || !contains(square, { lat: details.lat, lng: details.lng })) continue;
      inside++;
      const placeId = (row["place_id"] ?? "").trim();
      if (placeId === "") {
        nonStrict++;
        continue;
      }
      if (placeRow(placeId) !== undefined) {
        known++;
        continue;
      }
      const category = categoryOf(row);
      const siteKey = siteKeyOf(details.website);
      if (!isStrict(categories, category, details, siteKey)) {
        nonStrict++;
        continue;
      }
      const place: NewPlace = { placeId, siteKey, category, cityId: city.id, squareId: square.id, runKey: scope.runKey, details };
      const duplicate = await duplicateOf(TWENTY, placeId, siteKey);
      if (duplicate !== undefined) {
        storePlace(place, "duplicate", duplicate.detail);
        duplicates++;
        continue;
      }
      storePlace(place, "accepted", null);
      leads.push(details.name);
    }
    addSearch(city.id, square.id, {
      keyword,
      depth,
      rows: found.rows.length,
      inside,
      newInside: leads.length + duplicates,
      at: new Date().toISOString(),
    });
    const dense = isDense(found.rows.length, inside, depth);
    const after = runCounts(scope.runKey);
    const accepted = after.accepted + after.submitted;
    return text({
      square: square.id,
      keyword,
      depth,
      rows: found.rows.length,
      inside,
      leads,
      duplicates,
      nonStrict,
      known,
      dense,
      accepted,
      goal: scope.goal,
      goalReached: accepted >= scope.goal,
    });
  },
});

export const splitSquare = defineTool({
  name: "split_square",
  description:
    "Splits an open square into four children (south-west, south-east, north-west, north-east) and returns their ids. " +
    "A 500 m square cannot be split. Calling it for a split square returns the same children.",
  parameters: SplitSquare,
  replay: "safe",
  executionMode: "sequential",
  async execute(input, api, context) {
    await scopeOf(api, context);
    const city = askedCity(input.cityId);
    const square = squareOf(city, input.square);
    if (square === undefined) throw new Error(`${input.square} is not a square of ${city.name}'s grid.`);
    if (square.depth >= MAX_DEPTH) throw new Error(`${square.id} is already 500 m, the smallest square; it cannot be split.`);
    const recorded = squareRow(city.id, square.id);
    if (recorded !== undefined && (recorded.status === "done" || recorded.status === "empty")) {
      throw new Error(`Square ${square.id} is ${recorded.status}; it is not split.`);
    }
    const children = childIds(square);
    // Children first: a crash before the parent's split leaves it open, and the next call finishes the same split.
    for (const child of children) ensureSquare(city.id, child);
    setSquareStatus(city.id, square.id, "split", input.reason.trim());
    return text({ square: square.id, children: [...children] });
  },
});

export const closeSquare = defineTool({
  name: "close_square",
  description: "Records the outcome: `empty` for a skipped square, `done` for a worked one. A split square is refused.",
  parameters: CloseSquare,
  replay: "safe",
  executionMode: "sequential",
  async execute(input, api, context) {
    await scopeOf(api, context);
    const city = askedCity(input.cityId);
    const square = squareOf(city, input.square);
    if (square === undefined) throw new Error(`${input.square} is not a square of ${city.name}'s grid.`);
    const recorded = squareRow(city.id, square.id);
    if (recorded?.status === "split") throw new Error(`Square ${square.id} is split; close its children instead.`);
    const note = input.note.trim();
    setSquareStatus(city.id, square.id, input.outcome, note === "" ? null : note);
    return text({ square: square.id, status: input.outcome });
  },
});

export const submitLeads = defineTool({
  name: "submit_leads",
  description:
    "Creates every accepted place of this run in Twenty. A place that is already there, by place ID or website, is " +
    "marked duplicate instead. Call it before every sleep and before ending.",
  parameters: NoInput,
  replay: "safe",
  executionMode: "sequential",
  async execute(_input, api, context) {
    const scope = await scopeOf(api, context);
    const submitted = await submitAccepted(TWENTY, scope.runKey);
    return text({ created: submitted.created, duplicates: submitted.duplicates });
  },
});

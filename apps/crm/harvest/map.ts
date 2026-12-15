// The CRM harvest map dashboard: bundled Leaflet UI at `/app/harvest/` and live SQLite JSON API under `/app/harvest/api/`.
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { bundleUi, defineUiRoute, jsonResponse, type AppRoute, type AppRouteContext } from "../../../src/index.ts";
import {
  cityRecords,
  placeCountsByCity,
  placeCountsBySquare,
  placesOfSquare,
  squareOverviews,
  squaresOf,
  type PlaceCounts,
  type SquareOverviewRow,
  type SquareRow,
} from "./db.ts";
import { centreOf, childIds, cities, gridOf, squareOf, type Bbox, type City, type LatLng, type Square } from "./geometry.ts";
import { centreSquare, isDense, nextSquare } from "./tools.ts";

const HERE = import.meta.dirname;
const BASE_PATH = "/app/harvest";
const EMPTY_PLACES: PlaceCounts = { accepted: 0, submitted: 0, duplicate: 0 };

type CityLifecycle = "done" | "active" | "pending";
type LeafStatus = "done" | "empty" | "open" | "untouched";

type CoverageStats = {
  readonly crawledPct: number;
  readonly donePct: number;
  readonly emptyPct: number;
  readonly openPct: number;
  readonly untouchedPct: number;
};

type GridCounts = {
  readonly done: number;
  readonly empty: number;
  readonly open: number;
  readonly split: number;
  readonly untouched: number;
};

type CityOverviewItem = {
  readonly id: string;
  readonly name: string;
  readonly kind: "city" | "cdp";
  readonly population: number;
  readonly landKm2: number;
  readonly status: CityLifecycle;
  readonly started: boolean;
  readonly note: string | null;
  readonly updatedAt: string | null;
  readonly grid: { readonly rows: number; readonly cols: number; readonly baseCount: number };
  readonly counts: GridCounts;
  readonly coverage: CoverageStats;
  readonly places: PlaceCounts;
};

type CitySummary = CityOverviewItem & {
  readonly centre: LatLng;
  readonly bbox: Bbox;
};

type SearchView = {
  readonly keyword: string;
  readonly depth: number;
  readonly rows: number;
  readonly inside: number;
  readonly newInside: number;
  readonly dense: boolean;
  readonly at: string;
};

type LeafSquareView = {
  readonly id: string;
  readonly depth: number;
  readonly sizeM: number;
  readonly bbox: Bbox;
  readonly centre: LatLng;
  readonly status: LeafStatus;
  readonly isNext: boolean;
  readonly isCentre: boolean;
  readonly note: string | null;
  readonly updatedAt: string | null;
  readonly searches: readonly SearchView[];
  readonly places: PlaceCounts;
};

const CITY_BY_ID: ReadonlyMap<string, City> = new Map(cities().map((city) => [city.id, city]));

/** Builds the mounted Harvest Map dashboard route for `apps/crm/app.ts`. */
export function harvestMapRoute(): AppRoute {
  return defineUiRoute({
    path: BASE_PATH,
    label: "Harvest Map",
    ui: bundleUi({
      basePath: BASE_PATH,
      title: "Harvest Map — pi-workflows",
      main: join(HERE, "../ui/harvest-map/main.tsx"),
      style: join(HERE, "../ui/harvest-map/style.css"),
    }),
    csp: {
      imgSrc: ["https://tile.openstreetmap.org", "https://server.arcgisonline.com"],
    },
    referrerPolicy: "strict-origin-when-cross-origin",
    api: handleApi,
  });
}

function sendCompressedJson(ctx: AppRouteContext, payload: unknown): void {
  if (ctx.response.writableEnded || ctx.response.headersSent) return;
  const accept = ctx.request.headers["accept-encoding"];
  const encoding = Array.isArray(accept) ? accept.join(",") : (accept ?? "");
  if (!/\bgzip\b/i.test(encoding)) {
    jsonResponse(ctx.response, 200, payload);
    return;
  }
  const body = gzipSync(Buffer.from(JSON.stringify(payload) ?? "", "utf8"));
  ctx.response.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "content-encoding": "gzip",
    vary: "accept-encoding",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-length": body.byteLength,
  });
  ctx.response.end(body);
}

function handleApi(ctx: AppRouteContext): void {
  if (ctx.request.method !== "GET" && ctx.request.method !== "HEAD") {
    jsonResponse(ctx.response, 405, { error: "Method not allowed" });
    return;
  }
  const segments = ctx.subpath.split("/").filter((segment) => segment !== "");
  if (segments.length === 1 && segments[0] === "cities") {
    sendCompressedJson(ctx, buildCitiesResponse());
    return;
  }
  if (segments.length === 2 && segments[0] === "cities") {
    const cityId = decodeSegment(segments[1]);
    if (cityId === undefined) {
      jsonResponse(ctx.response, 400, { error: "Invalid city id" });
      return;
    }
    const city = CITY_BY_ID.get(cityId);
    if (city === undefined) {
      jsonResponse(ctx.response, 404, { error: "City not found" });
      return;
    }
    sendCompressedJson(ctx, buildCityDetail(city));
    return;
  }
  if (segments.length === 3 && segments[0] === "cities" && segments[2] === "places") {
    const cityId = decodeSegment(segments[1]);
    if (cityId === undefined) {
      jsonResponse(ctx.response, 400, { error: "Invalid city id" });
      return;
    }
    const city = CITY_BY_ID.get(cityId);
    if (city === undefined) {
      jsonResponse(ctx.response, 404, { error: "City not found" });
      return;
    }
    const squareId = ctx.url.searchParams.get("square")?.trim() ?? "";
    if (squareId === "" || squareOf(city, squareId) === undefined) {
      jsonResponse(ctx.response, 400, { error: "Invalid square id" });
      return;
    }
    jsonResponse(ctx.response, 200, {
      cityId: city.id,
      squareId,
      places: placesOfSquare(city.id, squareId),
    });
    return;
  }
  jsonResponse(ctx.response, 404, { error: "Not found" });
}

function buildCitiesResponse() {
  const closed = cityRecords();
  const byCity = groupSquaresByCity(squareOverviews());
  const placesByCity = placeCountsByCity();
  const activeCity = cities().find((city) => closed.get(city.id)?.status !== "done");
  const activeCityId = activeCity?.id ?? null;

  let citiesDone = 0;
  let citiesStarted = 0;
  let accepted = 0;
  let submitted = 0;
  let duplicate = 0;
  let squaresDone = 0;
  let squaresEmpty = 0;
  let squaresOpen = 0;
  let squaresSplit = 0;

  const list: CityOverviewItem[] = cities().map((city) => {
    const record = closed.get(city.id);
    const rows = byCity.get(city.id) ?? [];
    const places = placesByCity.get(city.id) ?? EMPTY_PLACES;
    const summary = summarizeCity(city, record, rows, places, activeCityId);
    if (summary.status === "done") citiesDone++;
    if (summary.started) citiesStarted++;
    accepted += places.accepted;
    submitted += places.submitted;
    duplicate += places.duplicate;
    squaresDone += summary.counts.done;
    squaresEmpty += summary.counts.empty;
    squaresOpen += summary.counts.open;
    squaresSplit += summary.counts.split;
    const { centre: _centre, bbox: _bbox, ...item } = summary;
    return item;
  });

  return {
    generatedAt: new Date().toISOString(),
    activeCityId,
    totals: {
      cities: list.length,
      citiesDone,
      citiesStarted,
      accepted,
      submitted,
      duplicate,
      squaresDone,
      squaresEmpty,
      squaresOpen,
      squaresSplit,
    },
    cities: list,
  };
}

function buildCityDetail(city: City) {
  const closed = cityRecords();
  const activeCityId = cities().find((entry) => closed.get(entry.id)?.status !== "done")?.id ?? null;
  const record = closed.get(city.id);
  const rows = squaresOf(city.id);
  const byId = new Map<string, SquareRow>(rows.map((row) => [row.id, row]));
  const placesBySquare = placeCountsBySquare(city.id);
  const grid = gridOf(city);
  const next = nextSquare(city, rows);
  const centreId = centreSquare(city, rows) ?? null;

  const squares: LeafSquareView[] = [];
  const totals = { accepted: 0, submitted: 0, duplicate: 0 };
  for (const counts of placesBySquare.values()) {
    totals.accepted += counts.accepted;
    totals.submitted += counts.submitted;
    totals.duplicate += counts.duplicate;
  }

  const walk = (id: string): void => {
    const geometry = squareOf(city, id);
    if (geometry === undefined) return;
    const row = byId.get(id);
    if (row === undefined) {
      squares.push(untouchedLeaf(geometry, id === next, id === centreId, placesBySquare.get(id) ?? EMPTY_PLACES));
      return;
    }
    if (row.status === "split") {
      for (const child of childIds(geometry)) walk(child);
      return;
    }
    squares.push(recordedLeaf(geometry, row, id === next, id === centreId, placesBySquare.get(id) ?? EMPTY_PLACES));
  };

  for (let rowIndex = 0; rowIndex < grid.rows; rowIndex++) {
    for (let colIndex = 0; colIndex < grid.cols; colIndex++) {
      walk(`r${rowIndex}c${colIndex}`);
    }
  }

  const overviewRows: SquareOverviewRow[] = rows.map((row) => ({
    cityId: row.cityId,
    id: row.id,
    status: row.status,
    updatedAt: row.updatedAt,
  }));
  const summary = summarizeCity(city, record, overviewRows, totals, activeCityId);

  return {
    generatedAt: new Date().toISOString(),
    city: summary,
    centreSquare: centreId,
    nextSquare: next,
    squares,
  };
}

function summarizeCity(
  city: City,
  record: { readonly status: string; readonly note: string | null; readonly updatedAt: string } | undefined,
  rows: readonly SquareOverviewRow[],
  places: PlaceCounts,
  activeCityId: string | null,
): CitySummary {
  const grid = gridOf(city);
  const baseCount = grid.rows * grid.cols;
  const status: CityLifecycle =
    record?.status === "done" ? "done" : city.id === activeCityId ? "active" : "pending";
  const started = status === "done" || rows.length > 0;
  let updatedAt: string | null = record?.updatedAt ?? null;
  for (const row of rows) {
    if (updatedAt === null || row.updatedAt > updatedAt) updatedAt = row.updatedAt;
  }

  if (rows.length === 0) {
    return {
      id: city.id,
      name: city.name,
      kind: city.kind,
      population: city.population,
      landKm2: city.landKm2,
      centre: city.centre,
      bbox: city.bbox,
      status,
      started,
      note: record?.note ?? null,
      updatedAt,
      grid: { rows: grid.rows, cols: grid.cols, baseCount },
      counts: { done: 0, empty: 0, open: 0, split: 0, untouched: baseCount },
      coverage: { crawledPct: 0, donePct: 0, emptyPct: 0, openPct: 0, untouchedPct: 100 },
      places,
    };
  }

  const byId = new Map<string, SquareOverviewRow>(rows.map((row) => [row.id, row]));
  let done = 0;
  let empty = 0;
  let open = 0;
  let split = 0;
  let untouched = 0;
  let doneArea = 0;
  let emptyArea = 0;
  let openArea = 0;
  let untouchedArea = 0;

  const walk = (id: string, depth: number): void => {
    const weight = 1 / 4 ** depth;
    const row = byId.get(id);
    if (row === undefined) {
      untouched++;
      untouchedArea += weight;
      return;
    }
    if (row.status === "split") {
      split++;
      const geometry = squareOf(city, id);
      if (geometry === undefined) return;
      for (const child of childIds(geometry)) walk(child, depth + 1);
      return;
    }
    if (row.status === "done") {
      done++;
      doneArea += weight;
    } else if (row.status === "empty") {
      empty++;
      emptyArea += weight;
    } else {
      open++;
      openArea += weight;
    }
  };

  for (let rowIndex = 0; rowIndex < grid.rows; rowIndex++) {
    for (let colIndex = 0; colIndex < grid.cols; colIndex++) {
      walk(`r${rowIndex}c${colIndex}`, 0);
    }
  }

  const donePct = percent(doneArea, baseCount);
  const emptyPct = percent(emptyArea, baseCount);
  const openPct = percent(openArea, baseCount);
  const untouchedPct = percent(untouchedArea, baseCount);
  const crawledPct = percent(doneArea + emptyArea, baseCount);

  return {
    id: city.id,
    name: city.name,
    kind: city.kind,
    population: city.population,
    landKm2: city.landKm2,
    centre: city.centre,
    bbox: city.bbox,
    status,
    started,
    note: record?.note ?? null,
    updatedAt,
    grid: { rows: grid.rows, cols: grid.cols, baseCount },
    counts: { done, empty, open, split, untouched },
    coverage: { crawledPct, donePct, emptyPct, openPct, untouchedPct },
    places,
  };
}

function untouchedLeaf(
  geometry: Square,
  isNext: boolean,
  isCentre: boolean,
  places: PlaceCounts,
): LeafSquareView {
  return {
    id: geometry.id,
    depth: geometry.depth,
    sizeM: 4_000 / 2 ** geometry.depth,
    bbox: geometry.bbox,
    centre: centreOf(geometry),
    status: "untouched",
    isNext,
    isCentre,
    note: null,
    updatedAt: null,
    searches: [],
    places,
  };
}

function recordedLeaf(
  geometry: Square,
  row: SquareRow,
  isNext: boolean,
  isCentre: boolean,
  places: PlaceCounts,
): LeafSquareView {
  const status: LeafStatus = row.status === "done" || row.status === "empty" ? row.status : "open";
  return {
    id: geometry.id,
    depth: geometry.depth,
    sizeM: 4_000 / 2 ** geometry.depth,
    bbox: geometry.bbox,
    centre: centreOf(geometry),
    status,
    isNext,
    isCentre,
    note: row.note,
    updatedAt: row.updatedAt,
    searches: row.searches.map((search) => ({
      keyword: search.keyword,
      depth: search.depth,
      rows: search.rows,
      inside: search.inside,
      newInside: search.newInside,
      dense: isDense(search.rows, search.inside, search.depth),
      at: search.at,
    })),
    places,
  };
}

function groupSquaresByCity(rows: readonly SquareOverviewRow[]): Map<string, SquareOverviewRow[]> {
  const map = new Map<string, SquareOverviewRow[]>();
  for (const row of rows) {
    const list = map.get(row.cityId);
    if (list === undefined) map.set(row.cityId, [row]);
    else list.push(row);
  }
  return map;
}

function percent(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

function decodeSegment(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === "") return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

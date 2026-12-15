// The harvest's own small SQLite database: the cities closed, the squares used, every place found and the listings
// its searches read, all upserts.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HARVEST_DATABASE } from "../config.ts";
import type { MapsListing } from "../maps/listing.ts";
import type { PlaceDetails } from "./place.ts";

export type SquareStatus = "open" | "split" | "done" | "empty";
export type Verdict = "accepted" | "submitted" | "duplicate";

/** One `crawl_square` call, as `squares.searches` keeps it. */
export type SearchRecord = {
  readonly keyword: string;
  readonly depth: number;
  readonly rows: number;
  readonly inside: number;
  readonly newInside: number;
  readonly at: string;
};

export type SquareRow = {
  readonly cityId: string;
  readonly id: string;
  readonly status: SquareStatus;
  readonly searches: readonly SearchRecord[];
  readonly note: string | null;
  readonly updatedAt: string;
};

/** One city row as the `cities` table records it when closed. */
export type CityRecord = {
  readonly id: string;
  readonly status: string;
  readonly note: string | null;
  readonly updatedAt: string;
};

/** Compact square state used by the map overview without parsing search histories. */
export type SquareOverviewRow = {
  readonly cityId: string;
  readonly id: string;
  readonly status: SquareStatus;
  readonly searchCount: number;
  readonly updatedAt: string;
};

/** Place counts grouped by verdict. */
export type PlaceCounts = {
  readonly accepted: number;
  readonly submitted: number;
  readonly duplicate: number;
};

/** One place inside a square, enriched from `listings` so names and links remain visible after submission. */
export type SquarePlaceSummary = {
  readonly placeId: string;
  readonly name: string;
  readonly category: string;
  readonly verdict: Verdict;
  readonly website: string;
  readonly address: string;
  readonly link: string;
  readonly runKey: string;
  readonly reason: string | null;
  readonly companyId: string | null;
  readonly firstSeen: string;
};

export type PlaceRow = {
  readonly placeId: string;
  readonly siteKey: string | null;
  readonly category: string;
  readonly cityId: string;
  readonly squareId: string;
  readonly verdict: Verdict;
  readonly runKey: string;
  readonly reason: string | null;
  readonly companyId: string | null;
  readonly firstSeen: string;
  readonly details: PlaceDetails | null;
};

/** One strict place a search found inside its square, before the database knows it. */
export type NewPlace = {
  readonly placeId: string;
  readonly siteKey: string | null;
  readonly category: string;
  readonly cityId: string;
  readonly squareId: string;
  readonly runKey: string;
  readonly details: PlaceDetails;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cities (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  note TEXT,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS squares (
  city_id TEXT NOT NULL,
  id TEXT NOT NULL,
  status TEXT NOT NULL,
  searches TEXT NOT NULL,
  note TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (city_id, id)
) STRICT;
CREATE TABLE IF NOT EXISTS places (
  place_id TEXT PRIMARY KEY,
  site_key TEXT,
  category TEXT NOT NULL,
  city_id TEXT NOT NULL,
  square_id TEXT NOT NULL,
  verdict TEXT NOT NULL,
  run_key TEXT NOT NULL,
  reason TEXT,
  company_id TEXT,
  first_seen TEXT NOT NULL,
  details TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS listings (
  place_id TEXT PRIMARY KEY,
  listing TEXT NOT NULL,
  read_at TEXT NOT NULL
) STRICT;
`;

const database = open();

function open(): DatabaseSync {
  mkdirSync(dirname(HARVEST_DATABASE), { recursive: true });
  const db = new DatabaseSync(HARVEST_DATABASE);
  db.exec(SCHEMA);
  return db;
}

/** Every city that has been closed, by id; a city without a row is still open. */
export function doneCityIds(): ReadonlySet<string> {
  const rows = database.prepare("SELECT id FROM cities WHERE status = 'done'").all();
  return new Set(rows.map((row) => text(row, "id")));
}

export function finishCity(cityId: string, note: string): void {
  database
    .prepare(
      "INSERT INTO cities (id, status, note, updated_at) VALUES (?, 'done', ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET status = 'done', note = excluded.note, updated_at = excluded.updated_at",
    )
    .run(cityId, note, now());
}

export function squareRow(cityId: string, id: string): SquareRow | undefined {
  const row = database
    .prepare("SELECT city_id, id, status, searches, note, updated_at FROM squares WHERE city_id = ? AND id = ?")
    .get(cityId, id);
  return row === undefined ? undefined : squareRowOf(row);
}

export function squaresOf(cityId: string): SquareRow[] {
  const rows = database
    .prepare("SELECT city_id, id, status, searches, note, updated_at FROM squares WHERE city_id = ? ORDER BY id")
    .all(cityId);
  return rows.map(squareRowOf);
}

/** Every recorded city row, keyed by city id. */
export function cityRecords(): Map<string, CityRecord> {
  const rows = database.prepare("SELECT id, status, note, updated_at FROM cities").all();
  const map = new Map<string, CityRecord>();
  for (const row of rows) {
    const id = text(row, "id");
    map.set(id, {
      id,
      status: text(row, "status"),
      note: nullableText(row, "note"),
      updatedAt: text(row, "updated_at"),
    });
  }
  return map;
}

/** Lightweight square states across every city for the map overview. */
export function squareOverviews(): SquareOverviewRow[] {
  const rows = database
    .prepare(
      "SELECT city_id, id, status, CASE WHEN json_valid(searches) THEN json_array_length(searches) ELSE 0 END AS search_count, " +
        "updated_at FROM squares",
    )
    .all();
  return rows.map((row) => ({
    cityId: text(row, "city_id"),
    id: text(row, "id"),
    status: squareStatusOf(text(row, "status")),
    searchCount: number(row, "search_count"),
    updatedAt: text(row, "updated_at"),
  }));
}

/** Place counts per city, grouped by verdict. */
export function placeCountsByCity(): Map<string, PlaceCounts> {
  const rows = database.prepare("SELECT city_id, verdict, COUNT(*) AS count FROM places GROUP BY city_id, verdict").all();
  return groupPlaceCounts(rows, "city_id");
}

/** Place counts per (city_id, square_id) across every city, keyed as `${cityId}:${squareId}`. */
export function placeCountsByCitySquare(): Map<string, PlaceCounts> {
  const rows = database
    .prepare("SELECT city_id, square_id, verdict, COUNT(*) AS count FROM places GROUP BY city_id, square_id, verdict")
    .all();
  const counts = new Map<string, { accepted: number; submitted: number; duplicate: number }>();
  for (const row of rows) {
    const key = `${text(row, "city_id")}:${text(row, "square_id")}`;
    const current = counts.get(key) ?? { accepted: 0, submitted: 0, duplicate: 0 };
    const verdict = text(row, "verdict");
    const count = number(row, "count");
    if (verdict === "accepted") current.accepted += count;
    else if (verdict === "submitted") current.submitted += count;
    else if (verdict === "duplicate") current.duplicate += count;
    counts.set(key, current);
  }
  return counts;
}

/** Places recorded in one square, joined with `listings` so details stay visible after submission. */
export function placesOfSquare(cityId: string, squareId: string): SquarePlaceSummary[] {
  const rows = database
    .prepare(
      "SELECT p.place_id, p.site_key, p.category, p.verdict, p.run_key, p.reason, p.company_id, p.first_seen, " +
        "p.details, l.listing FROM places p LEFT JOIN listings l ON l.place_id = p.place_id " +
        "WHERE p.city_id = ? AND p.square_id = ? ORDER BY p.first_seen DESC",
    )
    .all(cityId, squareId);
  return rows.map(squarePlaceSummaryOf);
}

/** A square is stored when the agent first uses it; a second call changes nothing. */
export function ensureSquare(cityId: string, id: string): void {
  database
    .prepare("INSERT INTO squares (city_id, id, status, searches, note, updated_at) VALUES (?, ?, 'open', '[]', NULL, ?) ON CONFLICT(city_id, id) DO NOTHING")
    .run(cityId, id, now());
}

export function setSquareStatus(cityId: string, id: string, status: SquareStatus, note: string | null): void {
  ensureSquare(cityId, id);
  database.prepare("UPDATE squares SET status = ?, note = ?, updated_at = ? WHERE city_id = ? AND id = ?").run(status, note, now(), cityId, id);
}

export function addSearch(cityId: string, id: string, search: SearchRecord): void {
  const current = squareRow(cityId, id);
  ensureSquare(cityId, id);
  const searches = [...(current?.searches ?? []), search];
  database.prepare("UPDATE squares SET searches = ?, updated_at = ? WHERE city_id = ? AND id = ?").run(JSON.stringify(searches), now(), cityId, id);
}

export function placeRow(placeId: string): PlaceRow | undefined {
  const row = database.prepare("SELECT * FROM places WHERE place_id = ?").get(placeId);
  return row === undefined ? undefined : placeRowOf(row);
}

/**
 * Stores one new strict place as this run's `accepted` lead or as `duplicate`. Existing rows are left alone: a place is
 * only checked once, and a crash replay finds it here and counts it known.
 */
export function storePlace(place: NewPlace, verdict: "accepted" | "duplicate", reason: string | null): void {
  database
    .prepare(
      "INSERT INTO places (place_id, site_key, category, city_id, square_id, verdict, run_key, reason, company_id, first_seen, details) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?) ON CONFLICT(place_id) DO NOTHING",
    )
    .run(
      place.placeId,
      place.siteKey,
      place.category,
      place.cityId,
      place.squareId,
      verdict,
      place.runKey,
      reason,
      now(),
      verdict === "accepted" ? JSON.stringify(place.details) : null,
    );
}

export function markDuplicate(placeId: string, reason: string): void {
  database.prepare("UPDATE places SET verdict = 'duplicate', reason = ?, details = NULL WHERE place_id = ?").run(reason, placeId);
}

export function markSubmitted(placeId: string, companyId: string): void {
  database.prepare("UPDATE places SET verdict = 'submitted', company_id = ?, details = NULL WHERE place_id = ?").run(companyId, placeId);
}

/** This run's accepted and its already-submitted places, the two halves of its progress. */
export function runCounts(runKey: string): { readonly accepted: number; readonly submitted: number } {
  const rows = database
    .prepare("SELECT verdict, COUNT(*) AS count FROM places WHERE run_key = ? AND verdict IN ('accepted', 'submitted') GROUP BY verdict")
    .all(runKey);
  let accepted = 0;
  let submitted = 0;
  for (const row of rows) {
    if (text(row, "verdict") === "accepted") accepted = number(row, "count");
    else submitted = number(row, "count");
  }
  return { accepted, submitted };
}

/** Every accepted place of one run, or of every run when `runKey` is undefined (the leftovers step). */
export function acceptedPlaces(runKey: string | undefined): PlaceRow[] {
  const rows = runKey === undefined
    ? database.prepare("SELECT * FROM places WHERE verdict = 'accepted' ORDER BY first_seen").all()
    : database.prepare("SELECT * FROM places WHERE verdict = 'accepted' AND run_key = ? ORDER BY first_seen").all(runKey);
  return rows.map(placeRowOf);
}

/** An accepted or submitted place with this website key, other than `placeId` itself. */
export function acceptedWithSiteKey(siteKey: string, placeId: string): PlaceRow | undefined {
  const row = database
    .prepare("SELECT * FROM places WHERE site_key = ? AND place_id <> ? AND verdict IN ('accepted', 'submitted') LIMIT 1")
    .get(siteKey, placeId);
  return row === undefined ? undefined : placeRowOf(row);
}

/** Keeps the newest listing a harvest search read for a place, for research to use instead of opening Google again. */
export function storeListing(listing: MapsListing, readAt: string): void {
  database
    .prepare(
      "INSERT INTO listings (place_id, listing, read_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(place_id) DO UPDATE SET listing = excluded.listing, read_at = excluded.read_at",
    )
    .run(listing.placeId, JSON.stringify(listing), readAt);
}

/** The newest listing a harvest search read for the place, with when it read it. */
export function harvestListing(placeId: string): { readonly listing: MapsListing; readonly readAt: string } | undefined {
  const row = database.prepare("SELECT listing, read_at FROM listings WHERE place_id = ?").get(placeId);
  if (row === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text(row, "listing"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  return { listing: parsed as MapsListing, readAt: text(row, "read_at") }; // written by storeListing from a MapsListing
}

function squareRowOf(row: Record<string, unknown>): SquareRow {
  return {
    cityId: text(row, "city_id"),
    id: text(row, "id"),
    status: squareStatusOf(text(row, "status")),
    searches: searchesOf(text(row, "searches")),
    note: nullableText(row, "note"),
    updatedAt: text(row, "updated_at"),
  };
}

function groupPlaceCounts(rows: readonly Record<string, unknown>[], keyColumn: string): Map<string, PlaceCounts> {
  const counts = new Map<string, { accepted: number; submitted: number; duplicate: number }>();
  for (const row of rows) {
    const key = text(row, keyColumn);
    const current = counts.get(key) ?? { accepted: 0, submitted: 0, duplicate: 0 };
    const verdict = text(row, "verdict");
    const count = number(row, "count");
    if (verdict === "accepted") current.accepted += count;
    else if (verdict === "submitted") current.submitted += count;
    else if (verdict === "duplicate") current.duplicate += count;
    counts.set(key, current);
  }
  return counts;
}

function squarePlaceSummaryOf(row: Record<string, unknown>): SquarePlaceSummary {
  const listing = listingOfRow(nullableText(row, "listing"));
  const details = detailsOfRow(nullableText(row, "details"));
  const siteKey = nullableText(row, "site_key");
  const address =
    listing?.address ||
    [details?.street, details?.city, details?.state].filter((part): part is string => Boolean(part)).join(", ");
  return {
    placeId: text(row, "place_id"),
    name: listing?.name || details?.name || siteKey || text(row, "place_id"),
    category: text(row, "category"),
    verdict: verdictOf(text(row, "verdict")),
    website: listing?.website || details?.website || siteKey || "",
    address,
    link: listing?.link || details?.link || "",
    runKey: text(row, "run_key"),
    reason: nullableText(row, "reason"),
    companyId: nullableText(row, "company_id"),
    firstSeen: text(row, "first_seen"),
  };
}

function listingOfRow(raw: string | null): MapsListing | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof parsed === "object" && parsed !== null ? (parsed as MapsListing) : null; // written by storeListing
}

function placeRowOf(row: Record<string, unknown>): PlaceRow {
  return {
    placeId: text(row, "place_id"),
    siteKey: nullableText(row, "site_key"),
    category: text(row, "category"),
    cityId: text(row, "city_id"),
    squareId: text(row, "square_id"),
    verdict: verdictOf(text(row, "verdict")),
    runKey: text(row, "run_key"),
    reason: nullableText(row, "reason"),
    companyId: nullableText(row, "company_id"),
    firstSeen: text(row, "first_seen"),
    details: detailsOfRow(nullableText(row, "details")),
  };
}

function squareStatusOf(value: string): SquareStatus {
  if (value === "split" || value === "done" || value === "empty") return value;
  return "open";
}

function verdictOf(value: string): Verdict {
  if (value === "accepted" || value === "submitted" || value === "duplicate") return value;
  throw new Error(`The harvest database has a place with the old verdict "${value}"; delete it before the harvest runs.`);
}

/** The searches list as `addSearch` wrote it; a hand-edited file keeps only an array. */
function searchesOf(raw: string): readonly SearchRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  return Array.isArray(parsed) ? (parsed as SearchRecord[]) : []; // written by addSearch, which stores SearchRecords
}

/** The details as `storePlace` wrote them; a hand-edited file gets null. */
function detailsOfRow(raw: string | null): PlaceDetails | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof parsed === "object" && parsed !== null ? (parsed as PlaceDetails) : null; // written by storePlace
}

function text(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function nullableText(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

function number(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  return typeof value === "number" ? value : 0;
}

function now(): string {
  return new Date().toISOString();
}

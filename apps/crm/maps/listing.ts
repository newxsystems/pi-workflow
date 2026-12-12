// One Google Maps listing as research reads it, made from one scraper row: browser and fast mode write the same columns.
import type { CsvRow } from "./csv.ts";

export type MapsListing = {
  readonly placeId: string;
  readonly name: string;
  readonly category: string;
  readonly address: string;
  readonly phone: string;
  readonly website: string;
  readonly rating: number | null;
  readonly reviewCount: number | null;
  /** Day name to the ranges as Google shows them, for example `{"Monday": ["9 am–5 pm"]}`; null when none are shown. */
  readonly openHours: Record<string, string[]> | null;
  /** The listing's status line as the scraper read it. It is not always about opening; the prompts say how to read it. */
  readonly statusText: string;
  readonly link: string;
};

/** The scraper's CSV columns, as gmap-crawler's raw files show them for the pinned version. */
export function toListing(row: CsvRow): MapsListing {
  // Google writes times with narrow no-break spaces ("9 am").
  const text = (column: string): string => (row[column] ?? "").replace(/\u202f/g, " ").trim();
  const rating = numberOrNull(text("review_rating"));
  return {
    placeId: text("place_id"),
    name: text("title"),
    category: text("category"),
    address: text("address"),
    phone: text("phone"),
    website: text("website"),
    rating: rating === null ? null : Math.round(rating * 10) / 10,
    reviewCount: numberOrNull(text("review_count")),
    openHours: hoursOf(text("open_hours")),
    statusText: text("status"),
    link: text("link"),
  };
}

function numberOrNull(value: string): number | null {
  if (value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** The `open_hours` column is a JSON object of day name to time ranges. */
function hoursOf(raw: string): Record<string, string[]> | null {
  if (raw === "" || raw === "null") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const hours: Record<string, string[]> = {};
  // Checked above to be a plain JSON object.
  for (const [day, ranges] of Object.entries(parsed as Record<string, unknown>)) {
    if (Array.isArray(ranges)) hours[day] = ranges.filter((range): range is string => typeof range === "string");
  }
  return Object.keys(hours).length > 0 ? hours : null;
}

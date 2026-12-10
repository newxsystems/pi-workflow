// One Google row as the harvest stores it: its details, its address, and whether it passes the owner's strict filter.
import type { CsvRow } from "../maps/csv.ts";

/** Owner decision: only these categories, and only a place with a website. */
export const STRICT_CATEGORIES: readonly string[] = [
  "Carpet store",
  "Rug store",
  "Oriental rug store",
  "Carpet cleaning service",
  "Carpet installer",
  "Carpet wholesaler",
];

/** The 50 states and DC by name, for the two-letter code Twenty stores. */
const STATE_CODES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR",
  california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE",
  florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID",
  illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS",
  kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD",
  massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS",
  missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV",
  "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
  "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK",
  oregon: "OR", pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC",
  "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT",
  vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV",
  wisconsin: "WI", wyoming: "WY", "district of columbia": "DC",
};

/** A USPS two-letter state code: a full name maps, a two-letter value is uppercased, anything else stays as given. */
export function stateCodeOf(state: string): string {
  if (/^[A-Za-z]{2}$/.test(state)) return state.toUpperCase();
  return STATE_CODES[state.toLowerCase()] ?? state;
}

/** What `places.details` holds while a place is `accepted`. */
export type PlaceDetails = {
  readonly name: string;
  readonly website: string;
  readonly phone: string;
  readonly street: string;
  readonly city: string;
  readonly state: string;
  readonly postcode: string;
  readonly country: string;
  readonly lat: number | null;
  readonly lng: number | null;
  readonly link: string;
};

export function categoryOf(row: CsvRow): string {
  return text(row["category"]);
}

export function isStrict(category: string, details: PlaceDetails, siteKey: string | null): boolean {
  // A place with no name could not become a company, so it is not strict either.
  return STRICT_CATEGORIES.includes(category) && details.name !== "" && siteKey !== null;
}

export function detailsOf(row: CsvRow): PlaceDetails {
  const address = completeAddress(row);
  const flat = text(row["address"]);
  return {
    name: text(row["title"]),
    website: text(row["website"]),
    phone: text(row["phone"]),
    // The address's own street when Google gives one, else its one-line form.
    street: field(address, "street", "address_line1") || flat,
    city: field(address, "city"),
    state: field(address, "state"),
    postcode: field(address, "postal_code", "postalCode"),
    country: field(address, "country"),
    lat: numberOrNull(row["latitude"]),
    lng: numberOrNull(row["longitude"]),
    link: text(row["link"]),
  };
}

function text(value: string | undefined): string {
  return (value ?? "").trim();
}

function numberOrNull(value: string | undefined): number | null {
  const raw = text(value);
  if (raw === "") return null;
  const number = Number(raw);
  return Number.isFinite(number) ? number : null;
}

/** The scraper's `complete_address` column is a JSON object; a missing or broken one contributes nothing. */
function completeAddress(row: CsvRow): Record<string, unknown> {
  const raw = text(row["complete_address"]);
  if (raw === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  // Checked just above to be a JSON object.
  return parsed as Record<string, unknown>;
}

function field(address: Record<string, unknown>, ...names: readonly string[]): string {
  for (const name of names) {
    const value = address[name];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

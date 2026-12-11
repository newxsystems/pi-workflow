// Creating accepted places as new Twenty companies in batches, after last duplicate lookups so a crash writes one once.
import type { TwentyClient } from "../twenty/client.ts";
import type { JsonObject } from "../twenty/json.ts";
import { acceptedPlaces, markDuplicate, markSubmitted, type PlaceRow } from "./db.ts";
import { companiesByPlaceIds, companiesBySiteKeys, companyLabel, type PlaceIdMatch } from "./duplicates.ts";
import { stateCodeOf, type PlaceDetails } from "./place.ts";
import { displayWebsite, siteKeyOf } from "./site.ts";

export type SubmitResult = { readonly created: number; readonly duplicates: number };

/** The most place IDs in one `in` query and one `createCompanies` mutation. */
const CHUNK = 50;
/** The most `ilike` filters in one website `or` query. */
const SITE_CHUNK = 20;

/**
 * Creates every accepted place of one run, or of every earlier run when `runKey` is undefined (the leftovers step),
 * in batches. Each place is checked by place ID, then by website key, right before its create; a match is marked
 * duplicate, and a gmaps-harvest company with the place's own ID is the crash case and is marked submitted.
 */
export async function submitAccepted(client: TwentyClient, runKey: string | undefined): Promise<SubmitResult> {
  let created = 0;
  let duplicates = 0;
  const pending: PlaceRow[] = [];
  for (const chunk of chunks(acceptedPlaces(runKey), CHUNK)) {
    const matches = await companiesByPlaceIds(client, chunk.map((place) => place.placeId));
    const byPlaceId = new Map<string, PlaceIdMatch>();
    for (const match of matches) {
      if (match.placeId !== null && !byPlaceId.has(match.placeId)) byPlaceId.set(match.placeId, match);
    }
    for (const place of chunk) {
      const match = byPlaceId.get(place.placeId);
      if (match === undefined) {
        pending.push(place);
        continue;
      }
      if (match.source === "gmaps-harvest" && match.placeId === place.placeId) {
        // A crash between the create and the database update: our company already holds this place.
        markSubmitted(place.placeId, match.id);
        created++;
      } else {
        markDuplicate(place.placeId, `Twenty company ${companyLabel(match)} already has place ID ${place.placeId}`);
        duplicates++;
      }
    }
  }

  const toCreate: PlaceRow[] = [];
  const withSite = pending.filter((place): place is PlaceRow & { readonly siteKey: string } => place.siteKey !== null);
  for (const chunk of chunks(withSite, SITE_CHUNK)) {
    const rows = await companiesBySiteKeys(client, chunk.map((place) => place.siteKey));
    for (const place of chunk) {
      const match = rows.find((row) => row.website !== null && siteKeyOf(row.website) === place.siteKey);
      if (match === undefined) {
        toCreate.push(place);
        continue;
      }
      markDuplicate(place.placeId, `Twenty company ${companyLabel(match)} already has the website ${place.siteKey}`);
      duplicates++;
    }
  }
  // An accepted place always has a site key; one without still gets created rather than lost.
  toCreate.push(...pending.filter((place) => place.siteKey === null));

  for (const chunk of chunks(toCreate, CHUNK)) {
    const data = chunk.map((place) => {
      const details = place.details;
      if (details === null) throw new Error(`Place ${place.placeId} has no details to create`);
      return companyOf(place, details);
    });
    const rows = await client.createMany("companies", "Company", data, "id placeId");
    const byPlaceId = new Map<string, string>();
    for (const row of rows) {
      const placeId = String(row["placeId"] ?? "");
      const id = String(row["id"] ?? "");
      if (placeId !== "" && id !== "") byPlaceId.set(placeId, id);
    }
    for (const place of chunk) {
      const id = byPlaceId.get(place.placeId);
      if (id === undefined) throw new Error(`Twenty created no company for ${place.placeId}`);
      markSubmitted(place.placeId, id);
      created++;
    }
  }
  return { created, duplicates };
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

function companyOf(place: PlaceRow, details: PlaceDetails): JsonObject {
  const mainPhone = mainPhoneOf(details.phone);
  return {
    name: details.name,
    website: displayWebsite(details.website),
    ...(mainPhone === undefined ? {} : { mainPhone }),
    placeId: place.placeId,
    address: {
      addressStreet1: details.street,
      addressCity: details.city,
      addressState: stateCodeOf(details.state),
      addressPostcode: details.postcode,
      addressCountry: details.country,
    },
    source: "gmaps-harvest",
    sourceDetail: `${place.runKey}:${place.cityId}:${place.squareId}`,
    stage: "NEW",
    researchOn: true,
  };
}

/** gmap-crawler's phone rule: digits only, 10 get `+1`, 11 starting with 1 and any other string get `+`; no digits, none. */
function mainPhoneOf(phone: string): string | undefined {
  const digits = phone.replace(/\D/g, "");
  if (digits === "") return undefined;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return `+${digits}`;
}

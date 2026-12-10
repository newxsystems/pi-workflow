// Creating an accepted place as a new Twenty company, after a last duplicate lookup so a crash writes it once.
import type { TwentyClient } from "../twenty/client.ts";
import type { JsonObject } from "../twenty/json.ts";
import { acceptedPlaces, markDuplicate, markSubmitted, type PlaceRow } from "./db.ts";
import { companyByPlaceId, companyLabel, twentyWebsiteMatch } from "./duplicates.ts";
import { stateCodeOf, type PlaceDetails } from "./place.ts";
import { displayWebsite } from "./site.ts";

export type SubmitResult = { readonly created: number; readonly duplicates: number };

/**
 * Creates every accepted place of one run, or of every earlier run when `runKey` is undefined (the leftovers step),
 * and then marks each one submitted or duplicate. A second call finds the accepted list empty or already created.
 */
export async function submitAccepted(client: TwentyClient, runKey: string | undefined): Promise<SubmitResult> {
  let created = 0;
  let duplicates = 0;
  for (const place of acceptedPlaces(runKey)) {
    const result = await createCompany(client, place);
    if (result.kind === "created") {
      markSubmitted(place.placeId, result.companyId);
      created++;
    } else {
      markDuplicate(place.placeId, result.reason);
      duplicates++;
    }
  }
  return { created, duplicates };
}

type Created = { readonly kind: "created"; readonly companyId: string } | { readonly kind: "duplicate"; readonly reason: string };

async function createCompany(client: TwentyClient, place: PlaceRow): Promise<Created> {
  const details = place.details;
  if (details === null) throw new Error(`Place ${place.placeId} has no details to create`);
  // The place ID is looked up again: a create whose database update was lost is found here, not written twice.
  const existing = await companyByPlaceId(client, place.placeId);
  if (existing !== undefined) {
    // A crash between the create and the database update leaves a company this harvest made for this place: it is
    // this place's lead already, so the replay marks it submitted and the run's count stays right.
    if (existing.source === "gmaps-harvest" && existing.placeId === place.placeId) {
      return { kind: "created", companyId: existing.id };
    }
    return { kind: "duplicate", reason: `Twenty company ${companyLabel(existing)} already has place ID ${place.placeId}` };
  }
  if (place.siteKey !== null) {
    const match = await twentyWebsiteMatch(client, place.siteKey);
    if (match !== undefined) {
      return { kind: "duplicate", reason: `Twenty company ${companyLabel(match)} already has the website ${place.siteKey}` };
    }
  }
  const company = await client.create("Company", companyOf(place, details));
  const companyId = String(company["id"] ?? "");
  if (companyId === "") throw new Error(`Twenty created no company for ${place.placeId}`);
  return { kind: "created", companyId };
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

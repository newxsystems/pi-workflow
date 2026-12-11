// Whether a place is already a lead: the same place ID in Twenty, or the same website key there or in the harvest.
import type { TwentyClient } from "../twenty/client.ts";
import { stringField, type JsonObject } from "../twenty/json.ts";
import { acceptedWithSiteKey } from "./db.ts";
import { siteKeyOf, websiteHost } from "./site.ts";

export type CompanyMatch = {
  readonly id: string;
  readonly name: string | null;
  readonly website: string | null;
  readonly placeId: string | null;
};

/** What makes a place a duplicate, and the sentence that names it to the agent and the database. */
export type Duplicate = { readonly detail: string };

/** The company fields the harvest reads. */
const MATCH_FIELDS = "id name website placeId";
/** The place ID lookup also reads who created the company, for the crash case in `submitAccepted`. */
const PLACE_ID_FIELDS = `${MATCH_FIELDS} source`;
/**
 * No practical cap: `listAll` throws once its cap is reached, and a duplicate check must not fail because many rows
 * match. The shared platforms' path keeps their result small; any other key is one host.
 */
const NO_CAP = Number.MAX_SAFE_INTEGER;

/** A company with the source that says who created it. */
export type PlaceIdMatch = CompanyMatch & { readonly source: string | null };

export function companyMatchOf(row: JsonObject): CompanyMatch {
  return {
    id: stringField(row, "id") ?? "",
    name: stringField(row, "name"),
    website: stringField(row, "website"),
    placeId: stringField(row, "placeId"),
  };
}

export function companyLabel(company: CompanyMatch): string {
  return `${company.name ?? "unnamed"} (${company.id})`;
}

/** The company that already has this place ID, with its source; none when Twenty has no such row. */
export async function companyByPlaceId(client: TwentyClient, placeId: string): Promise<PlaceIdMatch | undefined> {
  const rows = await client.listAll("companies", "Company", PLACE_ID_FIELDS, { placeId: { eq: placeId } }, NO_CAP);
  const row = rows[0];
  if (row === undefined) return undefined;
  return { ...companyMatchOf(row), source: stringField(row, "source") };
}

/** The LIKE needle: a host-only key uses its host; a shared platform's key keeps its path. */
function needleOf(siteKey: string): string {
  return siteKey.includes("/") ? siteKey : websiteHost(siteKey);
}

/** A Twenty company whose website has the same key; the code compares keys, not the rows. */
export async function twentyWebsiteMatch(client: TwentyClient, siteKey: string): Promise<CompanyMatch | undefined> {
  const rows = await client.listAll("companies", "Company", MATCH_FIELDS, { website: { ilike: `%${needleOf(siteKey)}%` } }, NO_CAP);
  return rows.map(companyMatchOf).find((company) => company.website !== null && siteKeyOf(company.website) === siteKey);
}

/** The companies with any of these place IDs, in one `in` query. */
export async function companiesByPlaceIds(client: TwentyClient, placeIds: readonly string[]): Promise<PlaceIdMatch[]> {
  const rows = await client.listAll("companies", "Company", PLACE_ID_FIELDS, { placeId: { in: [...placeIds] } }, NO_CAP);
  return rows.map((row) => ({ ...companyMatchOf(row), source: stringField(row, "source") }));
}

/** The companies whose website matches any of these keys, in one `or` of `ilike` filters. */
export async function companiesBySiteKeys(client: TwentyClient, siteKeys: readonly string[]): Promise<CompanyMatch[]> {
  const filter: JsonObject = { or: siteKeys.map((siteKey) => ({ website: { ilike: `%${needleOf(siteKey)}%` } })) };
  const rows = await client.listAll("companies", "Company", MATCH_FIELDS, filter, NO_CAP);
  return rows.map(companyMatchOf);
}

/** The Twenty half: the same place ID, or a website with the same key. */
export async function twentyDuplicate(client: TwentyClient, placeId: string, siteKey: string | null): Promise<Duplicate | undefined> {
  const samePlace = await companyByPlaceId(client, placeId);
  if (samePlace !== undefined) {
    return { detail: `Twenty company ${companyLabel(samePlace)} already has place ID ${placeId}` };
  }
  if (siteKey === null) return undefined;
  const match = await twentyWebsiteMatch(client, siteKey);
  return match === undefined
    ? undefined
    : { detail: `Twenty company ${companyLabel(match)} already has the website ${siteKey}` };
}

/** The whole duplicate rule for a place not yet stored: the harvest database's accepted/submitted leads, then Twenty. */
export async function duplicateOf(client: TwentyClient, placeId: string, siteKey: string | null): Promise<Duplicate | undefined> {
  if (siteKey !== null) {
    const taken = acceptedWithSiteKey(siteKey, placeId);
    if (taken !== undefined) {
      return { detail: `harvest place ${taken.placeId} is already ${taken.verdict} with the website ${siteKey}` };
    }
  }
  return twentyDuplicate(client, placeId, siteKey);
}

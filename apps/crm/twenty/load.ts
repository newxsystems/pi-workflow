// Reading companies, research rows, signals, channels, people and one complete lead from Twenty.
import { WRITABLE_STAGES } from "../outreach/rules.ts";
import { researchPlan } from "../rules.ts";
import type { TwentyClient } from "./client.ts";
import { asArray, asObject, booleanField, numberField, stringField, type JsonObject } from "./json.ts";
import type { Channel, Company, Lead, Person, ResearchRow, Signal, Touch } from "./types.ts";

export const COMPANY_FIELDS =
  "id name stage doNotContact researchOn researchComplete contactLevel website mainPhone placeId source sourceDetail " +
  "segment metro mobilePagespeed desktopPagespeed outreach signalsToConfirm firstSentAt lives tier scoreTotal updatedAt " +
  "address { addressStreet1 addressCity addressState addressPostcode addressCountry }";
export const RESEARCH_STEP_FIELDS =
  "id companyId aspect status skipReason summary resultMd verdict opportunity checkedAt evidenceFiles foundBy updatedAt";
export const SIGNAL_FIELDS = "id companyId researchStepId code status evidence evidenceFile updatedAt";
export const CHANNEL_FIELDS = "id companyId personId channelType value source status usable note updatedAt";
export const PERSON_FIELDS = "id companyId name { firstName lastName } jobTitle nameSource outreach rank";
export const TOUCH_FIELDS =
  "id companyId personId contactChannelId direction status transport life messageNumber angle signalUsed subject body factUsed ask give evidenceRefs " +
  "approvedAt approvedById keeperNote blockedReason evidenceFiles promptVersion sentAt dueAt updatedAt";

const ID_BATCH = 50;

function addressOf(value: JsonObject | undefined): Company["address"] {
  if (value === undefined) return null;
  return {
    addressStreet1: stringField(value, "addressStreet1"),
    addressCity: stringField(value, "addressCity"),
    addressState: stringField(value, "addressState"),
    addressPostcode: stringField(value, "addressPostcode"),
    addressCountry: stringField(value, "addressCountry"),
  };
}

export function companyOf(row: JsonObject): Company {
  return {
    id: stringField(row, "id") ?? "",
    name: stringField(row, "name"),
    stage: stringField(row, "stage"),
    doNotContact: booleanField(row, "doNotContact"),
    researchOn: booleanField(row, "researchOn"),
    researchComplete: booleanField(row, "researchComplete"),
    contactLevel: stringField(row, "contactLevel"),
    website: stringField(row, "website"),
    mainPhone: stringField(row, "mainPhone"),
    placeId: stringField(row, "placeId"),
    source: stringField(row, "source"),
    sourceDetail: stringField(row, "sourceDetail"),
    address: addressOf(asObject(row["address"])),
    segment: stringField(row, "segment"),
    metro: stringField(row, "metro"),
    mobilePagespeed: numberField(row, "mobilePagespeed"),
    desktopPagespeed: numberField(row, "desktopPagespeed"),
    outreach: stringField(row, "outreach"),
    signalsToConfirm: numberField(row, "signalsToConfirm"),
    firstSentAt: stringField(row, "firstSentAt"),
    lives: numberField(row, "lives"),
    tier: stringField(row, "tier"),
    scoreTotal: numberField(row, "scoreTotal"),
    updatedAt: stringField(row, "updatedAt"),
  };
}

function researchRowOf(row: JsonObject): ResearchRow {
  return {
    id: stringField(row, "id") ?? "",
    companyId: stringField(row, "companyId"),
    aspect: stringField(row, "aspect"),
    status: stringField(row, "status"),
    skipReason: stringField(row, "skipReason"),
    summary: stringField(row, "summary"),
    resultMd: stringField(row, "resultMd"),
    verdict: stringField(row, "verdict"),
    opportunity: stringField(row, "opportunity"),
    checkedAt: stringField(row, "checkedAt"),
    evidenceFiles: stringField(row, "evidenceFiles"),
    foundBy: stringField(row, "foundBy"),
    updatedAt: stringField(row, "updatedAt"),
  };
}

function signalOf(row: JsonObject): Signal {
  return {
    id: stringField(row, "id") ?? "",
    companyId: stringField(row, "companyId"),
    code: stringField(row, "code"),
    status: stringField(row, "status"),
    evidence: stringField(row, "evidence"),
    evidenceFile: stringField(row, "evidenceFile"),
    researchStepId: stringField(row, "researchStepId"),
    updatedAt: stringField(row, "updatedAt"),
  };
}

function channelOf(row: JsonObject): Channel {
  return {
    id: stringField(row, "id") ?? "",
    companyId: stringField(row, "companyId"),
    personId: stringField(row, "personId"),
    channelType: stringField(row, "channelType"),
    value: stringField(row, "value"),
    source: stringField(row, "source"),
    status: stringField(row, "status"),
    usable: booleanField(row, "usable"),
    note: stringField(row, "note"),
    updatedAt: stringField(row, "updatedAt"),
  };
}

function touchOf(row: JsonObject): Touch {
  return {
    id: stringField(row, "id") ?? "",
    companyId: stringField(row, "companyId"),
    personId: stringField(row, "personId"),
    contactChannelId: stringField(row, "contactChannelId"),
    direction: stringField(row, "direction"),
    status: stringField(row, "status"),
    transport: stringField(row, "transport"),
    life: numberField(row, "life"),
    messageNumber: numberField(row, "messageNumber"),
    angle: stringField(row, "angle"),
    subject: stringField(row, "subject"),
    body: stringField(row, "body"),
    signalUsed: (asArray(row["signalUsed"]) ?? []).filter((code): code is string => typeof code === "string"),
    factUsed: stringField(row, "factUsed"),
    ask: stringField(row, "ask"),
    give: stringField(row, "give"),
    evidenceRefs: stringField(row, "evidenceRefs"),
    sentAt: stringField(row, "sentAt"),
    dueAt: stringField(row, "dueAt"),
    approvedAt: stringField(row, "approvedAt"),
    approvedById: stringField(row, "approvedById"),
    keeperNote: stringField(row, "keeperNote"),
    blockedReason: stringField(row, "blockedReason"),
    evidenceFiles: stringField(row, "evidenceFiles"),
    promptVersion: stringField(row, "promptVersion"),
    updatedAt: stringField(row, "updatedAt"),
  };
}

function personOf(row: JsonObject): Person {
  const name = asObject(row["name"]);
  return {
    id: stringField(row, "id") ?? "",
    companyId: stringField(row, "companyId"),
    firstName: name === undefined ? null : stringField(name, "firstName"),
    lastName: name === undefined ? null : stringField(name, "lastName"),
    jobTitle: stringField(row, "jobTitle"),
    nameSource: stringField(row, "nameSource"),
    outreach: stringField(row, "outreach"),
    rank: numberField(row, "rank"),
  };
}

export async function loadCompany(client: TwentyClient, id: string): Promise<Company> {
  const row = await client.getOne("companies", "Company", COMPANY_FIELDS, id);
  if (row === null) throw new Error(`Company not found: ${id}`);
  return companyOf(row);
}

/** Companies the poll may offer a lead for: research switched on, the configured stages, not do-not-contact, research not complete. */
export async function loadEligibleCompanies(client: TwentyClient, stages: readonly string[]): Promise<Company[]> {
  const rows = await client.listAll("companies", "Company", COMPANY_FIELDS, {
    and: [
      { researchOn: { eq: true } },
      { stage: { in: [...stages] } },
      { or: [{ doNotContact: { eq: false } }, { doNotContact: { is: "NULL" } }] },
      { or: [{ researchComplete: { eq: false } }, { researchComplete: { is: "NULL" } }] },
    ],
  });
  return rows.map(companyOf);
}

async function inBatches<T>(ids: readonly string[], load: (batch: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let index = 0; index < ids.length; index += ID_BATCH) out.push(...(await load(ids.slice(index, index + ID_BATCH))));
  return out;
}

export async function loadRows(client: TwentyClient, companyIds: readonly string[]): Promise<ResearchRow[]> {
  const rows = await inBatches(companyIds, (batch) =>
    client.listAll("researchSteps", "ResearchStep", RESEARCH_STEP_FIELDS, { companyId: { in: batch } }),
  );
  return rows.map(researchRowOf);
}

export async function loadSignals(client: TwentyClient, companyIds: readonly string[]): Promise<Signal[]> {
  const rows = await inBatches(companyIds, (batch) =>
    client.listAll("researchSignals", "ResearchSignal", SIGNAL_FIELDS, { companyId: { in: batch } }),
  );
  return rows.map(signalOf);
}

export async function loadChannelsFor(client: TwentyClient, companyIds: readonly string[]): Promise<Channel[]> {
  const rows = await inBatches(companyIds, (batch) =>
    client.listAll("contactChannels", "ContactChannel", CHANNEL_FIELDS, { companyId: { in: batch } }),
  );
  return rows.map(channelOf);
}

export async function loadChannels(client: TwentyClient, companyId: string): Promise<Channel[]> {
  const rows = await client.listAll("contactChannels", "ContactChannel", CHANNEL_FIELDS, { companyId: { eq: companyId } });
  return rows.map(channelOf);
}

export async function loadTouches(client: TwentyClient, companyId: string): Promise<Touch[]> {
  const rows = await client.listAll("touches", "Touch", TOUCH_FIELDS, { companyId: { eq: companyId } });
  return rows.map(touchOf);
}

/** Touches of many companies in one pass, for a poll that walks the whole list. */
export async function loadTouchesFor(client: TwentyClient, companyIds: readonly string[]): Promise<Touch[]> {
  const rows = await inBatches(companyIds, (batch) =>
    client.listAll("touches", "Touch", TOUCH_FIELDS, { companyId: { in: batch } }),
  );
  return rows.map(touchOf);
}

export async function loadTouch(client: TwentyClient, id: string): Promise<Touch | null> {
  const rows = await client.listAll("touches", "Touch", TOUCH_FIELDS, { id: { eq: id } }, 1);
  return rows[0] === undefined ? null : touchOf(rows[0]);
}

/**
 * Companies that may receive outreach: not do-not-contact, at a writable stage, and switched on or still OFF (the
 * writer switches a never-written OFF lead on itself). The write gate is checked in code.
 */
export async function loadOutreachCompanies(client: TwentyClient): Promise<Company[]> {
  const rows = await client.listAll("companies", "Company", COMPANY_FIELDS, {
    and: [
      { or: [{ doNotContact: { eq: false } }, { doNotContact: { is: "NULL" } }] },
      { outreach: { in: ["ACTIVE", "OFF"] } },
      { stage: { in: [...WRITABLE_STAGES] } },
    ],
  });
  return rows.map(companyOf);
}

export async function loadPeople(client: TwentyClient, companyId: string): Promise<Person[]> {
  const rows = await client.listAll("people", "Person", PERSON_FIELDS, { companyId: { eq: companyId } });
  return rows.map(personOf);
}

/** People of many companies in one pass, for a poll that walks the whole list. */
export async function loadPeopleFor(client: TwentyClient, companyIds: readonly string[]): Promise<Person[]> {
  const rows = await inBatches(companyIds, (batch) =>
    client.listAll("people", "Person", PERSON_FIELDS, { companyId: { in: batch } }),
  );
  return rows.map(personOf);
}

export function today(): string {
  return dayOf(new Date());
}

/** The host's local date of a moment, as `today` writes it. */
export function dayOf(time: Date): string {
  return `${time.getFullYear()}-${String(time.getMonth() + 1).padStart(2, "0")}-${String(time.getDate()).padStart(2, "0")}`;
}

/** The company, channels, people, research rows, signals and the plan for one lead. */
export async function loadLead(client: TwentyClient, companyId: string): Promise<Lead> {
  const company = await loadCompany(client, companyId);
  const [channels, people, rows, signals] = await Promise.all([
    loadChannels(client, companyId),
    loadPeople(client, companyId),
    loadRows(client, [companyId]),
    loadSignals(client, [companyId]),
  ]);
  return {
    company,
    channels,
    people,
    research: rows.map((row) => ({
      aspect: row.aspect,
      status: row.status,
      summary: row.summary,
      checkedAt: row.checkedAt,
      // Only the PROFILE report is read by the next step (its Fit hints); the others stay short input.
      ...(row.aspect === "PROFILE" ? { resultMd: String(row.resultMd ?? "").slice(0, 6_000) } : {}),
    })),
    signals: signals.map((signal) => ({ code: signal.code, status: signal.status, evidence: signal.evidence })),
    plan: researchPlan({ research: rows, signals, channels, contactLevel: company.contactLevel }),
    today: today(),
  };
}

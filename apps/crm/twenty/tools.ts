// The five CRM tools an agent may call. Each call is scoped by the session's company and research type.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { defineTool, sessionOf } from "../../../src/index.ts";
import { EVIDENCE_DIR, TWENTY } from "../config.ts";
import { allowedSignals, isResearchType, RESEARCH_TYPES, SIGNAL_RULES, signalDefaultStatus, type ResearchType } from "../rules.ts";
import { evidenceName } from "./evidence.ts";
import { loadCompany, loadChannels, loadLead, loadPeople } from "./load.ts";
import { measuredMobileFor } from "./measure.ts";
import { uploadEvidence, type UploadTarget } from "./upload.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHANNEL_TYPES = ["EMAIL", "CONTACT_FORM", "FACEBOOK_PAGE", "INSTAGRAM", "LINKEDIN", "PHONE", "LETTER", "WHATSAPP"] as const;
const CHANNEL_SOURCES = ["OWN_WEBSITE", "GOOGLE_LISTING", "OWN_SOCIAL", "CONFIRMED_BY_PHONE", "FORM_CODE", "DIRECTORY", "REVIEW_SITE", "OTHER_PLATFORM"] as const;
const NAME_SOURCES = ["OWN_SITE", "GOOGLE_LISTING", "REVIEW", "DIRECTORY"] as const;
const SEGMENTS = ["E", "A", "B", "D", "F"] as const;

const Empty = obj({});
const AddChannel = obj({
  channelType: oneOf(CHANNEL_TYPES),
  value: str({ minLength: 1, maxLength: 500 }),
  source: oneOf(CHANNEL_SOURCES),
  personId: opt(str({ minLength: 1, maxLength: 50 })),
  note: opt(str({ maxLength: 500 })),
});
const AddPerson = obj({
  firstName: str({ minLength: 1, maxLength: 200 }),
  lastName: opt(str({ maxLength: 200 })),
  jobTitle: opt(str({ maxLength: 200 })),
  nameSource: oneOf(NAME_SOURCES),
});
const AddSignal = obj({
  code: str({ minLength: 1, maxLength: 60 }),
  evidence: str({ minLength: 1, maxLength: 2_000 }),
  evidenceFile: opt(str({ pattern: "^[A-Za-z0-9._-]{1,120}$" })),
});
const SetCompany = obj({
  website: opt(str({ minLength: 1, maxLength: 300 })),
  segment: opt(oneOf(SEGMENTS)),
  metro: opt(str({ minLength: 1, maxLength: 100 })),
});
const UploadEvidenceInput = obj({
  name: str({ pattern: "^[A-Za-z0-9._-]{1,120}$" }),
  signalCode: str({ minLength: 1, maxLength: 60 }),
});

type Scope = { readonly companyId: string; readonly type: ResearchType; readonly runId: number };

async function scopeOf(api: ToolExecutionApi, context: Context, allowed: readonly ResearchType[]): Promise<Scope> {
  const session = await sessionOf(api, context);
  const companyId = session?.tags["company"];
  const type = session?.tags["type"];
  if (companyId === undefined || !UUID.test(companyId) || !isResearchType(type) || session === undefined) {
    throw new Error("This tool call has no valid Twenty scope.");
  }
  if (!allowed.includes(type)) throw new Error(`${type} research may not use this tool.`);
  return { companyId, type, runId: session.runId };
}

function text(value: JsonValue) {
  return { output: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function normalizeChannelValue(channelType: string, value: string): string {
  const trimmed = value.trim();
  if (channelType === "EMAIL") return trimmed.toLowerCase();
  return /^https?:\/\//i.test(trimmed) ? trimmed.replace(/\/+$/, "") : trimmed;
}

function normalizeWebsite(value: string): string {
  return value.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/+$/, "");
}

function fullName(first: string, last?: string | null): string {
  return `${first} ${last ?? ""}`.trim().replace(/\s+/g, " ").toLowerCase();
}

function companyName(name: string | null): string {
  return name?.trim() || "Unnamed company";
}

export const twentyGetLead = defineTool({
  name: "twenty_get_lead",
  description: "Read this company's record, channels, people, research rows, signals and plan from the CRM.",
  parameters: Empty,
  replay: "safe",
  async execute(_args, api, context) {
    const { companyId } = await scopeOf(api, context, RESEARCH_TYPES);
    return text(await loadLead(TWENTY, companyId));
  },
});

export const twentyAddChannel = defineTool({
  name: "twenty_add_channel",
  description: "Record one way to reach the business, with the source you actually saw it on.",
  parameters: AddChannel,
  replay: "safe",
  executionMode: "sequential",
  async execute(input: Static<typeof AddChannel>, api, context) {
    const { companyId } = await scopeOf(api, context, ["PROFILE", "CHANNEL_HUNT"]);
    const company = await loadCompany(TWENTY, companyId);
    if (input.personId !== undefined) {
      const people = await loadPeople(TWENTY, companyId);
      if (!people.some((person) => person.id === input.personId)) throw new Error("That person is not a person of this company.");
    }
    const value = normalizeChannelValue(input.channelType, input.value);
    if (value === "") throw new Error("The channel value is empty after trimming.");
    const channels = await loadChannels(TWENTY, companyId);
    const existing = channels.find(
      (channel) => channel.channelType === input.channelType && normalizeChannelValue(input.channelType, channel.value ?? "") === value,
    );
    if (existing !== undefined) return text({ created: false, id: existing.id });
    const note = input.note?.trim();
    const created = await TWENTY.create("ContactChannel", {
      name: `${input.channelType} – ${companyName(company.name)}`,
      companyId,
      channelType: input.channelType,
      value,
      source: input.source,
      status: "OK",
      ...(input.personId === undefined ? {} : { personId: input.personId }),
      ...(note === undefined || note === "" ? {} : { note }),
    });
    return text({ created: true, id: String(created["id"] ?? "") });
  },
});

export const twentyAddPerson = defineTool({
  name: "twenty_add_person",
  description: "Record a publicly named owner or manager, with where the name was published.",
  parameters: AddPerson,
  replay: "safe",
  executionMode: "sequential",
  async execute(input: Static<typeof AddPerson>, api, context) {
    const { companyId } = await scopeOf(api, context, ["PROFILE", "CHANNEL_HUNT"]);
    const firstName = input.firstName.trim();
    const lastName = input.lastName?.trim() || undefined;
    if (firstName === "") throw new Error("The first name is empty after trimming.");
    const people = await loadPeople(TWENTY, companyId);
    const existing = people.find((person) => fullName(person.firstName ?? "", person.lastName) === fullName(firstName, lastName));
    if (existing !== undefined) return text({ created: false, id: existing.id });
    const jobTitle = input.jobTitle?.trim();
    const created = await TWENTY.create("Person", {
      name: { firstName, ...(lastName === undefined ? {} : { lastName }) },
      nameSource: input.nameSource,
      companyId,
      ...(jobTitle === undefined || jobTitle === "" ? {} : { jobTitle }),
    });
    return text({ created: true, id: String(created["id"] ?? "") });
  },
});

export const twentyAddSignal = defineTool({
  name: "twenty_add_signal",
  description: "Record one finding with the evidence, using a signal code that belongs to this research type.",
  parameters: AddSignal,
  replay: "safe",
  executionMode: "sequential",
  async execute(input: Static<typeof AddSignal>, api, context) {
    const { companyId, type, runId } = await scopeOf(api, context, RESEARCH_TYPES);
    if (!Object.hasOwn(SIGNAL_RULES, input.code) || SIGNAL_RULES[input.code]?.researchType !== type) {
      throw new Error(`Signal ${input.code} does not belong to ${type} research. Allowed codes: ${allowedSignals(type).join(", ")}.`);
    }
    if (input.code === "SLOW_MOBILE") {
      const score = measuredMobileFor(runId);
      if (typeof score !== "number" || score >= 50) {
        throw new Error("SLOW_MOBILE needs the mobile PageSpeed this run measured below 50; a missing or older measurement is not enough, and never claim slowness at 50 or more.");
      }
    }
    const company = await loadCompany(TWENTY, companyId);
    const existing = await TWENTY.listAll("researchSignals", "ResearchSignal", "id status", {
      and: [{ companyId: { eq: companyId } }, { code: { eq: input.code } }],
    });
    const first = existing[0];
    if (first !== undefined) return text({ created: false, id: String(first["id"] ?? ""), status: first["status"] ?? null });
    const status = signalDefaultStatus(input.code);
    const created = await TWENTY.create("ResearchSignal", {
      name: `${input.code} – ${companyName(company.name)}`,
      companyId,
      code: input.code,
      status,
      evidence: input.evidence,
      ...(input.evidenceFile === undefined ? {} : { evidenceFile: input.evidenceFile }),
    });
    return text({ created: true, id: String(created["id"] ?? ""), status });
  },
});

export const twentySetCompany = defineTool({
  name: "twenty_set_company",
  description: "Set only the fields this research type owns: a missing website for PROFILE, segment and metro for BUSINESS_FIT.",
  parameters: SetCompany,
  replay: "safe",
  executionMode: "sequential",
  async execute(input: Static<typeof SetCompany>, api, context) {
    const { companyId, type } = await scopeOf(api, context, ["PROFILE", "BUSINESS_FIT"]);
    if (input.website === undefined && input.segment === undefined && input.metro === undefined) {
      throw new Error("Provide one of website, segment or metro.");
    }
    const company = await loadCompany(TWENTY, companyId);
    const update: Record<string, string> = {};
    if (type === "PROFILE") {
      if (input.segment !== undefined || input.metro !== undefined) throw new Error("PROFILE research may set only the website.");
      if (input.website === undefined) throw new Error("PROFILE research may set only the website.");
      if (company.website?.trim()) throw new Error("The company already has a website; it is not changed.");
      const website = normalizeWebsite(input.website);
      if (website === "") throw new Error("The website is empty after removing the scheme.");
      if (/\s/.test(website)) throw new Error("The website contains whitespace; pass a single domain such as example.com.");
      update["website"] = website;
    } else {
      if (input.website !== undefined) throw new Error("BUSINESS_FIT research may set only segment and metro.");
      if (input.segment !== undefined) update["segment"] = input.segment;
      if (input.metro !== undefined) {
        const metro = input.metro.trim();
        if (metro === "") throw new Error("The metro is empty after trimming.");
        update["metro"] = metro;
      }
    }
    await TWENTY.update("Company", companyId, update);
    return text({ updated: true, fields: Object.keys(update) });
  },
});


/** The signal a file proves: recorded first by `twenty_add_signal`, found here by company and code. */
async function signalIdOf(companyId: string, type: ResearchType, code: string): Promise<string> {
  if (!Object.hasOwn(SIGNAL_RULES, code) || SIGNAL_RULES[code]?.researchType !== type) {
    throw new Error(`Signal ${code} does not belong to ${type} research. Allowed codes: ${allowedSignals(type).join(", ")}.`);
  }
  const rows = await TWENTY.listAll("researchSignals", "ResearchSignal", "id code", {
    and: [{ companyId: { eq: companyId } }, { code: { eq: code } }],
  });
  const id = rows[0]?.["id"];
  if (typeof id !== "string") throw new Error(`This company has no ${code} signal yet: record it with twenty_add_signal, then attach its file.`);
  return id;
}

/**
 * Attaching the file is what makes a screenshot evidence a person can open, and it hangs off the signal a person judges.
 * A file that proves no single signal goes in `evidenceFiles` instead, and the workflow attaches it to the row after the
 * run. The same file on two signals is stored twice: one attachment row per target.
 */
export const twentyUploadEvidence = defineTool({
  name: "twenty_upload_evidence",
  description: "Attach one file from /workspace/evidence to a signal of this run, now.",
  parameters: UploadEvidenceInput,
  replay: "safe",
  executionMode: "sequential",
  async execute(input: Static<typeof UploadEvidenceInput>, api, context) {
    const { companyId, type } = await scopeOf(api, context, ["DESIGN_REVIEW"]);
    const name = input.name;
    if (!evidenceName(name)) throw new Error(`${name} is not a plain file name inside ${EVIDENCE_DIR}.`);
    const env = api.env;
    if (env === undefined) throw new Error("This agent has no environment, so there is no file to read.");
    const path = `${EVIDENCE_DIR}/${name}`;
    const read = await env.readBinaryFile(path, context);
    if (!read.ok) throw new Error(`${path} cannot be read (${read.error.code}); save the screenshot before uploading it.`);
    const target: UploadTarget = { kind: "signal", id: await signalIdOf(companyId, type, input.signalCode) };
    const folder = await mkdtemp(join(tmpdir(), "crm-upload-"));
    try {
      await writeFile(join(folder, name), read.value);
      const result = await uploadEvidence(TWENTY, folder, target, [name]);
      const failure = result.errors[0];
      if (failure !== undefined) throw new Error(`Twenty refused ${name}: ${failure.error}`);
      return text({ attached: name, signal: input.signalCode, alreadyThere: result.uploaded.length === 0 });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
});

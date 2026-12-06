// The CRM tools an agent may call. Each call is scoped by the session's company and research type.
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
import { loadCompany, loadChannels, loadLead, loadPeople, SIGNAL_FIELDS } from "./load.ts";
import { FAST_MOBILE_SCORE, measuredMobileFor, SLOW_LCP_SECONDS } from "./measure.ts";
import { rememberSignal, signalRunOf } from "./signal-run.ts";
import { uploadEvidence, type UploadTarget } from "./upload.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHANNEL_TYPES = ["EMAIL", "CONTACT_FORM", "FACEBOOK_PAGE", "INSTAGRAM", "LINKEDIN", "PHONE", "LETTER", "WHATSAPP"] as const;
const CHANNEL_SOURCES = ["OWN_WEBSITE", "GOOGLE_LISTING", "OWN_SOCIAL", "CONFIRMED_BY_PHONE", "FORM_CODE", "DIRECTORY", "REVIEW_SITE", "OTHER_PLATFORM"] as const;
const NAME_SOURCES = ["OWN_SITE", "GOOGLE_LISTING", "REVIEW", "DIRECTORY"] as const;
const SEGMENTS = ["E", "A", "B", "C", "D", "F"] as const;
/** A US Census metro short name, never the long CBSA title. */
const METRO = /^[A-Z][A-Za-z .'-]+, [A-Z]{2}$/;
/** What one signal's evidence field holds; a second finding is appended inside it, never past it. */
const EVIDENCE_LIMIT = 2_000;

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
  jobTitle: str({ minLength: 1, maxLength: 200, description: "The role the business publishes next to this name, for example owner or manager." }),
  nameSource: oneOf(NAME_SOURCES),
});
const AddSignal = obj({
  code: str({ minLength: 1, maxLength: 60 }),
  evidence: str({ minLength: 1, maxLength: 2_000 }),
  evidenceFile: opt(str({ pattern: "^[A-Za-z0-9._-]{1,120}$" })),
});
const RetractSignal = obj({
  id: str({ minLength: 1, maxLength: 64, description: "The id of the signal this run created." }),
  reason: str({ minLength: 1, maxLength: 500, description: "Why the signal is wrong, in one or two sentences." }),
});
const SetCompany = obj({
  website: opt(str({ minLength: 1, maxLength: 300 })),
  segment: opt(oneOf(SEGMENTS)),
  metro: opt(str({
    minLength: 1,
    maxLength: 100,
    description: "The US Census metro short name, <principal city>, <ST>, for example Los Angeles, CA.",
  })),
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
    const jobTitle = input.jobTitle.trim();
    if (jobTitle === "") throw new Error("The job title is empty after trimming.");
    const people = await loadPeople(TWENTY, companyId);
    const existing = people.find((person) => fullName(person.firstName ?? "", person.lastName) === fullName(firstName, lastName));
    if (existing !== undefined) return text({ created: false, id: existing.id });
    if (people.length >= 2) throw new Error("At most 2 people per company: the owner and one manager.");
    const created = await TWENTY.create("Person", {
      name: { firstName, ...(lastName === undefined ? {} : { lastName }) },
      nameSource: input.nameSource,
      companyId,
      jobTitle,
    });
    return text({ created: true, id: String(created["id"] ?? "") });
  },
});

export const twentyAddSignal = defineTool({
  name: "twenty_add_signal",
  description:
    "Record one finding with the evidence, using a signal code that belongs to this research type. A code this " +
    "company already has gets your evidence added to the existing signal (one signal per code); a code a person rejected is refused.",
  parameters: AddSignal,
  replay: "safe",
  executionMode: "sequential",
  async execute(input: Static<typeof AddSignal>, api, context) {
    const { companyId, type, runId } = await scopeOf(api, context, RESEARCH_TYPES);
    if (!Object.hasOwn(SIGNAL_RULES, input.code) || SIGNAL_RULES[input.code]?.researchType !== type) {
      throw new Error(`Signal ${input.code} does not belong to ${type} research. Allowed codes: ${allowedSignals(type).join(", ")}.`);
    }
    if (input.code === "SLOW_MOBILE") {
      const lcp = measuredMobileFor(runId)?.lcpSeconds;
      if (typeof lcp !== "number" || lcp <= SLOW_LCP_SECONDS) {
        throw new Error(`SLOW_MOBILE needs the mobile Largest Contentful Paint this run measured to be over ${SLOW_LCP_SECONDS} seconds, Google's own "poor" line; a missing or older measurement is not enough.`);
      }
    }
    if (input.code === "FAST_MOBILE") {
      const measured = measuredMobileFor(runId);
      const fast = typeof measured?.score === "number" && measured.score >= FAST_MOBILE_SCORE
        && typeof measured.lcpSeconds === "number" && measured.lcpSeconds <= SLOW_LCP_SECONDS;
      if (!fast) {
        throw new Error(`FAST_MOBILE needs this run's mobile PageSpeed at ${FAST_MOBILE_SCORE} or more and its Largest Contentful Paint at ${SLOW_LCP_SECONDS} seconds or less.`);
      }
    }
    const company = await loadCompany(TWENTY, companyId);
    const existing = await TWENTY.listAll("researchSignals", "ResearchSignal", "id status evidence", {
      and: [{ companyId: { eq: companyId } }, { code: { eq: input.code } }],
    });
    const first = existing[0];
    if (first !== undefined) {
      const id = String(first["id"] ?? "");
      const record = await signalRunOf(api, runId, context);
      if (record.retracted[id] === true) {
        // This run withdrew it earlier, so recording it again restores the corrected version.
        const status = signalDefaultStatus(input.code);
        await TWENTY.update("ResearchSignal", id, {
          status,
          evidence: `${input.evidence}\n\n(Earlier version retracted in this run.)`,
        });
        await rememberSignal(api, runId, { restored: id }, context);
        return text({ created: false, restored: true, id, status });
      }
      if (first["status"] === "REJECTED") {
        return text({
          created: false,
          appended: false,
          rejected: true,
          id,
          reason: `A person rejected ${input.code} for this company; it is not recorded again.`,
        });
      }
      const evidence = String(first["evidence"] ?? "");
      // A replay of this run's create or append must not add the same text again. Comparing the text also
      // covers a crash between the Twenty create and the record commit, and records the id the crash lost.
      if (evidence === input.evidence) {
        if (record.created[id] !== true) await rememberSignal(api, runId, { created: id }, context);
        return text({ created: false, appended: false, id, reason: "Already recorded by this run." });
      }
      if (record.created[id] === true && evidence.includes(input.evidence)) {
        return text({ created: false, appended: false, id, reason: "Already recorded by this run." });
      }
      const prefix = `\n\n— also (${type}): `;
      const addition = `${prefix}${input.evidence}`;
      // A replay after a crash must not add the same sentence twice.
      if (evidence.includes(addition)) {
        return text({
          created: false,
          appended: false,
          id,
          reason: "Your evidence is already in this signal; it was not added again.",
        });
      }
      const room = EVIDENCE_LIMIT - evidence.length;
      if (room <= prefix.length) {
        return text({
          created: false,
          appended: false,
          full: true,
          id,
          reason: `The ${input.code} signal's evidence is full; put this finding in your report.`,
        });
      }
      const kept = addition.slice(0, room);
      const trimmed = kept.length < addition.length;
      const keptEvidence = kept.length - prefix.length;
      await TWENTY.update("ResearchSignal", id, { evidence: evidence + kept });
      const reason = [
        `This company already has a ${input.code} signal (one signal per code). Your evidence was added to it.`,
        ...(trimmed
          ? [`Only the first ${keptEvidence} characters of it fit within the ${EVIDENCE_LIMIT}-character limit; put the rest in your report.`]
          : []),
        ...(input.evidenceFile === undefined
          ? []
          : [`The evidence file ${input.evidenceFile} was not added to the existing signal.`]),
      ].join(" ");
      return text({ created: false, appended: true, ...(trimmed ? { trimmed: true } : {}), id, reason });
    }
    const status = signalDefaultStatus(input.code);
    const created = await TWENTY.create("ResearchSignal", {
      name: `${input.code} – ${companyName(company.name)}`,
      companyId,
      code: input.code,
      status,
      evidence: input.evidence,
      ...(input.evidenceFile === undefined ? {} : { evidenceFile: input.evidenceFile }),
    });
    const id = String(created["id"] ?? "");
    await rememberSignal(api, runId, { created: id }, context);
    return text({ created: true, id, status });
  },
});

export const twentyRetractSignal = defineTool({
  name: "twenty_retract_signal",
  description:
    "Withdraw a signal this same run created and that turned out to be wrong; give the reason. Signals from other " +
    "runs are refused. Do not leave a wrong signal with a note asking a person to discard it.",
  parameters: RetractSignal,
  replay: "safe",
  executionMode: "sequential",
  async execute(input: Static<typeof RetractSignal>, api, context) {
    const { companyId, runId } = await scopeOf(api, context, RESEARCH_TYPES);
    if (!UUID.test(input.id)) throw new Error("That is not a signal id.");
    const reason = input.reason.trim();
    if (reason === "") throw new Error("The retraction reason is empty after trimming.");
    const record = await signalRunOf(api, runId, context);
    if (record.created[input.id] !== true) throw new Error("This run did not create that signal, so it cannot be retracted.");
    const found = await TWENTY.getOne("researchSignals", "ResearchSignal", SIGNAL_FIELDS, input.id);
    if (found === null) throw new Error("That signal no longer exists.");
    if (String(found["companyId"] ?? "") !== companyId) throw new Error("That signal belongs to another company.");
    const evidence = String(found["evidence"] ?? "");
    if (found["status"] === "REJECTED") {
      // A replay after the update but before the record commit: the note proves this run's retraction.
      if (evidence.includes("Retracted by the research agent:")) await rememberSignal(api, runId, { retracted: input.id }, context);
      return text({ retracted: false, id: input.id, reason: "That signal is already rejected." });
    }
    const note = `\n\nRetracted by the research agent: ${reason}`;
    // The note is never dropped: cut the old evidence instead when the field is full.
    const keptEvidence = evidence.slice(0, Math.max(0, EVIDENCE_LIMIT - note.length));
    await TWENTY.update("ResearchSignal", input.id, { status: "REJECTED", evidence: keptEvidence + note });
    await rememberSignal(api, runId, { retracted: input.id }, context);
    return text({ retracted: true, id: input.id });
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
        if (!METRO.test(metro)) {
          throw new Error(
            `The metro must be the Census metro short name, "<principal city>, <ST>", for example Los Angeles, CA; "${metro}" is not one.`,
          );
        }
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
    const { companyId, type } = await scopeOf(api, context, ["DESIGN_REVIEW", "PROFILE"]);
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

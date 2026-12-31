// One due outreach message: what the writer sees, how a Touch is written, and what the schedule offers.
import {
  emailGapDays, formEmailGapDays, formGapDays, maxForms, maxPerPerson, secondContactDays, writeAttempts, writeModel,
} from "../settings.ts";
import { byOutreachWeight, RULES_VERSION, SIGNAL_RULES } from "../rules.ts";
import type { TwentyClient } from "../twenty/client.ts";
import type { JsonObject } from "../twenty/json.ts";
import { loadChannels, loadChannelsFor, loadCompany, loadOutreachCompanies, loadPeople, loadPeopleFor, loadRows, loadSignals, loadTouches, loadTouchesFor, today } from "../twenty/load.ts";
import type { Company, ResearchRow, Signal, Touch } from "../twenty/types.ts";
import type { Draft, Review } from "../schemas.ts";
import { KIT, kitFor, momentOf, type BusinessType, type HarmLevel, type LeadKit, type Moment } from "./kit.ts";
import { chooseChannel, dueMessages, formChannel, mayWrite, outreachReady, transportOf, type SendLimits } from "./rules.ts";

const KIT_VERSION = `${KIT.version} (${KIT.kitUpdated})`;

export type WriteSelector = {
  readonly companyId: string;
  readonly kind: "form" | "email";
  readonly personId: string | null;
  readonly messageNumber: number;
  readonly life: number;
};

export type WriteTask = {
  readonly company: {
    readonly id: string;
    readonly name: string;
    readonly website: string | null;
    readonly mainPhone: string | null;
    readonly address: string | null;
    readonly city: string | null;
    readonly metro: string | null;
    readonly segment: string | null;
    readonly tier: string | null;
    readonly scoreTotal: number | null;
    readonly contactLevel: string | null;
  };
  readonly person: { readonly id: string; readonly name: string; readonly jobTitle: string | null };
  /** First name for the greeting when a real human contact is known (also used on contact forms); null falls back to "Hi there,". */
  readonly greetingFirstName: string | null;
  readonly form: boolean;
  readonly channel: { readonly id: string; readonly channelType: string; readonly value: string };
  /** All usable published channels on the lead, so the writer can spot phone/contact mismatches. */
  readonly channels: {
    readonly channelType: string;
    readonly value: string;
    readonly source: string | null;
    readonly note: string | null;
  }[];
  readonly messageNumber: number;
  readonly life: number;
  readonly today: string;
  /** The rules version the weights and definitions below come from. */
  readonly rulesVersion: number;
  /** Confirmed problem signals, most provable opener first: outreach weight descending, ties in rules-file order. */
  readonly signals: {
    readonly code: string;
    /** How provable and how good an opener the signal is (the outreach weight, 0 to 4). */
    readonly weight: number;
    readonly supportOnly: boolean;
    /** The customer moment the problem belongs to. */
    readonly moment: Moment | null;
    /** How much it is likely to hurt this kind of business (the kit's business lens). */
    readonly harm: HarmLevel;
    readonly definition: string;
    readonly evidence: string | null;
    readonly evidenceFile: string | null;
  }[];
  /** Confirmed strengths: things the business does well, each with its evidence. Never problems. */
  readonly strengths: { readonly code: string; readonly definition: string; readonly evidence: string | null; readonly evidenceFile: string | null }[];
  /** What kind of rug business this is, from its CRM segment; the lens behind every `harm`. */
  readonly businessTypes: BusinessType[];
  /** The fact kit, cut down to this lead: proof rules, moments, the signal guide, the loss-logic cards and the citable facts. */
  readonly kit: LeadKit;
  /** Moments and lead signals already used by earlier messages in this life. */
  readonly used: { readonly moments: Moment[]; readonly leads: string[] };
  readonly research: { readonly aspect: string; readonly summary: string; readonly resultMd: string; readonly evidenceFiles: string[] }[];
  readonly evidenceNames: string[];
  readonly history: {
    life: number | null;
    messageNumber: number | null;
    angle: string | null;
    /** The signals that message used, its primary first. */
    signalUsed: string[];
    /** The brief that message was written from. */
    factUsed: string | null;
    subject: string | null;
    status: string | null;
    sentAt: string | null;
  }[];
  readonly existingId?: string;
  readonly missingChannel?: boolean;
  readonly notReady?: boolean;
};

export type WriteStart = WriteSelector & {
  readonly companyName: string;
  readonly attempt: number;
  readonly dueAt: number;
};

/**
 * How much of each research report the writer and reviewer get. Claims rest on the signals' and strengths' evidence;
 * the report adds context, and its full text stays on the CRM row.
 */
const RESEARCH_EXCERPT = 1_500;

function excerpt(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n[… the rest of this report is on the CRM row]`;
}

function time(value: string | null): number {
  if (value === null) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function evidenceNames(rows: readonly ResearchRow[]): string[] {
  const names = new Set<string>();
  for (const row of rows) {
    for (const name of String(row.evidenceFiles ?? "").split(/\n+/)) {
      const trimmed = name.trim();
      if (trimmed !== "") names.add(trimmed);
    }
  }
  return [...names];
}

function transportOfTouch(touch: Touch): string {
  return String(touch.transport ?? "EMAIL");
}

function existingTouch(touches: readonly Touch[], selector: WriteSelector, transport: string): Touch | undefined {
  return touches.find(
    (touch) =>
      (touch.personId ?? null) === selector.personId &&
      Number(touch.life ?? 1) === selector.life &&
      Number(touch.messageNumber ?? 1) === selector.messageNumber &&
      transportOfTouch(touch) === transport &&
      touch.status !== "CANCELLED" &&
      touch.status !== "FAILED",
  );
}

function confirmedSignals(signals: readonly Signal[]): Map<string, Signal> {
  const confirmed = new Map<string, Signal>();
  for (const signal of signals) {
    if (signal.status === "CONFIRMED" && signal.code !== null && !confirmed.has(signal.code)) confirmed.set(signal.code, signal);
  }
  return confirmed;
}

/** Confirmed problem signals in the order the writer should consider them, each with its weight, moment and harm. */
function rankedSignals(confirmed: ReadonlyMap<string, Signal>, kit: LeadKit): WriteTask["signals"] {
  const problems = [...confirmed.keys()].filter((code) => SIGNAL_RULES[code]?.strength !== true);
  return byOutreachWeight(problems).map((code) => {
    const signal = confirmed.get(code);
    const rule = SIGNAL_RULES[code];
    return {
      code,
      weight: rule?.outreachWeight ?? 0,
      supportOnly: rule?.supportOnly === true,
      moment: momentOf(code),
      harm: kit.signalGuide[code]?.harm ?? "medium",
      definition: rule?.notes ?? "unknown code: flag it, never use it",
      evidence: signal?.evidence ?? null,
      evidenceFile: signal?.evidenceFile ?? null,
    };
  });
}

function strengthsOf(confirmed: ReadonlyMap<string, Signal>): WriteTask["strengths"] {
  return [...confirmed.entries()]
    .filter(([code]) => SIGNAL_RULES[code]?.strength === true)
    .map(([code, signal]) => ({
      code,
      definition: SIGNAL_RULES[code]?.notes ?? "",
      evidence: signal.evidence ?? null,
      evidenceFile: signal.evidenceFile ?? null,
    }));
}

/** Touches that count as used: written or sent, not cancelled, failed, blocked or rejected. */
const NOT_USED = new Set(["CANCELLED", "FAILED", "BLOCKED", "REJECTED"]);

/** The moments and lead signals earlier messages in this life already used; the lead is the first signal used. */
export function usedBefore(history: WriteTask["history"], life: number): WriteTask["used"] {
  const moments = new Set<Moment>();
  const leads = new Set<string>();
  for (const entry of history) {
    if (Number(entry.life ?? 1) !== life || NOT_USED.has(String(entry.status ?? ""))) continue;
    const lead = entry.signalUsed[0];
    if (lead === undefined) continue;
    leads.add(lead);
    const moment = momentOf(lead);
    if (moment !== null) moments.add(moment);
  }
  return { moments: [...moments], leads: [...leads] };
}

/** The brief a message was written from, as the Touch's fact-used text: moment, observations, strength, loss argument, offers, log. */
export function briefText(draft: Draft): string {
  const weight = (code: string): string => `${code} (weight ${SIGNAL_RULES[code]?.outreachWeight ?? "?"})`;
  const codes = draftSignals(draft);
  const observed =
    codes.length === draft.observations.length
      ? codes.map((code, index) => `${weight(code)}: ${draft.observations[index] ?? ""}`)
      : codes.length === 1 && draft.observations.length > 0
        ? [`${weight(codes[0]!)}: ${draft.observations.join(" ")}`]
        : codes.map((code, index) => `${weight(code)}: ${draft.observations[index] ?? ""}`);
  return [
    `Selection: ${draft.selectionStatus}, rules v${RULES_VERSION}, kit v${KIT_VERSION}`,
    `Recipe: ${draft.recipe === "" ? "NONE" : draft.recipe}`,
    `Moment: ${draft.moment === "" ? "NONE" : draft.moment}`,
    `Observations: ${observed.length === 0 ? "NONE" : observed.join(" | ")}`,
    `Strength: ${draft.strength === "" ? "NONE" : `${draft.strength}: ${draft.strengthFact}`}`,
    `Cited fact: ${draft.citedFact === "" ? "NONE" : draft.citedFact}`,
    `Loss card: ${draft.lossCard === "" ? "NONE" : draft.lossCard}`,
    `Loss argument: ${draft.lossArgument === "" ? "NONE" : draft.lossArgument}`,
    `Ready to offer: ${draft.readyToOffer.length === 0 ? "[]" : draft.readyToOffer.join("; ")}`,
    `Decision log: ${draft.decisionLog}`,
  ].join("\n");
}

/** The problem signals a draft used, its lead first. */
export function draftSignals(draft: Draft): string[] {
  return draft.signals.map((code) => code.trim()).filter((code) => code !== "");
}

const GENERIC_FIRST_NAMES = new Set([
  "admin",
  "contact",
  "info",
  "owner",
  "sales",
  "staff",
  "support",
  "team",
  "unnamed",
]);

function validFirstName(raw: string | null | undefined): string | null {
  const first = (raw ?? "").trim().split(/\s+/)[0] ?? "";
  if (first.length < 2 || first.length > 24) return null;
  if (!/^[A-Za-z][A-Za-z'-]*$/.test(first)) return null;
  if (GENERIC_FIRST_NAMES.has(first.toLowerCase())) return null;
  return first;
}

function greetingNameFor(
  person: { readonly firstName: string | null } | undefined,
  form: boolean,
): string | null {
  // Never address a specific person on a website contact form: it is not guaranteed that person reads it.
  if (form) return null;
  return validFirstName(person?.firstName);
}

function addressLine(address: Company["address"]): string | null {
  if (address === null) return null;
  const parts = [
    address.addressStreet1,
    address.addressCity,
    [address.addressState, address.addressPostcode].filter(Boolean).join(" "),
  ]
    .map((part) => (part ?? "").trim())
    .filter((part) => part !== "");
  return parts.length === 0 ? null : parts.join(", ");
}

/** The current data for one write run; the schedule's selector is checked again against the CRM. */
export async function readWrite(client: TwentyClient, selector: WriteSelector): Promise<WriteTask> {
  const company = await loadCompany(client, selector.companyId);
  const [people, channels, touches, rows, signals] = await Promise.all([
    loadPeople(client, company.id),
    loadChannels(client, company.id),
    loadTouches(client, company.id),
    loadRows(client, [company.id]),
    loadSignals(client, [company.id]),
  ]);
  const form = selector.kind === "form";
  // An email with no person goes to the business's own address and is addressed to the business.
  const inbox = !form && selector.personId === null;
  const person = form || inbox ? undefined : people.find((candidate) => candidate.id === selector.personId);
  if (!form && !inbox && person === undefined) throw new Error(`Person ${String(selector.personId)} was not found on ${company.id}`);
  const chosen = form ? formChannel(channels) ?? null : chooseChannel(channels, person?.id ?? null) ?? null;
  // The business's own address is an email only; anything else is recorded as a missing channel.
  const channel = inbox && chosen?.channelType !== "EMAIL" ? null : chosen;
  const transport = form ? "FORM" : channel === null ? "EMAIL" : transportOf(channel.channelType);
  const existing = existingTouch(touches, selector, transport);
  const done = rows.filter((row) => row.status === "DONE");
  const confirmed = confirmedSignals(signals);
  const problemCodes = [...confirmed.keys()].filter((code) => SIGNAL_RULES[code]?.strength !== true);
  const kit = kitFor(problemCodes, company.segment);
  const history = touches.map((touch) => ({
    life: touch.life,
    messageNumber: touch.messageNumber,
    angle: touch.angle,
    signalUsed: touch.signalUsed,
    factUsed: touch.factUsed,
    subject: touch.subject,
    status: touch.status,
    sentAt: touch.sentAt,
  }));
  return {
    company: {
      id: company.id,
      name: company.name?.trim() || "Unnamed company",
      website: company.website,
      mainPhone: company.mainPhone,
      address: addressLine(company.address),
      city: company.address?.addressCity?.trim() || null,
      metro: company.metro,
      segment: company.segment,
      tier: company.tier,
      scoreTotal: company.scoreTotal,
      contactLevel: company.contactLevel,
    },
    person: form || inbox
      ? { id: "", name: "the business", jobTitle: null }
      : { id: person?.id ?? "", name: [person?.firstName, person?.lastName].filter(Boolean).join(" ") || "Unnamed contact", jobTitle: person?.jobTitle ?? null },
    greetingFirstName: greetingNameFor(person, form),
    form,
    channel: channel === null
      ? { id: "", channelType: "", value: "" }
      : { id: channel.id, channelType: channel.channelType ?? "", value: channel.value ?? "" },
    channels: channels
      .filter((item) => item.usable === true)
      .map((item) => ({
        channelType: item.channelType ?? "",
        value: item.value ?? "",
        source: item.source,
        note: item.note,
      })),
    messageNumber: selector.messageNumber,
    life: selector.life,
    today: today(),
    rulesVersion: RULES_VERSION,
    signals: rankedSignals(confirmed, kit),
    strengths: strengthsOf(confirmed),
    businessTypes: kit.businessTypes,
    kit,
    used: usedBefore(history, selector.life),
    research: done.map((row) => ({
      aspect: row.aspect ?? "",
      summary: row.summary ?? "",
      resultMd: excerpt(String(row.resultMd ?? ""), RESEARCH_EXCERPT),
      evidenceFiles: String(row.evidenceFiles ?? "").split(/\n+/).map((name) => name.trim()).filter(Boolean),
    })),
    evidenceNames: evidenceNames(done),
    history,
    ...(existing === undefined ? {} : { existingId: existing.id }),
    ...(channel === null ? { missingChannel: true } : {}),
    ...(mayWrite(company, touches) ? {} : { notReady: true }),
  };
}

export type WriteTouchInput = WriteSelector & {
  readonly status: "DRAFT" | "BLOCKED" | "CANCELLED";
  readonly draft: Draft | null;
  readonly review: Review | null;
  readonly rounds: number;
  readonly channelId: string | null;
  /** The model that wrote the draft; without a draft the one in force. */
  readonly model?: string;
  /** True when the first-message writer wrote it. */
  readonly first?: boolean;
};

/** Writes the one Touch row a write run produced, or returns the one that already exists. */
export async function writeTouch(client: TwentyClient, input: WriteTouchInput): Promise<JsonObject> {
  const company = await loadCompany(client, input.companyId);
  const [channels, touches] = await Promise.all([loadChannels(client, company.id), loadTouches(client, company.id)]);
  const personId = input.kind === "form" ? null : input.personId;
  const channel = input.channelId === null ? undefined : channels.find((candidate) => candidate.id === input.channelId);
  const transport = input.kind === "form" ? "FORM" : channel === undefined ? "EMAIL" : transportOf(channel.channelType);
  const existing = existingTouch(touches, input, transport);
  if (existing !== undefined) return { id: existing.id, created: false };
  const allowed = mayWrite(company, touches);
  const status = allowed ? input.status : "CANCELLED";
  // Switched on before the Touch exists: an OFF lead with a message would read as switched off by a person.
  if (allowed && company.outreach !== "ACTIVE") await client.update("Company", company.id, { outreach: "ACTIVE" });
  const fields = input.draft;
  const detail = input.review === null
    ? ""
    : [input.review.summary, ...input.review.issues].join("\n").slice(0, 2_000);
  const created = await client.create("Touch", {
    name: `${company.name?.trim() || "Unnamed company"} – ${input.kind === "form" ? "form" : "email"} ${input.messageNumber}`,
    companyId: company.id,
    ...(personId === null ? {} : { personId }),
    ...(input.channelId === null ? {} : { contactChannelId: input.channelId }),
    direction: "OUTBOUND",
    step: input.messageNumber === 1 ? "FIRST" : "FOLLOW_UP",
    status,
    transport,
    life: input.life,
    messageNumber: input.messageNumber,
    angle: fields?.angle ?? "none",
    ...(fields === null || draftSignals(fields).length === 0 ? {} : { signalUsed: draftSignals(fields) }),
    ...(fields === null
      ? {}
      : {
          factUsed: briefText(fields),
          ask: fields.askType,
          subject: fields.subject,
          body: fields.body,
          evidenceRefs: fields.evidenceRefs.join("\n"),
          give: fields.give,
        }),
    ...(status === "DRAFT" ? {} : { blockedReason: detail }),
    model: input.model ?? writeModel.get(),
    promptVersion: input.first === true ? "outreach-first@3" : "outreach-write@3",
  });
  return { id: String(created["id"] ?? ""), created: true, status };
}

/**
 * Moves a scored lead to not a fit (site already good) when none of its confirmed findings can lead a first message.
 * The CRM's stage guard confirms the move as it would a person's, and its rule X1 then cancels the blocked message and
 * turns outreach off. A lead with no website is left blocked for a person: having no site is not a good site.
 */
export async function markNotAFit(client: TwentyClient, companyId: string): Promise<JsonObject> {
  const company = await loadCompany(client, companyId);
  if (company.stage !== "SCORED" || company.doNotContact === true) return { moved: false, stage: company.stage };
  const signals = await loadSignals(client, [companyId]);
  if (signals.some((signal) => signal.status === "CONFIRMED" && signal.code === "NO_WEBSITE")) {
    return { moved: false, reason: "no website" };
  }
  await client.update("Company", companyId, { stage: "NOT_A_FIT", exitReason: "SITE_ALREADY_GOOD" });
  return { moved: true };
}

/** Every write due now, oldest company first; a form and an email on one company are separate items. */
export async function listOpenWrites(client: TwentyClient, signal?: AbortSignal): Promise<WriteStart[]> {
  signal?.throwIfAborted();
  const companies = (await loadOutreachCompanies(client)).filter(outreachReady);
  if (companies.length === 0) return [];
  // One request per collection for every company, not three per company: the client serializes every request of the
  // process at 80 a minute, so 18 companies already took longer than this poll's own 120 s limit.
  const ids = companies.map((company) => company.id);
  const [people, channels, touches] = await Promise.all([
    loadPeopleFor(client, ids),
    loadChannelsFor(client, ids),
    loadTouchesFor(client, ids),
  ]);
  signal?.throwIfAborted();
  const day = today();
  const maxAttempts = writeAttempts.get();
  const limits: SendLimits = {
    formFormDays: formGapDays.get(),
    formEmailDays: formEmailGapDays.get(),
    emailEmailDays: emailGapDays.get(),
    secondContactDays: secondContactDays.get(),
    maxForms: maxForms.get(),
    maxPerPerson: maxPerPerson.get(),
  };
  const starts: WriteStart[] = [];
  for (const company of companies) {
    const companyPeople = people.filter((person) => person.companyId === company.id);
    const companyChannels = channels.filter((channel) => channel.companyId === company.id);
    const companyTouches = touches.filter((touch) => touch.companyId === company.id);
    if (!mayWrite(company, companyTouches)) continue;
    const due = dueMessages({ company, people: companyPeople, channels: companyChannels, touches: companyTouches, today: day, limits });
    if (due === null) continue;
    const selector: WriteSelector = {
      companyId: company.id,
      kind: due.kind,
      personId: due.personId,
      messageNumber: due.messageNumber,
      life: due.life,
    };
    const attempt = companyTouches.filter(
      (touch) =>
        (touch.personId ?? null) === due.personId &&
        // A form and an email to the business both have no person: the transport tells them apart.
        (String(touch.transport ?? "EMAIL") === "FORM") === (due.kind === "form") &&
        Number(touch.life ?? 1) === due.life &&
        Number(touch.messageNumber ?? 1) === due.messageNumber &&
        String(touch.status ?? "") === "CANCELLED",
    ).length;
    if (attempt >= maxAttempts) continue;
    starts.push({ ...selector, companyName: company.name ?? "Unnamed company", attempt, dueAt: time(company.updatedAt) });
  }
  return starts.sort((left, right) => left.dueAt - right.dueAt || left.companyId.localeCompare(right.companyId));
}

// One due outreach message: what the writer sees, how a Touch is written, and what the schedule offers.
import { WRITE_ATTEMPTS, WRITE_MODEL_NAME } from "../config.ts";
import { byOutreachWeight, RULES_VERSION, SIGNAL_RULES } from "../rules.ts";
import type { TwentyClient } from "../twenty/client.ts";
import type { JsonObject } from "../twenty/json.ts";
import { loadChannels, loadCompany, loadOutreachCompanies, loadPeople, loadRows, loadSignals, loadTouches, today } from "../twenty/load.ts";
import type { ResearchRow, Signal, Touch } from "../twenty/types.ts";
import type { Draft, Review } from "../schemas.ts";
import { canWrite, chooseChannel, dueMessages, formChannel, transportOf } from "./rules.ts";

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
    readonly metro: string | null;
    readonly segment: string | null;
    readonly tier: string | null;
    readonly scoreTotal: number | null;
    readonly contactLevel: string | null;
  };
  readonly person: { readonly id: string; readonly name: string; readonly jobTitle: string | null };
  readonly form: boolean;
  readonly channel: { readonly id: string; readonly channelType: string; readonly value: string };
  readonly messageNumber: number;
  readonly life: number;
  readonly today: string;
  /** The rules version the weights and definitions below come from. */
  readonly rulesVersion: number;
  /** Confirmed signals, strongest opener first: outreach weight descending, ties in rules-file order. */
  readonly signals: {
    readonly code: string;
    readonly weight: number;
    readonly supportOnly: boolean;
    readonly definition: string;
    readonly evidence: string | null;
    readonly evidenceFile: string | null;
  }[];
  readonly research: { readonly aspect: string; readonly summary: string; readonly resultMd: string; readonly evidenceFiles: string[] }[];
  readonly evidenceNames: string[];
  readonly history: {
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

/** Confirmed signals in the order the writer should consider them, each with its weight and definition. */
function rankedSignals(signals: readonly Signal[]): WriteTask["signals"] {
  const confirmed = new Map<string, Signal>();
  for (const signal of signals) {
    if (signal.status === "CONFIRMED" && signal.code !== null && !confirmed.has(signal.code)) confirmed.set(signal.code, signal);
  }
  return byOutreachWeight([...confirmed.keys()]).map((code) => {
    const signal = confirmed.get(code);
    const rule = SIGNAL_RULES[code];
    return {
      code,
      weight: rule?.outreachWeight ?? 0,
      supportOnly: rule?.supportOnly === true,
      definition: rule?.notes ?? "unknown code: flag it, never use it",
      evidence: signal?.evidence ?? null,
      evidenceFile: signal?.evidenceFile ?? null,
    };
  });
}

/** The brief a message was written from, as the Touch's fact-used text: primary, support, why, offers, log. */
export function briefText(draft: Draft): string {
  const weight = (code: string): string => `${code} (weight ${SIGNAL_RULES[code]?.outreachWeight ?? "?"})`;
  return [
    `Selection: ${draft.selectionStatus}, rules v${RULES_VERSION}`,
    `Opener: ${draft.primarySignal === "" ? "NONE" : `${weight(draft.primarySignal)}: ${draft.factUsed}`}`,
    `Support: ${draft.supportSignal === "" ? "NONE" : `${weight(draft.supportSignal)}: ${draft.supportFact}`}`,
    `Relationship: ${draft.relationship === "" ? "NONE" : draft.relationship}`,
    `Ready to offer: ${draft.readyToOffer.length === 0 ? "[]" : draft.readyToOffer.join("; ")}`,
    `Decision log: ${draft.decisionLog}`,
  ].join("\n");
}

/** The signals a draft used, its primary first. */
export function draftSignals(draft: Draft): string[] {
  return [draft.primarySignal, draft.supportSignal].map((code) => code.trim()).filter((code) => code !== "");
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
  const person = form ? undefined : people.find((candidate) => candidate.id === selector.personId);
  if (!form && person === undefined) throw new Error(`Person ${String(selector.personId)} was not found on ${company.id}`);
  const channel = form ? formChannel(channels) ?? null : chooseChannel(channels, person?.id ?? null) ?? null;
  const transport = form ? "FORM" : channel === null ? "EMAIL" : transportOf(channel.channelType);
  const existing = existingTouch(touches, selector, transport);
  const done = rows.filter((row) => row.status === "DONE");
  return {
    company: {
      id: company.id,
      name: company.name?.trim() || "Unnamed company",
      website: company.website,
      metro: company.metro,
      segment: company.segment,
      tier: company.tier,
      scoreTotal: company.scoreTotal,
      contactLevel: company.contactLevel,
    },
    person: form
      ? { id: "", name: "the business", jobTitle: null }
      : { id: person?.id ?? "", name: [person?.firstName, person?.lastName].filter(Boolean).join(" ") || "Unnamed contact", jobTitle: person?.jobTitle ?? null },
    form,
    channel: channel === null
      ? { id: "", channelType: "", value: "" }
      : { id: channel.id, channelType: channel.channelType ?? "", value: channel.value ?? "" },
    messageNumber: selector.messageNumber,
    life: selector.life,
    today: today(),
    rulesVersion: RULES_VERSION,
    signals: rankedSignals(signals),
    research: done.map((row) => ({
      aspect: row.aspect ?? "",
      summary: row.summary ?? "",
      resultMd: String(row.resultMd ?? "").slice(0, 4_000),
      evidenceFiles: String(row.evidenceFiles ?? "").split(/\n+/).map((name) => name.trim()).filter(Boolean),
    })),
    evidenceNames: evidenceNames(done),
    history: touches.map((touch) => ({
      messageNumber: touch.messageNumber,
      angle: touch.angle,
      signalUsed: touch.signalUsed,
      factUsed: touch.factUsed,
      subject: touch.subject,
      status: touch.status,
      sentAt: touch.sentAt,
    })),
    ...(existing === undefined ? {} : { existingId: existing.id }),
    ...(channel === null ? { missingChannel: true } : {}),
    ...(canWrite(company) ? {} : { notReady: true }),
  };
}

export type WriteTouchInput = WriteSelector & {
  readonly status: "DRAFT" | "BLOCKED" | "CANCELLED";
  readonly draft: Draft | null;
  readonly review: Review | null;
  readonly rounds: number;
  readonly channelId: string | null;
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
  const allowed = canWrite(company);
  const status = allowed ? input.status : "CANCELLED";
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
    model: WRITE_MODEL_NAME,
    promptVersion: "outreach-write@2",
  });
  return { id: String(created["id"] ?? ""), created: true, status };
}

/** Every write due now, oldest company first; a form and an email on one company are separate items. */
export async function listOpenWrites(client: TwentyClient, signal?: AbortSignal): Promise<WriteStart[]> {
  signal?.throwIfAborted();
  const companies = await loadOutreachCompanies(client);
  const starts: WriteStart[] = [];
  for (const company of companies) {
    signal?.throwIfAborted();
    if (!canWrite(company)) continue;
    const [people, channels, touches] = await Promise.all([
      loadPeople(client, company.id),
      loadChannels(client, company.id),
      loadTouches(client, company.id),
    ]);
    const due = dueMessages({ company, people, channels, touches, today: today() });
    if (due === null) continue;
    const selector: WriteSelector = {
      companyId: company.id,
      kind: due.kind,
      personId: due.personId,
      messageNumber: due.messageNumber,
      life: due.life,
    };
    const attempt = touches.filter(
      (touch) =>
        (touch.personId ?? null) === due.personId &&
        Number(touch.life ?? 1) === due.life &&
        Number(touch.messageNumber ?? 1) === due.messageNumber &&
        String(touch.status ?? "") === "CANCELLED",
    ).length;
    if (attempt >= WRITE_ATTEMPTS) continue;
    starts.push({ ...selector, companyName: company.name ?? "Unnamed company", attempt, dueAt: time(company.updatedAt) });
  }
  return starts.sort((left, right) => left.dueAt - right.dueAt || left.companyId.localeCompare(right.companyId));
}

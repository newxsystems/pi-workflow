// One outreach message: AI writer, deterministic truth/safety checks, independent reviewer, up to a few rounds.
// On first messages, the AI receives the lead's full verified data (signals, research, channels, strengths, fresh facts)
// and chooses the commercial story, hook, brief positioning, and low-pressure CTA; code enforces only truth and frame.
import { defineWorkflow } from "../../../src/index.ts";
import {
  SENDER_EMAIL,
  SENDER_NAME,
  SENDER_POSTAL_ADDRESS,
  SENDER_WEBSITE,
  TWENTY,
} from "../config.ts";
import { writeMinutes, writeModel, writeRounds } from "../settings.ts";
import { DraftSchema, ReviewSchema, WriteInput, type Draft, type Review } from "../schemas.ts";
import type { JsonObject } from "../twenty/json.ts";
import { numbersIn, reviewKit, type LeadFact } from "./kit.ts";
import {
  assemble,
  cancelledBy,
  EXCLUDED_FIRST_SIGNALS,
  hasScreenshots,
  readabilityIssues,
  signalIsCustomerFacing,
  usableFirstFacts,
} from "./recipes.ts";
import { draftSignals, markNotAFit, readWrite, writeTouch, type WriteTask } from "./write-data.ts";

function normalise(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** The most words a follow-up body may have: an email carries the loss argument, a form field less. */
const MAX_WORDS = { email: 150, form: 100 } as const;

function wordCount(text: string): number {
  return text.trim() === "" ? 0 : text.trim().split(/\s+/).length;
}

/**
 * Owner decision 2026-12-08: no message states a year before this one, whether an old copyright line, a post date, a
 * founding year or a study year. The finding is told in words instead ("an old year", "several years old").
 */
const OLDEST_YEAR_TOLD = 2023;

/** Normalises a US phone string into hyphenated chunks so `650-484-7799` is allowed whenever `+16504847799` is verified. */
function phoneChunks(value: string | null | undefined): string {
  const digits = String(value ?? "").replace(/\D+/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (ten.length !== 10) return "";
  return `${ten.slice(0, 3)}-${ten.slice(3, 6)}-${ten.slice(6)}`;
}

/** Numbers from street addresses and phone lines that happen to look like 4-digit years (e.g. "2000 El Camino Real"). */
function nonYearFourDigits(task: WriteTask): Set<string> {
  const sources = [
    task.company.address ?? "",
    task.company.mainPhone ?? "",
    phoneChunks(task.company.mainPhone),
    ...task.channels.flatMap((channel) => [channel.value, phoneChunks(channel.value)]),
  ].join("\n");
  return numbersIn(sources);
}

/** The issue for a subject and body that state a year before OLDEST_YEAR_TOLD, or none. */
function oldYearIssues(subject: string, body: string, ignore: ReadonlySet<string>): string[] {
  const matches = `${subject}\n${body}`.match(/(?<!-)\b(?:19|20)\d{2}\b(?!-)/g) ?? [];
  const old = [...new Set(matches)].filter((year) => Number(year) < OLDEST_YEAR_TOLD && !ignore.has(year));
  if (old.length === 0) return [];
  return [
    `Never write a year before ${String(OLDEST_YEAR_TOLD)} (${old.join(", ")}): say it in words, such as "an old year" or "several years old", or use the business's own words without the year.`,
  ];
}

/** Every text a number in a message may come from: the lead's verified company/channel/evidence/research data and cited facts. */
function allowedNumbers(task: WriteTask, citedFacts: readonly LeadFact[]): Set<string> {
  const texts: string[] = [
    task.company.name,
    task.company.website ?? "",
    task.company.mainPhone ?? "",
    phoneChunks(task.company.mainPhone),
    task.company.address ?? "",
    task.company.metro ?? "",
    task.person.name,
    SENDER_EMAIL,
    SENDER_WEBSITE,
  ];
  for (const channel of task.channels) texts.push(channel.value, phoneChunks(channel.value), channel.note ?? "");
  for (const signal of task.signals) texts.push(signal.evidence ?? "");
  for (const strength of task.strengths) texts.push(strength.evidence ?? "");
  for (const row of task.research) texts.push(row.summary, row.resultMd);
  for (const fact of citedFacts) texts.push(fact.say, fact.claim, fact.source);
  return numbersIn(texts.join("\n"));
}

/** Deterministic checks for follow-up messages. A draft that fails these never costs a reviewer call. */
export function mechanical(task: WriteTask, draft: Draft): string[] {
  const issues: string[] = [];
  if (!draft.body.trim()) issues.push("The message has no body.");
  if (task.channel.channelType === "EMAIL" && !draft.subject.trim()) issues.push("The message has no subject.");
  if (!draft.angle.trim()) issues.push("The message has no angle.");
  const limit = task.form ? MAX_WORDS.form : MAX_WORDS.email;
  const words = wordCount(draft.body);
  if (words > limit) issues.push(`The body has ${words} words; the limit for this channel is ${limit}.`);

  // The story: one moment, one to three problem signals from it, the lead first.
  const codes = draftSignals(draft);
  const problems = new Map(task.signals.map((signal) => [signal.code, signal]));
  if (!codes.length) issues.push("The message uses no confirmed signal.");
  if (draft.moment === "") issues.push("The message names no moment.");
  if (draft.observations.length !== codes.length) issues.push("Give exactly one observation per signal, in the same order.");
  for (const code of codes) {
    const signal = problems.get(code);
    if (signal === undefined) {
      issues.push(`Signal ${code} is not a confirmed problem signal on this lead.`);
      continue;
    }
    if (signal.moment !== draft.moment) issues.push(`Signal ${code} belongs to the moment "${String(signal.moment)}", not "${draft.moment}".`);
  }
  const lead = codes[0];
  const leadSignal = lead === undefined ? undefined : problems.get(lead);
  if (leadSignal !== undefined) {
    if (leadSignal.weight < 1) issues.push(`Signal ${lead} has weight 0 and can never be used.`);
    if (leadSignal.supportOnly) issues.push(`Signal ${lead} is support only and cannot lead the message.`);
    if (task.used.leads.includes(leadSignal.code)) issues.push(`Signal ${lead} already led an earlier message in this life; lead with another.`);
  }
  for (const code of codes.slice(1)) if ((problems.get(code)?.weight ?? 0) < 1) issues.push(`Signal ${code} has weight 0 and can never be used.`);

  // The strength, the fact and the card must be ones this lead was given.
  if (draft.strength !== "") {
    if (!task.strengths.some((strength) => strength.code === draft.strength)) issues.push(`Strength ${draft.strength} is not confirmed on this lead.`);
    if (!draft.strengthFact.trim()) issues.push("A strength needs its strengthFact.");
  }
  if (draft.citedFact !== "" && !task.kit.facts.some((fact) => fact.id === draft.citedFact)) {
    issues.push(`Fact ${draft.citedFact} is not among the facts given for this lead.`);
  }
  if (draft.lossCard !== "") {
    const card = task.kit.cards.find((candidate) => candidate.id === draft.lossCard);
    if (card === undefined) issues.push(`Card ${draft.lossCard} is not among the cards given for this lead.`);
    else if (!codes.some((code) => card.signals.includes(code))) issues.push(`Card ${draft.lossCard} does not cover any signal the message uses.`);
  }

  // No number from nowhere: every figure in the message is in the verified data or the cited fact.
  const fact = task.kit.facts.find((candidate) => candidate.id === draft.citedFact);
  const allowed = allowedNumbers(task, fact === undefined ? [] : [fact]);
  const stray = [...numbersIn(`${draft.subject}\n${draft.body}`)].filter((number) => !allowed.has(number));
  if (stray.length > 0) {
    issues.push(`These numbers are not in the lead's evidence or the cited fact's approved wording: ${stray.join(", ")}.`);
  }
  issues.push(...oldYearIssues(draft.subject, draft.body, nonYearFourDigits(task)));

  if (!draft.evidenceRefs.length) issues.push("The message cites no evidence.");
  const evidence = new Set(task.evidenceNames);
  for (const ref of draft.evidenceRefs) if (!evidence.has(ref)) issues.push(`Evidence ${ref} is not listed on a research row.`);
  const usedAngles = new Set(task.history.map((entry) => normalise(entry.angle)).filter(Boolean));
  if (usedAngles.has(normalise(draft.angle))) issues.push(`Angle "${draft.angle}" was already used on this lead.`);
  return issues;
}

/** Whether this is the first message of the lead's current life: nothing in this life was sent yet. */
export function isFirst(task: WriteTask): boolean {
  return !task.history.some((entry) => Number(entry.life ?? 1) === task.life && Boolean(entry.sentAt));
}

export type FirstSignal = {
  readonly code: string;
  readonly weight: number;
  readonly supportOnly: boolean;
  readonly harm: string;
  readonly moment: string | null;
  /** False for unlinked demo pages or footer-only links that real customers do not encounter. */
  readonly customerFacing: boolean;
  readonly definition: string;
  readonly evidence: string | null;
  readonly evidenceFile: string | null;
};

/** Everything the first-message writer and reviewer see: full verified company, channel, signal, research, and fresh-fact context. */
export type FirstView = {
  readonly business: {
    readonly name: string;
    readonly website: string | null;
    readonly mainPhone: string | null;
    readonly address: string | null;
    readonly city: string | null;
    readonly metro: string | null;
    readonly kind: string[];
    readonly tier: string | null;
    readonly scoreTotal: number | null;
  };
  readonly channel: "CONTACT_FORM" | "EMAIL" | string;
  readonly greeting: string;
  readonly recipient: string;
  readonly sender: {
    readonly name: string;
    readonly company: string;
    readonly website: string;
    readonly email: string;
    readonly focus: string;
  };
  readonly channels: WriteTask["channels"];
  readonly signals: FirstSignal[];
  readonly strengths: { readonly code: string; readonly definition: string; readonly evidence: string }[];
  readonly research: WriteTask["research"];
  readonly facts: LeadFact[];
  readonly hasScreenshots: boolean;
  readonly evidenceNames: string[];
  readonly anglesUsed: string[];
};

export function firstView(task: WriteTask): FirstView {
  const strengthCodes = task.strengths.map((strength) => strength.code);
  const cancelled = cancelledBy(strengthCodes);
  const signals: FirstSignal[] = task.signals
    .filter((signal) => !EXCLUDED_FIRST_SIGNALS.has(signal.code) && !cancelled.has(signal.code))
    .map((signal) => ({
      code: signal.code,
      weight: signal.weight,
      supportOnly: signal.supportOnly,
      harm: signal.harm,
      moment: signal.moment,
      customerFacing: signalIsCustomerFacing(signal.code, signal.evidence ?? ""),
      definition: signal.definition,
      evidence: signal.evidence,
      evidenceFile: signal.evidenceFile,
    }));
  const strengths = task.strengths
    .filter((strength) => strength.code !== "FAST_MOBILE" && (strength.evidence ?? "").trim() !== "")
    .map((strength) => ({ code: strength.code, definition: strength.definition, evidence: strength.evidence ?? "" }));
  return {
    business: {
      name: task.company.name,
      website: task.company.website,
      mainPhone: task.company.mainPhone,
      address: task.company.address,
      city: task.company.city,
      metro: task.company.metro,
      kind: task.businessTypes,
      tier: task.company.tier,
      scoreTotal: task.company.scoreTotal,
    },
    channel: task.form ? "CONTACT_FORM" : task.channel.channelType,
    greeting: task.form ? "Hi," : task.greetingFirstName ? `Hi ${task.greetingFirstName},` : "Hi there,",
    recipient: task.form ? "the business, through the contact form on its website" : task.person.name,
    sender: {
      name: SENDER_NAME,
      company: "newxsystems",
      website: SENDER_WEBSITE,
      email: SENDER_EMAIL,
      focus: "builds and improves websites specifically for independent rug cleaners, repair shops, and rug galleries",
    },
    channels: task.channels,
    signals,
    strengths,
    research: task.research,
    facts: usableFirstFacts(task.kit),
    hasScreenshots: hasScreenshots(task.evidenceNames),
    evidenceNames: task.evidenceNames,
    anglesUsed: task.history.map((entry) => entry.angle ?? "").filter(Boolean),
  };
}

/** The fact ids a draft cites: zero, one, or two, comma separated. */
export function citedIds(draft: Draft): string[] {
  return draft.citedFact.split(",").map((id) => id.trim()).filter(Boolean);
}

/** The full first message: safe greeting, the AI-written body (hook through CTA), and the sign-off block. */
export function firstBody(task: WriteTask, draft: Draft): string {
  return assemble({
    firstName: task.greetingFirstName,
    main: draft.body,
    form: task.form,
    senderName: SENDER_NAME,
    senderWebsite: SENDER_WEBSITE,
    senderEmail: SENDER_EMAIL,
    senderPostalAddress: SENDER_POSTAL_ADDRESS,
  });
}

/** Truth, safety, and voice checks on an AI-composed first message (without forcing a fixed story or template). */
export function mechanicalFirst(task: WriteTask, view: FirstView, draft: Draft): string[] {
  const issues: string[] = [];
  const main = draft.body;
  if (!main.trim()) issues.push("The message has no body.");
  if (!task.form && !draft.subject.trim()) issues.push("An email needs a subject.");
  if (task.form && draft.subject.trim()) issues.push("A contact-form message has no subject: leave it empty.");
  if (draft.subject.length > 60) issues.push("Keep the subject under 60 characters.");
  if (!draft.angle.trim()) issues.push("The message has no angle.");

  // Signals: 1 to 3 confirmed, non-cancelled, customer-facing problem signals chosen by the writer.
  const codes = draftSignals(draft);
  const byCode = new Map(view.signals.map((signal) => [signal.code, signal]));
  if (codes.length === 0) issues.push("Choose at least one confirmed customer-facing problem signal in `signals`.");
  if (codes.length > 3) issues.push("Use at most 3 signals in `signals`.");
  for (const code of codes) {
    const signal = byCode.get(code);
    if (signal === undefined) {
      issues.push(`Signal ${code} is not an available confirmed problem signal on this lead.`);
      continue;
    }
    if (signal.weight < 1) issues.push(`Signal ${code} has weight 0 and cannot be used as a problem.`);
    if (!signal.customerFacing) {
      issues.push(`Signal ${code} is not customer-facing (for example an unlinked demo page or footer-only link); do not build outreach around it.`);
    }
  }
  const lead = codes[0] === undefined ? undefined : byCode.get(codes[0]);
  if (lead !== undefined) {
    if (lead.supportOnly) issues.push(`Signal ${lead.code} is support-only and cannot lead the message.`);
    if (task.used.leads.includes(lead.code)) issues.push(`Signal ${lead.code} already led an earlier message; lead with another.`);
  }
  if (draft.observations.length !== codes.length) {
    issues.push("Give exactly one factual observation per chosen signal in `observations`, in the same order.");
  }

  // Strength is strictly optional: if named, it must be confirmed on this lead.
  if (draft.strength !== "" && !view.strengths.some((strength) => strength.code === draft.strength)) {
    issues.push(`Strength ${draft.strength} is not an available confirmed strength on this lead.`);
  }

  // Facts are optional: at most one or two valid fresh facts, respecting year and Tier C source rules when cited.
  const offeredFacts = new Map(view.facts.map((fact) => [fact.id, fact]));
  const ids = citedIds(draft);
  if (ids.length > 2) issues.push("Cite at most two facts.");
  for (const id of ids) if (!offeredFacts.has(id)) issues.push(`Fact ${id} is not in task.facts.`);
  const facts = ids.map((id) => offeredFacts.get(id)).filter((fact): fact is LeadFact => fact !== undefined);
  for (const fact of facts) {
    if (fact.mustStateYear) {
      const years = `${fact.say} ${fact.source}`.match(/\b(19|20)\d{2}\b/g) ?? [];
      if (!years.some((year) => main.includes(year))) issues.push(`Fact ${fact.id} must state its year (${[...new Set(years)].join(" or ")}).`);
    }
    if (fact.tier === "C") {
      const name = String(fact.source).split(/[\s(/,]/)[0] ?? "";
      if (name && !main.includes(name)) issues.push(`Fact ${fact.id} is tier C: name its source (${name}) in the message.`);
    }
  }

  // Every number must trace back to verified company/channel/evidence/research data or a cited fact.
  const allowed = allowedNumbers(task, facts);
  const stray = [...numbersIn(`${draft.subject}\n${main}`)].filter((number) => !allowed.has(number));
  if (stray.length > 0) {
    issues.push(
      `These numbers are not in the lead's verified data or cited facts: ${stray.join(", ")}. Write small counts like "two or three" or "one" in words instead of digits.`,
    );
  }
  issues.push(...oldYearIssues(draft.subject, main, nonYearFourDigits(task)));

  if (!view.hasScreenshots && /\bscreenshots?\b/i.test(main)) {
    issues.push("Do not offer screenshots: no saved screenshot image exists on this lead.");
  }
  if (task.form && SENDER_EMAIL !== "" && !main.toLowerCase().includes(SENDER_EMAIL.toLowerCase())) {
    issues.push(`On a contact form, include our reply email (${SENDER_EMAIL}) in your CTA so the owner knows where to reply.`);
  }
  const evidence = new Set(task.evidenceNames);
  for (const ref of draft.evidenceRefs) if (!evidence.has(ref)) issues.push(`Evidence ${ref} is not listed in evidenceNames.`);
  const usedAngles = new Set(task.history.map((entry) => normalise(entry.angle)).filter(Boolean));
  if (usedAngles.has(normalise(draft.angle))) issues.push(`Angle "${draft.angle}" was already used on this lead.`);
  issues.push(...readabilityIssues(main, firstBody(task, draft)));
  return issues;
}

function revisionPrompt(review: Review, round: number, maxRounds: number): string {
  const fromCode = review.summary.startsWith("Deterministic checks failed");
  const header = fromCode
    ? `This draft failed deterministic code checks before review (round ${round} of ${maxRounds}).`
    : `This draft was rejected by an independent review (round ${round} of ${maxRounds}).`;
  return [
    header,
    "Fix every item below and return the corrected draft. Do not drop a requirement to satisfy a reviewer.",
    ...review.issues.map((issue, index) => `${index + 1}. ${issue}`),
  ].join("\n");
}

export const outreachWrite = defineWorkflow({
  name: "outreach-write",
  // It leads to real businesses: no agent starts it, retries it or makes it go on.
  peopleOnly: true,
  version: 15,
  input: WriteInput,
  async run(ctx, input): Promise<JsonObject> {
    const selector = {
      companyId: input.companyId,
      kind: input.kind,
      personId: input.personId ?? null,
      messageNumber: input.messageNumber,
      life: input.life,
    } as const;
    let task: WriteTask | undefined;
    try {
      task = await ctx.step("read-write", () => readWrite(TWENTY, selector));
      if (task.existingId !== undefined) return { skipped: true, touchId: task.existingId, reason: "a message for this person and number already exists" };
      if (task.notReady === true) return { skipped: true, reason: "the lead is switched off, not researched, or has signals to confirm" };
      if (task.missingChannel === true || task.channel.id === "") {
        const review: Review = {
          verdict: "BLOCK",
          summary: "No usable channel for this contact",
          issues: ["This contact has no usable channel for this message number."],
        };
        const written = await ctx.step("write-touch", () =>
          writeTouch(TWENTY, { ...selector, status: "BLOCKED", draft: null, review, rounds: 0, channelId: null }),
        );
        return { touchId: written["id"] ?? null, status: "BLOCKED", rounds: 0, issues: review.issues };
      }

      let draft: Draft | undefined;
      let review: Review | undefined;
      let rounds = 0;
      let model: string | undefined;
      // Each agent keeps one session across rounds, so the task goes in its first message only; later rounds send
      // what changed. The reviewer's first call may come after round 1, when round 1 failed the code checks.
      let reviewerHasTask = false;
      const first = isFirst(task);
      const view = first ? firstView(task) : undefined;
      const eligible =
        view === undefined
          ? []
          : view.signals.filter(
              (signal) => signal.weight >= 1 && !signal.supportOnly && signal.customerFacing && !task!.used.leads.includes(signal.code),
            );
      if (view !== undefined && eligible.length === 0) {
        const review: Review = {
          verdict: "BLOCK",
          summary: "No customer-facing problem signal strong enough to lead a first message",
          issues: ["None of this lead's confirmed signals is a customer-facing problem worth opening outreach on."],
        };
        const written = await ctx.step("write-touch", () =>
          writeTouch(TWENTY, { ...selector, status: "BLOCKED", draft: null, review, rounds: 0, channelId: task?.channel.id ?? null, first: true }),
        );
        const exit = await ctx.step("not-a-fit", () => markNotAFit(TWENTY, selector.companyId));
        return { touchId: written["id"] ?? null, status: "BLOCKED", rounds: 0, issues: review.issues, exit };
      }
      // Both read once in a step, so a replay goes the same number of rounds.
      const maxRounds = await ctx.step("max-rounds", () => writeRounds.get());
      const timeoutMs = await ctx.step("time-limit", () => writeMinutes.get() * 60_000);
      for (let round = 1; round <= maxRounds; round++) {
        rounds = round;
        // The message names the model of its last draft, also when the setting changes before it is stored.
        model = await ctx.step(`model-${round}`, () => writeModel.get());
        draft = await ctx.agent(`writer-${round}`, {
          agent: first ? "outreach-first-writer" : "outreach-writer",
          session: "writer",
          timeoutMs,
          prompt: JSON.stringify(
            round === 1 || review === undefined
              ? first ? { task: view, round, maxRounds } : { task, round, maxRounds }
              : {
                  round,
                  maxRounds,
                  note: "The task is the one in your first message of this session; it has not changed.",
                  previousReview: review,
                  revisionRequest: revisionPrompt(review, round, maxRounds),
                },
          ),
          schema: DraftSchema,
          tags: { company: task.company.id, type: "outreach-write" },
        });

        // First messages do not require lossCard or strengthFact; clear empty/unneeded ones instead of wasting a round.
        if (first) draft = { ...draft, lossCard: "", strengthFact: draft.strength === "" ? "" : draft.strengthFact };
        if (draft.refuseReason.trim()) {
          review = { verdict: "BLOCK", summary: `Writer declined: ${draft.refuseReason}`.slice(0, 300), issues: [draft.refuseReason] };
          break;
        }
        const problems = view !== undefined ? mechanicalFirst(task, view, draft) : mechanical(task, draft);
        if (problems.length > 0) {
          review = { verdict: "BLOCK", summary: "Deterministic checks failed before review.", issues: problems };
          continue;
        }
        // A first message is reviewed as the owner will read it: greeting, the writer's body, and sign-off.
        const shown: Draft = view !== undefined ? { ...draft, body: firstBody(task, draft) } : draft;
        review = await ctx.agent(`reviewer-${round}`, {
          agent: first ? "outreach-first-reviewer" : "outreach-reviewer",
          session: "reviewer",
          timeoutMs,
          prompt: JSON.stringify(
            view !== undefined
              ? reviewerHasTask
                ? { round, maxRounds, note: "The task is the one in your first message of this session; it has not changed. Review this revised draft from scratch.", draft: shown }
                : { task: view, draft: shown, round, maxRounds }
              : reviewerHasTask
              ? {
                  round,
                  maxRounds,
                  note: "The task is the one in your first message of this session; it has not changed. Review this revised draft from scratch against it.",
                  kit: reviewKit(task.kit, draft.citedFact, draft.lossCard),
                  draft,
                }
              : { task: { ...task, kit: reviewKit(task.kit, draft.citedFact, draft.lossCard) }, draft, round, maxRounds },
          ),
          schema: ReviewSchema,
          tags: { company: task.company.id, type: "outreach-write" },
        });
        reviewerHasTask = true;
        if (review.verdict === "PASS" && review.issues.length > 0) {
          review = { verdict: "BLOCK", summary: `${review.summary}\n\nPASS requires no issues.`.slice(0, 300), issues: review.issues };
        }
        if (review.verdict === "PASS") break;
      }
      if (draft === undefined || review === undefined) throw new Error("The write loop produced no draft");
      const passed = review.verdict === "PASS";
      // The CRM keeps the message as it will be sent.
      if (first && view !== undefined && draft.body.trim() !== "") draft = { ...draft, body: firstBody(task, draft) };
      const written = await ctx.step("write-touch", () =>
        writeTouch(TWENTY, {
          ...selector,
          status: passed ? "DRAFT" : "BLOCKED",
          draft,
          review,
          rounds,
          channelId: task?.channel.id ?? null,
          first,
          ...(model === undefined ? {} : { model }),
        }),
      );
      return {
        touchId: written["id"] ?? null,
        status: passed ? "DRAFT" : "BLOCKED",
        rounds,
        angle: draft.angle,
        signalCodes: draftSignals(draft),
        issues: passed ? [] : review.issues,
      };
    } catch (error) {
      if (task !== undefined) {
        const reason = error instanceof Error ? error.message : String(error);
        try {
          await ctx.step("cancel-touch", () =>
            writeTouch(TWENTY, {
              ...selector,
              status: "CANCELLED",
              draft: null,
              review: { verdict: "BLOCK", summary: "Writing failed", issues: [reason.slice(0, 280)] },
              rounds: 0,
              channelId: task?.channel.id ?? null,
            }),
          );
        } catch {
          // The original failure is the one worth reporting.
        }
      }
      throw error;
    }
  },
});

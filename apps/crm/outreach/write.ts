// One outreach message: writer, deterministic checks, independent reviewer, at most a few rounds.
// The writer builds the loss argument from the lead's fact kit (outreach/kit.ts); the checks hold it to that kit.
import { defineWorkflow } from "../../../src/index.ts";
import {
  FIRST_WRITER,
  SENDER_EMAIL,
  SENDER_NAME,
  SENDER_POSTAL_ADDRESS,
  SENDER_WEBSITE,
  TWENTY,
  WRITE_MAX_ROUNDS,
} from "../config.ts";
import { DraftSchema, ReviewSchema, WriteInput, type Draft, type Review } from "../schemas.ts";
import type { JsonObject } from "../twenty/json.ts";
import { numbersIn, reviewKit } from "./kit.ts";
import {
  assemble,
  closingFor,
  copiedFromExamples,
  NEEDS_FACT,
  openersOf,
  opensWith,
  readabilityIssues,
  RECIPE_NOTES,
  STAGE_NOTES,
  storyScreenshot,
  storyOf,
  strengthsFor,
  tellingOrder,
  type Opener,
  type Recipe,
  type UsableStrength,
} from "./recipes.ts";
import { draftSignals, markNotAFit, readWrite, writeTouch, type WriteTask } from "./write-data.ts";

function normalise(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** The most words a body may have: an email carries the loss argument, a form field less. */
const MAX_WORDS = { email: 150, form: 100 } as const;

function wordCount(text: string): number {
  return text.trim() === "" ? 0 : text.trim().split(/\s+/).length;
}

/**
 * Owner decision 2026-12-08: no message states a year before this one, whether an old copyright line, a post date, a
 * founding year or a study year. The finding is told in words instead ("an old year", "several years old").
 */
const OLDEST_YEAR_TOLD = 2023;

/** The issue for a subject and body that state a year before OLDEST_YEAR_TOLD, or none. */
function oldYearIssues(subject: string, body: string): string[] {
  const old = [...new Set(`${subject}\n${body}`.match(/\b(?:19|20)\d{2}\b/g) ?? [])].filter((year) => Number(year) < OLDEST_YEAR_TOLD);
  if (old.length === 0) return [];
  return [
    `Never write a year before ${String(OLDEST_YEAR_TOLD)} (${old.join(", ")}): say it in words, such as "an old year" or "several years old", or use the business's own words without the year.`,
  ];
}

/** Every text a number in the message may come from: the lead's evidence and research, and the one fact it cites. */
function allowedNumbers(task: WriteTask, draft: Draft): Set<string> {
  const texts: string[] = [task.company.name, task.company.website ?? "", task.company.metro ?? "", task.person.name];
  for (const signal of task.signals) texts.push(signal.evidence ?? "");
  for (const strength of task.strengths) texts.push(strength.evidence ?? "");
  for (const row of task.research) texts.push(row.summary, row.resultMd);
  const fact = task.kit.facts.find((candidate) => candidate.id === draft.citedFact);
  if (fact !== undefined) texts.push(fact.say, fact.claim, fact.source);
  return numbersIn(texts.join("\n"));
}

/** Deterministic checks. A draft that fails these never costs a reviewer call. */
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

  // No number from nowhere: every figure in the message is in the evidence, the research or the cited fact.
  const allowed = allowedNumbers(task, draft);
  const stray = [...numbersIn(`${draft.subject}\n${draft.body}`)].filter((number) => !allowed.has(number));
  if (stray.length > 0) {
    issues.push(`These numbers are not in the lead's evidence or the cited fact's approved wording: ${stray.join(", ")}.`);
  }
  issues.push(...oldYearIssues(draft.subject, draft.body));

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

/** One finding of the story, as the writer sees it: the step of the customer's path, the evidence and its facts. */
export type StoryFinding = Omit<Opener, "cost" | "leads"> & { readonly step: string };

/** All a first-message writer sees: who the business is, the story to tell, the strengths that fit it, the files that exist. */
export type FirstView = {
  readonly business: { readonly name: string; readonly website: string | null; readonly city: string | null; readonly kind: string[] };
  readonly channel: "CONTACT_FORM" | "EMAIL" | string;
  readonly greeting: string;
  readonly recipient: string;
  /** The strongest verifiable finding: first in `signals`. */
  readonly lead: string;
  /** The 1-2 findings to tell, in the order a customer meets them. */
  readonly story: StoryFinding[];
  /** The single best strength pre-picked by code (0 or 1 item): open with it when present. */
  readonly strengths: UsableStrength[];
  readonly recipes: Partial<Record<Recipe, string>>;
  readonly evidenceNames: string[];
  readonly anglesUsed: string[];
};

export function firstView(task: WriteTask): FirstView {
  const openers = openersOf(task.signals, task.used.leads, task.kit, task.strengths.map((strength) => strength.code));
  const story = storyOf(openers);
  return {
    business: { name: task.company.name, website: task.company.website, city: task.company.city, kind: task.businessTypes },
    channel: task.form ? "CONTACT_FORM" : task.channel.channelType,
    greeting: task.form ? "Hi," : task.greetingFirstName ? `Hi ${task.greetingFirstName},` : "Hi there,",
    recipient: task.form ? "the business, through the contact form on its website" : task.person.name,
    lead: story[0]?.code ?? "",
    story: tellingOrder(story).map(({ cost: _cost, leads: _leads, ...finding }) => ({ ...finding, step: STAGE_NOTES[finding.stage] })),
    strengths: strengthsFor(task.strengths, story),
    recipes: Object.fromEntries(story.map((finding) => [finding.recipe, RECIPE_NOTES[finding.recipe]])),
    evidenceNames: task.evidenceNames,
    anglesUsed: task.history.map((entry) => entry.angle ?? "").filter(Boolean),
  };
}

/** The example messages in the first-message prompt: lines quoted with "> ". */
const PROMPT_EXAMPLES = FIRST_WRITER.split("\n").filter((line) => line.startsWith(">")).map((line) => line.replace(/^>\s?/, "")).join(" ");

/** The fact ids a draft cites: zero, one, or two, comma separated. */
export function citedIds(draft: Draft): string[] {
  return draft.citedFact.split(",").map((id) => id.trim()).filter(Boolean);
}

/** The full first message: personal greeting, the writer's part, give-first closing, and human sign-off. */
export function firstBody(task: WriteTask, view: FirstView, draft: Draft): string {
  const closing = closingFor({
    companyId: task.company.id,
    form: task.form,
    screenshot: storyScreenshot(view.story, task.evidenceNames),
    noSite: view.story.some((finding) => finding.recipe === "no-site"),
    senderEmail: SENDER_EMAIL,
  });
  return assemble({
    firstName: task.greetingFirstName,
    main: draft.body,
    closing,
    form: task.form,
    senderName: SENDER_NAME,
    senderWebsite: SENDER_WEBSITE,
    senderEmail: SENDER_EMAIL,
    senderPostalAddress: SENDER_POSTAL_ADDRESS,
  });
}

/** The code checks of a first message: costly findings from the openers, facts that back them, and readable. */
export function mechanicalFirst(task: WriteTask, view: FirstView, draft: Draft): string[] {
  const issues: string[] = [];
  const main = draft.body;
  if (!main.trim()) issues.push("The message has no body.");
  if (!task.form && !draft.subject.trim()) issues.push("An email needs a subject.");
  if (task.form && draft.subject.trim()) issues.push("A contact-form message has no subject: leave it empty.");
  if (draft.subject.length > 50) issues.push("Keep the subject under 50 characters.");
  if (!draft.angle.trim()) issues.push("The message has no angle.");

  // The story: exactly the findings code chose, the costliest first in `signals`.
  const codes = draftSignals(draft);
  const story = new Map(view.story.map((finding) => [finding.code, finding]));
  const wanted = [view.lead, ...view.story.map((finding) => finding.code).filter((code) => code !== view.lead)];
  if (codes.length !== wanted.length || codes.some((code) => !story.has(code)) || codes[0] !== view.lead) {
    issues.push(`Tell exactly the story you were given: \`signals\` must be ${wanted.map((code) => `"${code}"`).join(", ")}, in that order.`);
  }
  const used = codes.map((code) => story.get(code)).filter((finding): finding is StoryFinding => finding !== undefined);
  const lead = story.get(view.lead);
  if (lead !== undefined && draft.recipe !== lead.recipe) issues.push(`${lead.code} uses the recipe "${lead.recipe}", not "${draft.recipe}".`);
  if (draft.observations.length === 0) issues.push("Give at least one observation summarizing the finding.");

  // The strength: one of those offered when any is, stated first, with its number or its own words.
  const strength = view.strengths.find((candidate) => candidate.code === draft.strength);
  if (view.strengths.length === 0 && draft.strength !== "") issues.push("No strength fits this story: leave `strength` empty and open with the finding.");
  if (view.strengths.length > 0 && strength === undefined) {
    issues.push(`Open with one of the strengths you were given (${view.strengths.map((candidate) => candidate.code).join(", ")}) and put its code in \`strength\`.`);
  }
  if (strength !== undefined && !opensWith(main, strength.evidence)) {
    issues.push(`Your first sentence must state the strength ${strength.code} as its evidence gives it: its number, or its own words.`);
  }

  // The facts: only ones given for the findings used, at most two. Required only when the LEAD recipe needs a study.
  const offered = new Map(used.flatMap((finding) => finding.facts).map((fact) => [fact.id, fact]));
  const ids = citedIds(draft);
  if (ids.length > 2) issues.push("Cite at most two facts.");
  for (const id of ids) if (!offered.has(id)) issues.push(`Fact ${id} is not among the facts given for the findings you used.`);
  const leadNeedsFact = lead !== undefined && NEEDS_FACT.has(lead.recipe) && lead.facts.length > 0;
  if (leadNeedsFact && ids.length === 0) {
    issues.push(`Back what ${lead.code} is likely costing them with one fact from its facts list: put its id in citedFact and use its approved wording.`);
  }
  const facts = ids.map((id) => offered.get(id)).filter((fact): fact is NonNullable<typeof fact> => fact !== undefined);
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

  const allowed = numbersIn(
    [
      task.company.name,
      task.company.website ?? "",
      ...used.map((finding) => finding.evidence ?? ""),
      strength?.evidence ?? "",
      // A score in Google's own speed test is out of 100.
      strength?.code === "FAST_MOBILE" ? "out of 100" : "",
      ...facts.map((fact) => `${fact.say} ${fact.claim} ${fact.source}`),
    ].join("\n"),
  );
  const stray = [...numbersIn(`${draft.subject}\n${main}`)].filter((number) => !allowed.has(number));
  if (stray.length > 0) issues.push(`These numbers are not in the evidence of the findings and the strength you used, or in the cited facts: ${stray.join(", ")}.`);
  issues.push(...oldYearIssues(draft.subject, main));
  const evidence = new Set(task.evidenceNames);
  for (const ref of draft.evidenceRefs) if (!evidence.has(ref)) issues.push(`Evidence ${ref} is not listed in evidenceNames.`);
  const usedAngles = new Set(task.history.map((entry) => normalise(entry.angle)).filter(Boolean));
  if (usedAngles.has(normalise(draft.angle))) issues.push(`Angle "${draft.angle}" was already used on this lead.`);
  issues.push(...readabilityIssues(main, firstBody(task, view, draft)));
  const allowedText = [...offered.values()].map((fact) => fact.say).join(" ");
  for (const sentence of copiedFromExamples(main, PROMPT_EXAMPLES, allowedText)) {
    issues.push(`This sentence is copied from an example in your instructions: "${sentence}". Write what it likely means for this business yourself.`);
  }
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
      if (task.notReady === true) return { skipped: true, reason: "the lead is not activated, not researched, or has signals to confirm" };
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
      // Each agent keeps one session across rounds, so the task goes in its first message only; later rounds send
      // what changed. The reviewer's first call may come after round 1, when round 1 failed the code checks.
      let reviewerHasTask = false;
      const first = isFirst(task);
      const view = first ? firstView(task) : undefined;
      if (view !== undefined && view.story.length === 0) {
        const review: Review = {
          verdict: "BLOCK",
          summary: "No verifiable finding strong enough to lead a first message",
          issues: ["None of this lead's confirmed findings qualifies for a first message (broken menu/page link, broken rug ask button, visible placeholder text, mobile layout/contact issue, hours mismatch, gallery-only catalog, not on page one, a phone number that cannot be tapped, wrong or broken wording, an old copyright year or years-old content, a dated design, or a slow mobile site)."],
        };
        const written = await ctx.step("write-touch", () =>
          writeTouch(TWENTY, { ...selector, status: "BLOCKED", draft: null, review, rounds: 0, channelId: task?.channel.id ?? null, first: true }),
        );
        const exit = await ctx.step("not-a-fit", () => markNotAFit(TWENTY, selector.companyId));
        return { touchId: written["id"] ?? null, status: "BLOCKED", rounds: 0, issues: review.issues, exit };
      }
      for (let round = 1; round <= WRITE_MAX_ROUNDS; round++) {
        rounds = round;
        draft = await ctx.agent(`writer-${round}`, {
          agent: first ? "outreach-first-writer" : "outreach-writer",
          session: "writer",
          prompt: JSON.stringify(
            round === 1 || review === undefined
              ? first ? { task: view, round, maxRounds: WRITE_MAX_ROUNDS } : { task, round, maxRounds: WRITE_MAX_ROUNDS }
              : {
                  round,
                  maxRounds: WRITE_MAX_ROUNDS,
                  note: "The task is the one in your first message of this session; it has not changed.",
                  previousReview: review,
                  revisionRequest: revisionPrompt(review, round, WRITE_MAX_ROUNDS),
                },
          ),
          schema: DraftSchema,
          tags: { company: task.company.id, type: "outreach-write" },
        });

        // A first message uses neither field. The writer fills them anyway now and then; failing the round for it
        // cost the review a round in half of the runs, so code clears them instead.
        if (first) draft = { ...draft, lossCard: "", strengthFact: "" };
        if (draft.refuseReason.trim()) {
          review = { verdict: "BLOCK", summary: `Writer declined: ${draft.refuseReason}`.slice(0, 300), issues: [draft.refuseReason] };
          break;
        }
        const problems = view !== undefined ? mechanicalFirst(task, view, draft) : mechanical(task, draft);
        if (problems.length > 0) {
          review = { verdict: "BLOCK", summary: "Deterministic checks failed before review.", issues: problems };
          continue;
        }
        // A first message is reviewed as the owner will read it: greeting, the writer's part, closing and sign-off.
        const shown: Draft = view !== undefined ? { ...draft, body: firstBody(task, view, draft) } : draft;
        review = await ctx.agent(`reviewer-${round}`, {
          agent: first ? "outreach-first-reviewer" : "outreach-reviewer",
          session: "reviewer",
          prompt: JSON.stringify(
            view !== undefined
              ? reviewerHasTask
                ? { round, maxRounds: WRITE_MAX_ROUNDS, note: "The task is the one in your first message of this session; it has not changed. Review this revised draft from scratch.", draft: shown }
                : { task: view, draft: shown, round, maxRounds: WRITE_MAX_ROUNDS }
              : reviewerHasTask
              ? {
                  round,
                  maxRounds: WRITE_MAX_ROUNDS,
                  note: "The task is the one in your first message of this session; it has not changed. Review this revised draft from scratch against it.",
                  kit: reviewKit(task.kit, draft.citedFact, draft.lossCard),
                  draft,
                }
              : { task: { ...task, kit: reviewKit(task.kit, draft.citedFact, draft.lossCard) }, draft, round, maxRounds: WRITE_MAX_ROUNDS },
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
      if (first && view !== undefined && draft.body.trim() !== "") draft = { ...draft, body: firstBody(task, view, draft) };
      const written = await ctx.step("write-touch", () =>
        writeTouch(TWENTY, {
          ...selector,
          status: passed ? "DRAFT" : "BLOCKED",
          draft,
          review,
          rounds,
          channelId: task?.channel.id ?? null,
          first,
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

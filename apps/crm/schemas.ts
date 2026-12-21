// The workflow inputs and the schema one research agent must answer with.
import { arr, bool, int, map, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { RECIPES } from "./outreach/recipes.ts";
import { RESEARCH_TYPES } from "./rules.ts";

/** The lead run's input: one company, by id and name. */
export const LeadInput = obj({
  companyId: str(),
  name: str(),
});

export const WorkInput = obj({
  companyId: str(),
  name: str(),
  type: oneOf(RESEARCH_TYPES),
  attempt: int({ minimum: 0 }),
  kind: oneOf(["run", "skip"]),
});

export const Findings = obj({
  summary: str({ minLength: 1, maxLength: 500, description: "One sentence for a list view, under 200 characters; never more than 500." }),
  resultMd: str({ minLength: 1, maxLength: 20_000 }),
  verdict: oneOf(["OK", "MINOR", "BAD", "BLOCKER"]),
  opportunity: oneOf(["NONE", "NO_WEBSITE", "REDESIGN", "CATALOG", "SECURITY", "MAINTENANCE"]),
  checkedAt: str({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  evidenceFiles: arr(str({ pattern: "^[A-Za-z0-9._-]{1,120}$" }), { maxItems: 20, uniqueItems: true }),
});


export const FormInput = obj({
  touchId: str({ minLength: 1 }),
});

export const FormResultSchema = obj({
  /** True only when a form was found, filled and submitted; a page that merely says thank you is not one. */
  formFound: bool(),
  outcome: oneOf(["submitted", "not_submitted", "unknown"]),
  confirmation: str({ maxLength: 300 }),
  screenshot: str({ maxLength: 120 }),
  reason: str({
    maxLength: 600,
    description: "When not submitted or unknown: what stopped you and the recoveries you tried; otherwise empty.",
  }),
  // The page's own values, so a person can see exactly what the business received.
  fields: map(str({ maxLength: 4_000 }), {
    description:
      "Every field you filled, ticked or chose, keyed by its label (its name when it has no label), with the value " +
      "the last field scan before sending showed; empty when you filled nothing.",
  }),
});

export type FormResult = Static<typeof FormResultSchema>;


export const DraftSchema = obj({
  angle: str({ maxLength: 120 }),
  recipe: oneOf([...RECIPES, ""], {
    description: "First messages: the recipe of the opener used. Later messages: an empty string.",
  }),
  selectionStatus: oneOf(["SELECTED", "STOPPED", "NO_ELIGIBLE_OPENER"], {
    description: "SELECTED when a message is written; otherwise the reason there is none, with refuseReason filled.",
  }),
  moment: oneOf(["finding", "judging", "phone", "reaching", "seeing", ""], {
    description: "The one customer moment the message is about; empty unless SELECTED.",
  }),
  signals: arr(str({ minLength: 1, maxLength: 40 }), {
    maxItems: 3,
    uniqueItems: true,
    description: "The problem signal codes the body uses, the lead first, all from the chosen moment; empty unless SELECTED.",
  }),
  observations: arr(str({ minLength: 1, maxLength: 400 }), {
    maxItems: 3,
    description: "One sentence per signal, in the same order, each exactly as its evidence states it.",
  }),
  strength: str({ maxLength: 40, description: "The confirmed strength code the message opens with, or an empty string." }),
  strengthFact: str({ maxLength: 300, description: "The strength as its evidence states it, or an empty string." }),
  citedFact: str({ maxLength: 40, description: "The id of the one kit fact the body cites, or an empty string." }),
  lossCard: str({ maxLength: 40, description: "The id of the loss-logic card the body reasons from, or an empty string." }),
  lossArgument: str({
    maxLength: 400,
    description: "The loss argument in one sentence, naming its proof: measured, cited (fact id) or reasoned (card id).",
  }),
  readyToOffer: arr(str({ minLength: 1, maxLength: 200 }), {
    maxItems: 4,
    description: "Each verified extra finding the message may offer, as 'CODE: the item that can be sent'.",
  }),
  decisionLog: str({
    minLength: 1,
    maxLength: 1_500,
    description: "Why this moment and lead (harm for this business, provability), the strengths used or cancelled, every exclusion.",
  }),
  askType: oneOf(["REPLY_FOR_GIVE", "FREE_REVIEW", "PERMISSION_TO_EMAIL", "OTHER"]),
  askText: str({ maxLength: 200 }),
  give: str({ maxLength: 200 }),
  subject: str({ maxLength: 120 }),
  body: str({ maxLength: 1_600 }),
  evidenceRefs: arr(str({ minLength: 1, maxLength: 120 }), { maxItems: 4 }),
  refuseReason: str({ maxLength: 300 }),
});

export type Draft = Static<typeof DraftSchema>;

// Reviewers quote the sentence they object to, so an issue often ran past 300 characters and the whole write run
// failed on the finish call (11 runs, 2026-12-18..21). The Touch keeps at most 2,000 characters of them anyway.
export const ReviewSchema = obj({
  verdict: oneOf(["PASS", "BLOCK"]),
  summary: str({ minLength: 1, maxLength: 600 }),
  issues: arr(str({ minLength: 1, maxLength: 1_000 }), { maxItems: 10 }),
});

export type Review = Static<typeof ReviewSchema>;

export const WriteInput = obj({
  companyId: str(),
  kind: oneOf(["form", "email"]),
  personId: opt(str({ minLength: 1 })),
  messageNumber: int({ minimum: 1 }),
  life: int({ minimum: 1 }),
});
